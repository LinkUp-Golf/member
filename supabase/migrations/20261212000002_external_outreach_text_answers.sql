-- External Outreach: industry, role and company size are typed, not picked
-- (Greg, 2026-12-12, the same day 20261212000001 went to staging).
--
-- One text column each for industry, role, company size by headcount and
-- company size by revenue, in place of the lists and the employees/revenue
-- switch. Rows already written (staging tests) are carried over first.
-- Years of experience stays a list of choices.

alter table external_outreach_requests
  add column if not exists industry     text not null default '',
  add column if not exists role         text not null default '',
  add column if not exists size_headcount text not null default '',
  add column if not exists size_revenue text not null default '';

update external_outreach_requests set
  industry = array_to_string(industries || coalesce(array[industry_other], '{}'), ', '),
  role     = array_to_string(roles || coalesce(array[role_other], '{}'), ', '),
  size_headcount = case when size_metric = 'employees' then array_to_string(company_sizes, ', ') else '' end,
  size_revenue   = case when size_metric = 'revenue'   then array_to_string(company_sizes, ', ') else '' end;

alter table external_outreach_requests
  drop column if exists industries,
  drop column if exists industry_other,
  drop column if exists size_metric,
  drop column if exists company_sizes,
  drop column if exists roles,
  drop column if exists role_other;
