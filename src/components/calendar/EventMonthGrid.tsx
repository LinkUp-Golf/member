"use client";

// The month grid at the top of the members' community calendar (/calendar).
//
// The same grid members knew from Book before the switch-over — month
// navigation, a day per cell, how full the day is (a bar below md, "3/12" from
// md up), the faces of who's signed up above the date (below md, a dot per
// venue where nobody is yet) and the venue's name from md up — fed by community
// calendar events instead of GHL tee times. The faces aren't a control: the
// whole cell picks the day, and hovering them names everyone. The page shows
// that day's players and events underneath it, where joining happens.
//
// Pure presentation: the page hands in one entry per venue per day, already
// filtered, and the grid draws what it's given.

import { memo, useMemo } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  startOfMonth,
  endOfMonth,
  startOfWeek,
  endOfWeek,
  addDays,
  addMonths,
  format,
  isSameMonth,
} from "date-fns";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/Loading";
import { DayFaces } from "@/components/calendar/EventFaces";
import type { DayPlayer } from "@/lib/events/day-players";
import {
  VENUE_DOT as DOT,
  VENUE_TEXT as TEXT,
  VENUE_CHIP as CHIP,
} from "@/components/calendar/venue-colours";
import {
  dayOccupancy,
  occupancyLabel,
  occupancyLevel,
  occupancyPercent,
  occupancyTally,
  openingIsFull,
  type OccupancyLevel,
} from "@/lib/bookings/occupancy";

/** One venue's events on one day, added up. */
export interface EventDayVenue {
  venueId: string;
  venueName: string;
  /** What fits in a day's square — see src/lib/venues/short-name.ts. */
  shortName: string;
  /** Slots taken across that venue's events that day. */
  bookedSpots: number;
  /** Slots those events hold. */
  totalSpots: number;
  openSpots: number;
  /** The member is in (or hosting) one of them. */
  mine: boolean;
}

const WEEKDAYS = [
  ["Sunday", "Sun", "S"],
  ["Monday", "Mon", "M"],
  ["Tuesday", "Tue", "T"],
  ["Wednesday", "Wed", "W"],
  ["Thursday", "Thu", "T"],
  ["Friday", "Fri", "F"],
  ["Saturday", "Sat", "S"],
] as const;

const OCCUPANCY_FILL: Record<OccupancyLevel, string> = {
  open: "bg-gold",
  busy: "bg-amber-500",
  full: "bg-green-900/25",
};

const EMPTY: EventDayVenue[] = [];
const NOBODY: DayPlayer[] = [];
const iso = (d: Date) => format(d, "yyyy-MM-dd");

interface DayCellProps {
  date: Date;
  dayIso: string;
  inMonth: boolean;
  today: boolean;
  past: boolean;
  selected: boolean;
  venues: EventDayVenue[];
  players: DayPlayer[];
  colourByVenue: Map<string, number>;
  onSelect: (dayIso: string) => void;
}

const DayCell = memo(function DayCell({
  date,
  dayIso,
  inMonth,
  today,
  past,
  selected,
  venues,
  players,
  colourByVenue,
  onSelect,
}: DayCellProps) {
  const has = venues.length > 0;
  const selectable = inMonth && !past;
  const mine = venues.some((v) => v.mine);

  const occupancy = useMemo(() => dayOccupancy(venues), [venues]);
  const tally = occupancyTally(occupancy);
  const showTally = selectable && !!tally;
  const level = occupancyLevel(occupancy);
  const takenPct = occupancyPercent(occupancy);

  const label = `${format(date, "EEEE, MMMM d")} — ${
    has
      ? `${venues.length} venue${venues.length === 1 ? "" : "s"} with events`
      : "no events"
  }${showTally ? `, ${occupancyLabel(occupancy)}` : ""}${
    players.length ? `, ${players.length} member${players.length === 1 ? "" : "s"} signed up` : ""
  }${mine ? ", you're playing" : ""}`;

  const shown = venues.length > 3 ? venues.slice(0, 2) : venues;
  const extra = venues.length - shown.length;

  return (
    <div
      className={cn(
        "relative flex flex-col rounded-lg transition-colors",
        "min-h-[3.75rem]",
        "md:min-h-[7.5rem] md:border md:border-green-900/[0.07]",
        !inMonth && "invisible",
        past && inMonth && "opacity-40",
        selected && "md:border-green-900 md:bg-green-50/40",
        selectable && !selected && "hover:bg-green-50/70",
      )}
    >
      <button
        type="button"
        disabled={!selectable}
        aria-label={label}
        aria-pressed={selected}
        aria-current={today ? "date" : undefined}
        onClick={() => onSelect(dayIso)}
        className={cn(
          "flex-1 flex flex-col text-left rounded-lg",
          "py-1 items-center",
          "md:p-1.5 md:items-stretch",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-700 focus-visible:ring-offset-1",
        )}
      >
        {/* Below md: how full the day is, as a bar across the top. */}
        <span aria-hidden className="md:hidden h-3 w-full flex-shrink-0 flex items-center px-0.5">
          {showTally && (
            <span className="h-1 w-full rounded-full bg-green-900/[0.08] overflow-hidden">
              <span
                className={cn("block h-full rounded-full", OCCUPANCY_FILL[level])}
                style={{ width: `${takenPct}%` }}
              />
            </span>
          )}
        </span>

        {/* Who's signed up. Below md a day with events and nobody on them yet
            keeps a dot per venue, so it still reads as a day to join. */}
        <span className="h-5 flex-shrink-0 flex items-center justify-center md:justify-start md:mb-1">
          {selectable && players.length > 0 ? (
            <DayFaces players={players} />
          ) : (
            <span aria-hidden className="md:hidden flex items-center gap-0.5">
              {shown.map((v) => (
                <span
                  key={v.venueId}
                  className={cn(
                    "w-1.5 h-1.5 rounded-full",
                    DOT[colourByVenue.get(v.venueId) ?? 0],
                    openingIsFull(v) && "opacity-40",
                  )}
                />
              ))}
              {extra > 0 && (
                <span className="text-[9px] font-medium leading-none text-green-900/50">+{extra}</span>
              )}
            </span>
          )}
        </span>

        <span className="flex-1 flex items-center justify-center md:flex-none md:justify-between md:mb-1">
          <span
            className={cn(
              "relative w-6 h-6 rounded-full flex items-center justify-center",
              "text-[11px] md:text-xs leading-none tabular-nums",
              selected
                ? "bg-green-900 text-white font-semibold"
                : today
                  ? "ring-1 ring-green-700/60 text-green-800 font-bold"
                  : has
                    ? "text-green-950 font-semibold"
                    : "text-green-900/40 font-medium",
            )}
          >
            {format(date, "d")}
            {/* A round the member is in: a small navy tick by the date. */}
            {mine && selectable && (
              <span
                aria-hidden
                className="pointer-events-none absolute -right-2 top-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full bg-green-900"
              />
            )}
          </span>
          {showTally && (
            <span aria-hidden className="hidden md:inline text-[10px] font-semibold tabular-nums text-green-900/55">
              {tally}
            </span>
          )}
        </span>

        {/* md and up: the venue names, shortened, on up to two lines. */}
        <span className="hidden md:flex flex-col gap-0.5 min-w-0 overflow-hidden">
          {shown.map((v) => {
            const idx = colourByVenue.get(v.venueId) ?? 0;
            return (
              <span
                key={v.venueId}
                title={v.venueName}
                className={cn(
                  "flex items-center gap-1 min-w-0 rounded px-1 py-0.5 border text-[10px] leading-tight",
                  CHIP[idx],
                  openingIsFull(v) && "opacity-50",
                )}
              >
                <span className={cn("w-1.5 h-1.5 rounded-full flex-shrink-0", DOT[idx])} />
                <span className={cn("min-w-0 break-words line-clamp-2 font-medium", TEXT[idx])}>{v.shortName}</span>
              </span>
            );
          })}
          {extra > 0 && (
            <span className="px-1 text-[10px] font-medium text-green-900/50">+{extra} more</span>
          )}
        </span>
      </button>

    </div>
  );
});

interface EventMonthGridProps {
  /** Any date within the visible month. */
  month: Date;
  /** 'YYYY-MM-DD' → that day's venues. */
  days: Record<string, EventDayVenue[]>;
  /** 'YYYY-MM-DD' → who's signed up that day, in the order to show them. */
  faces: Record<string, DayPlayer[]>;
  colourByVenue: Map<string, number>;
  loading: boolean;
  todayIso: string;
  selectedDate: string | null;
  onSelectDate: (date: string) => void;
  onMonthChange: (month: Date) => void;
  canGoPrev: boolean;
}

function EventMonthGrid({
  month,
  days,
  faces,
  colourByVenue,
  loading,
  todayIso,
  selectedDate,
  onSelectDate,
  onMonthChange,
  canGoPrev,
}: EventMonthGridProps) {
  const gridDays = useMemo(() => {
    const gridStart = startOfWeek(startOfMonth(month), { weekStartsOn: 0 });
    const gridEnd = endOfWeek(endOfMonth(month), { weekStartsOn: 0 });
    const out: Date[] = [];
    for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) out.push(d);
    return out;
  }, [month]);

  const onCurrentMonth = isSameMonth(month, new Date(`${todayIso}T12:00:00`));

  return (
    <div className="card p-2 sm:p-5">
      <div className="flex items-center justify-between mb-3">
        <button
          type="button"
          onClick={() => onMonthChange(addMonths(month, -1))}
          disabled={!canGoPrev}
          aria-label="Previous month"
          className="w-9 h-9 rounded-full flex items-center justify-center text-green-900/60 hover:bg-green-50 disabled:opacity-30 disabled:hover:bg-transparent"
        >
          <ChevronLeft className="w-5 h-5" strokeWidth={2} />
        </button>
        <div className="flex items-center gap-2 min-w-0">
          <p aria-live="polite" className="text-sm font-bold text-green-950 truncate">
            {format(month, "MMMM yyyy")}
          </p>
          {!onCurrentMonth && (
            <button
              type="button"
              onClick={() => onMonthChange(startOfMonth(new Date(`${todayIso}T12:00:00`)))}
              className="px-2 py-0.5 rounded-full text-[11px] font-semibold text-green-800 bg-green-900/[0.07] hover:bg-green-900/10 flex-shrink-0"
            >
              Today
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => onMonthChange(addMonths(month, 1))}
          aria-label="Next month"
          className="w-9 h-9 rounded-full flex items-center justify-center text-green-900/60 hover:bg-green-50"
        >
          <ChevronRight className="w-5 h-5" strokeWidth={2} />
        </button>
      </div>

      <div className="grid grid-cols-7 mb-1">
        {WEEKDAYS.map(([full, short, initial]) => (
          <div
            key={full}
            className="text-center md:text-left md:px-1.5 text-[10px] md:text-xs font-medium text-green-900/40 py-1"
          >
            <span className="sr-only">{full}</span>
            <span aria-hidden className="md:hidden">{initial}</span>
            <span aria-hidden className="hidden md:inline">{short}</span>
          </div>
        ))}
      </div>

      <div className="relative">
        {loading && (
          <div className="absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-white/70">
            <Spinner className="w-5 h-5 text-green-900" />
          </div>
        )}
        <div className="grid grid-cols-7 gap-0.5 md:gap-1">
          {gridDays.map((d) => {
            const dayIso = iso(d);
            const inMonth = isSameMonth(d, month);
            return (
              <DayCell
                key={dayIso}
                date={d}
                dayIso={dayIso}
                inMonth={inMonth}
                today={dayIso === todayIso}
                past={dayIso < todayIso}
                selected={selectedDate === dayIso}
                venues={inMonth ? (days[dayIso] ?? EMPTY) : EMPTY}
                players={inMonth ? (faces[dayIso] ?? NOBODY) : NOBODY}
                colourByVenue={colourByVenue}
                onSelect={onSelectDate}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

export default memo(EventMonthGrid);
