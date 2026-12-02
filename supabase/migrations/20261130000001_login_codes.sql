-- Signing in by emailed code (2026-11-30).
--
-- Typing a known email used to sign that person in with nothing sent, so
-- anyone could sign in as anyone. Now a 6-digit code is emailed and typed on
-- the sign-in screen; a device that has done it is remembered for that member
-- at that email (src/lib/auth/login-code.ts, src/lib/auth/trusted-device.ts).
--
-- Additive. RLS on with no policies: service role only. Codes and device keys
-- are stored hashed.

create table if not exists public.login_codes (
  id uuid primary key,
  email text not null,
  code_hash text not null,
  attempts integer not null default 0,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists login_codes_email_created on public.login_codes (email, created_at desc);
alter table public.login_codes enable row level security;

create table if not exists public.trusted_devices (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members(id) on delete cascade,
  email text not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists trusted_devices_member on public.trusted_devices (member_id);
alter table public.trusted_devices enable row level security;

-- Stores a code, unless this address has had too many. Locked per address so
-- two requests at once can't both slip under the limit.
create or replace function issue_login_code(
  p_id uuid, p_email text, p_code_hash text, p_ttl_seconds integer,
  p_max_15_min integer, p_max_day integer
) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('login_code:' || p_email));
  delete from login_codes where created_at < now() - interval '2 days';
  if (select count(*) from login_codes
      where email = p_email and created_at > now() - interval '15 minutes') >= p_max_15_min
  or (select count(*) from login_codes
      where email = p_email and created_at > now() - interval '1 day') >= p_max_day then
    return false;
  end if;
  insert into login_codes (id, email, code_hash, expires_at)
  values (p_id, p_email, p_code_hash, now() + make_interval(secs => p_ttl_seconds));
  return true;
end $$;

-- Spends one try. Returns the address when the code is right, null otherwise.
-- One UPDATE, so tries made at the same moment are each counted and a code is
-- used at most once.
create or replace function use_login_code(
  p_id uuid, p_code_hash text, p_max_attempts integer
) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_email text;
  v_consumed timestamptz;
begin
  update login_codes
     set attempts = attempts + 1,
         consumed_at = case when code_hash = p_code_hash then now() end
   where id = p_id and consumed_at is null
     and expires_at > now() and attempts < p_max_attempts
  returning email, consumed_at into v_email, v_consumed;
  if v_consumed is null then return null; end if;
  return v_email;
end $$;

revoke all on function issue_login_code(uuid, text, text, integer, integer, integer) from public, anon, authenticated;
revoke all on function use_login_code(uuid, text, integer) from public, anon, authenticated;
grant execute on function issue_login_code(uuid, text, text, integer, integer, integer) to service_role;
grant execute on function use_login_code(uuid, text, integer) to service_role;
