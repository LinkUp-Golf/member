"use client";

// The people on the members' calendar (/calendar): FaceCircle is one member's
// photo or initial, DayFaces the overlapping stack above a date on the month
// grid, and WhosPlayingList the one list of everyone signed up at a venue on
// the day picked. The arranging is src/lib/events/day-players.ts.

import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { faceStack, type DayPlayer, type VenueDay } from "@/lib/events/day-players";

/** next/image throws on a hostname it isn't configured for; only ours is. */
function canOptimise(url: string): boolean {
  try {
    const u = new URL(url);
    return u.hostname.endsWith(".supabase.co") && u.pathname.startsWith("/storage/v1/object/public/");
  } catch {
    return false;
  }
}

function FaceCircle({ player, px, className }: { player: DayPlayer; px: number; className?: string }) {
  const [broken, setBroken] = useState(false);
  return player.avatarUrl && !broken ? (
    <Image
      src={player.avatarUrl}
      alt=""
      width={px}
      height={px}
      unoptimized={!canOptimise(player.avatarUrl)}
      onError={() => setBroken(true)}
      className={cn("flex-shrink-0 rounded-full object-cover bg-green-100", className)}
    />
  ) : (
    <span
      aria-hidden
      className={cn(
        "flex-shrink-0 rounded-full bg-green-900 text-white flex items-center justify-center font-bold uppercase leading-none",
        className,
      )}
    >
      {player.name.charAt(0) || "?"}
    </span>
  );
}

function Stack({ players, max, className }: { players: DayPlayer[]; max: number; className: string }) {
  const { shown, more } = faceStack(players, max);
  const size = "w-[17px] h-[17px] md:w-5 md:h-5 ring-1 ring-white text-[8px] md:text-[9px]";
  return (
    <span className={cn("-space-x-[5px] md:-space-x-1", className)}>
      {shown.map((p) => (
        <FaceCircle key={p.id} player={p} px={20} className={size} />
      ))}
      {more > 0 && (
        <span
          className={cn(
            size,
            "relative flex-shrink-0 rounded-full bg-green-100 text-green-900 flex items-center justify-center font-bold leading-none tabular-nums",
          )}
        >
          +{more}
        </span>
      )}
    </span>
  );
}

/** Three circles on a phone, four from md up; hovering names everyone. */
export function DayFaces({ players }: { players: DayPlayer[] }) {
  if (players.length === 0) return null;
  return (
    <span aria-hidden className="flex" title={players.map((p) => p.name).join("\n")}>
      <Stack players={players} max={3} className="flex md:hidden" />
      <Stack players={players} max={4} className="hidden md:flex" />
    </span>
  );
}

/** A list this long or shorter is shown whole. */
const SHOW_ALL_UP_TO = 8;
/** How many a longer one starts with. */
const SHOW_FIRST = 6;

/** Give it a key per venue and day, so "Show everyone" starts closed on each. */
export function WhosPlayingList({ day }: { day: VenueDay }) {
  const [all, setAll] = useState(false);
  const { players } = day;
  const shown = all || players.length <= SHOW_ALL_UP_TO ? players : players.slice(0, SHOW_FIRST);
  return (
    <section className="card p-4" aria-label={`Who's playing at ${day.venueName}`}>
      <h3 className="text-sm font-bold text-green-950">Who&rsquo;s playing at {day.venueName}</h3>
      <p className="mt-0.5 text-xs text-green-900/60">
        {day.slotsTaken} of {day.slotsTotal} slots taken
        {day.foursomes > 1 && ` · ${day.foursomes} foursomes`}
      </p>
      {players.length === 0 ? (
        <p className="mt-2 text-sm text-green-900/60">Nobody has signed up yet.</p>
      ) : (
        <ul className="mt-2 grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          {shown.map((p) => (
            <li key={p.id} className="min-w-0">
              <PlayerRow player={p} />
            </li>
          ))}
        </ul>
      )}
      {shown.length < players.length && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="mt-1.5 text-xs font-semibold text-green-800 underline"
        >
          Show everyone (+{players.length - shown.length})
        </button>
      )}
    </section>
  );
}

function PlayerRow({ player: p }: { player: DayPlayer }) {
  const tags = [
    p.isSelf && "You",
    p.host && "Host",
    p.guests > 0 && `+${p.guests} guest${p.guests === 1 ? "" : "s"}`,
    p.tentative && "Tentative",
  ].filter(Boolean);
  const row = (
    <>
      <FaceCircle player={p} px={32} className="w-8 h-8 text-xs" />
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-green-950">{p.name}</span>
      {tags.length > 0 && <span className="flex-shrink-0 text-xs text-green-900/60">{tags.join(" · ")}</span>}
    </>
  );
  return p.isSelf ? (
    <div className="flex items-center gap-2.5 py-1.5">{row}</div>
  ) : (
    <Link href={`/members/${p.id}`} className="-mx-1.5 flex items-center gap-2.5 rounded-xl px-1.5 py-1.5 hover:bg-green-50/70">
      {row}
    </Link>
  );
}
