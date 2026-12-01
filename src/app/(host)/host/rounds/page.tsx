"use client";

// Host → Past rounds: the rounds a host listed before events moved onto the
// community calendar (hosted_events). Nothing new is created here; a host still
// marks who came and uploads the round's photo, which an admin credits.

import { useState, useEffect, useCallback, useMemo, memo } from "react";
import Image from "next/image";
import { AdminPageHeader, AdminCard } from "@/components/admin/AdminUI";
import { ContentLoader } from "@/components/ui/Loading";
import ProofControl, {
  PROOF_NOTE_CLASS,
  currentProof,
  eventProofState,
} from "@/components/host/ProofControl";
import RoundPlayersSheet, {
  type RoundPlayers,
} from "@/components/host/RoundPlayersSheet";
import { formatEventTeeTime as fmtTime, nameOrEmail } from "@/lib/utils";
import type {
  EventPlayer,
  HostedEvent,
  HostedEventStatus,
} from "@/types";

const fmtDate = (d: string) =>
  new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });

/** The chip an event still with us wears — on the card header, not the rows. */
const AWAITING_REVIEW = {
  label: "Waiting on us",
  dot: "bg-amber-500",
  text: "text-amber-700",
} as const;

// A dot and a word. A pill per row turned a list of dates into a wall of
// badges; the state matters, but not that much of the row's weight.
//
// Partial, and 'upcoming' is deliberately absent: a published round says nothing
// beside its date. "Live" was a label on the ordinary case — the date, the tee
// time and the spot count already say the round is up — and a word on every row
// made the states a host actually has to read harder to pick out. A status with
// no entry here gets no chip.
const STATUS_META: Partial<
  Record<HostedEventStatus, { label: string; dot: string; text: string }>
> = {
  pending_approval: AWAITING_REVIEW,
  completed: { label: "Finished", dot: "bg-blue-500", text: "text-blue-700" },
  pending_credit_approval: { label: "Credit pending", dot: "bg-amber-500", text: "text-amber-700" },
  credits_awarded: { label: "Credit paid", dot: "bg-green-600", text: "text-green-700" },
  cancelled: { label: "Cancelled", dot: "bg-red-500", text: "text-red-600" },
};

// The sentence that used to follow the chip — "We'll notify you once it's done."
// — is gone. Rounds at a venue already on LinkUp don't wait on anything now, so
// the only events wearing this are rounds at a club we haven't set up yet, where
// the chip alone is the fact and a promise about notifications was both noise and
// one more thing to keep true.

/** One venue's rounds. A host listing several dates at a club sees one card. */
interface VenueGroup {
  courseId: string;
  name: string;
  city: string | null;
  events: HostedEvent[];
}

function groupByVenue(events: HostedEvent[]): VenueGroup[] {
  const byCourse = new Map<string, VenueGroup>();
  for (const e of events) {
    const group = byCourse.get(e.course_id) ?? {
      courseId: e.course_id,
      name: e.course?.name ?? "Event",
      city: e.course?.city ?? null,
      events: [],
    };
    group.events.push(e);
    byCourse.set(e.course_id, group);
  }
  // Soonest first inside a card; the API already orders the events themselves.
  for (const g of byCourse.values()) {
    g.events.sort((a, b) => a.event_date.localeCompare(b.event_date));
  }
  return Array.from(byCourse.values());
}

export default function HostPastRoundsPage() {
  const [events, setEvents] = useState<HostedEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);
  const showToast = useCallback((msg: string, ok = true) => {
    setToast({ msg, ok });
    setTimeout(() => setToast(null), 3500);
  }, []);

  const load = useCallback(async () => {
    const res = await fetch("/api/host/events");
    const json = await res.json().catch(() => ({}));
    if (res.ok) setEvents(Array.isArray(json.events) ? json.events : []);
    else showToast(json.error ?? "Could not load events.", false);
    setLoading(false);
  }, [showToast]);

  useEffect(() => {
    load();
  }, [load]);

  const groups = useMemo(() => groupByVenue(events), [events]);

  return (
    <div className="p-4 sm:p-8 max-w-3xl mx-auto">
      <AdminPageHeader
        title="Past rounds"
        description="Rounds listed before events moved onto the calendar. Send the photo of one you’ve played to earn its credit."
      />

      {loading ? (
        <ContentLoader />
      ) : events.length === 0 ? (
        <AdminCard>
          <div className="py-10 text-center">
            <p className="text-sm text-gray-500">
              No past rounds.
            </p>
          </div>
        </AdminCard>
      ) : (
        <div className="space-y-3">
          {groups.map((g) => (
            <VenueCard
              key={g.courseId}
              group={g}
              onChanged={load}
              onToast={showToast}
            />
          ))}
        </div>
      )}

      {toast && (
        <div
          className={`fixed top-6 right-6 z-[60] px-4 py-3 rounded-xl shadow-lg text-sm font-medium ${toast.ok ? "bg-green-900 text-white" : "bg-red-600 text-white"}`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}

// ---- Venue card ---------------------------------------------

const VenueCard = memo(function VenueCard({
  group,
  onChanged,
  onToast,
}: {
  group: VenueGroup;
  onChanged: () => void;
  onToast: (msg: string, ok?: boolean) => void;
}) {
  // Any date still with us means the event is. A host who lists a week of
  // dates submits them together, so this is nearly always all of them.
  const awaitingReview = group.events.some(
    (e) => e.status === "pending_approval",
  );

  return (
    <section className="card overflow-hidden">
      <header className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-b border-gray-100">
        <div className="min-w-0">
          {/* Title and, when the event is still with us, what's happening to
              it — the same dotted chip the date rows use for every other state,
              so one event reads like the rest of the list. Three words, because
              that is the whole of what we can honestly say: the club isn't set
              up yet. */}
          <h2 className="text-sm font-semibold text-gray-900">
            <span className="align-middle">{group.name}</span>
            {awaitingReview && (
              <span
                className={`ml-2 inline-flex items-center gap-1.5 align-middle text-xs font-normal ${AWAITING_REVIEW.text}`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${AWAITING_REVIEW.dot}`}
                />
                {AWAITING_REVIEW.label}
              </span>
            )}
          </h2>
          {group.city && (
            <p className="text-xs text-gray-400 mt-0.5 truncate">{group.city}</p>
          )}
        </div>
        <span className="text-xs text-gray-400 flex-shrink-0 whitespace-nowrap">
          {group.events.length}{" "}
          {group.events.length === 1 ? "date" : "dates"}
        </span>
      </header>

      <ul className="divide-y divide-gray-100">
        {group.events.map((e) => (
          <EventRow key={e.id} event={e} onChanged={onChanged} onToast={onToast} />
        ))}
      </ul>
    </section>
  );
});

// ---- Who's coming ------------------------------------------

/** How many faces before the rest become a "+n". */
const MAX_FACES = 4;

/**
 * The people on one round, as a row of overlapping faces.
 *
 * Ringed in white so an overlapping stack still reads as separate people, and
 * titled with the full name so a host can hover one on a desktop. Hidden from
 * screen readers, which can make nothing of four cropped photos — the button
 * around it carries the count, and opens the names for everyone.
 *
 * Unoptimized images on purpose: a member's avatar can be hosted wherever their
 * profile put it, and next/image throws outright on a hostname that isn't in
 * next.config's remotePatterns — taking the row down over one face.
 */
function PlayerFaces({ players }: { players: EventPlayer[] }) {
  // With one over the limit, showing MAX_FACES and "+1" costs the same room as
  // showing them all, so the cut only happens when it actually saves space.
  const shown =
    players.length > MAX_FACES ? players.slice(0, MAX_FACES - 1) : players;
  const more = players.length - shown.length;
  // Their address rather than the word "Member" when we hold no name — a face
  // with no name is the one case this title has to earn. See nameOrEmail.
  const name = (p: EventPlayer) =>
    nameOrEmail(`${p.first_name} ${p.last_name}`, p.email) || "Member";

  return (
    // Labelled on the button that wraps it, so the faces themselves are
    // decoration as far as a screen reader is concerned.
    <span aria-hidden className="flex -space-x-1.5 flex-shrink-0">
      {shown.map((p) =>
        p.avatar_url ? (
          <Image
            key={p.member_id}
            src={p.avatar_url}
            alt=""
            title={name(p)}
            width={24}
            height={24}
            unoptimized
            className="w-6 h-6 rounded-full object-cover ring-2 ring-white bg-green-100"
          />
        ) : (
          <span
            key={p.member_id}
            title={name(p)}
            className="w-6 h-6 rounded-full ring-2 ring-white bg-green-900 text-white flex items-center justify-center text-[10px] font-bold uppercase leading-none"
          >
            {p.first_name.charAt(0) || "?"}
          </span>
        ),
      )}
      {more > 0 && (
        <span className="w-6 h-6 rounded-full ring-2 ring-white bg-green-100 text-green-900 flex items-center justify-center text-[10px] font-bold leading-none tabular-nums">
          +{more}
        </span>
      )}
    </span>
  );
}

// ---- One date -----------------------------------------------

const EventRow = memo(function EventRow({
  event,
  onChanged,
  onToast,
}: {
  event: HostedEvent;
  onChanged: () => void;
  onToast: (msg: string, ok?: boolean) => void;
}) {
  const meta = STATUS_META[event.status];
  const awaitingApproval = event.status === "pending_approval";
  // Whether a proof is in, what the button should say, and what to tell them —
  // all from one place, because the status alone can't answer the first of those.
  const proof = eventProofState(event);
  const proofImage = currentProof(event);
  // Everyone at the round: reserved through the event, plus members who booked
  // the venue that day. The roster is the headcount as well as the faces — it
  // was filled_spots + booked_spots, which counts a member who did both twice,
  // so the number could say four while three faces were shown. filled_spots is
  // still what capacity is enforced against in SQL, which is why it isn't this.
  const players = event.players ?? [];
  const playing = players.length;
  // The roster the sheet is showing, or null when it's shut. Held per row rather
  // than on the page: only one is ever open, and the sheet portals to the body,
  // so there is nothing for the page to coordinate.
  const [openRoster, setOpenRoster] = useState<RoundPlayers | null>(null);
  // Whether anything was ticked while it was open. The list is only re-read on
  // close: each tick has already been saved, and refetching under an open sheet
  // would be a request per tap for a screen that already shows the answer.
  const [attendanceSaved, setAttendanceSaved] = useState(false);

  /**
   * Records who played. The sheet sends the whole set on every tick, so this is
   * a replace rather than a change, and a refusal is reported here and reverted
   * there — the host is the only person who can tell us this, and a tick that
   * silently didn't save would read as one that did.
   */
  const saveAttendance = useCallback(
    async (memberIds: string[]) => {
      const res = await fetch(`/api/host/events/${event.id}/attendance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ member_ids: memberIds }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        onToast(json.error ?? "Could not save who played.", false);
        return false;
      }
      setAttendanceSaved(true);
      return true;
    },
    [event.id, onToast],
  );

  const closeRoster = useCallback(() => {
    setOpenRoster(null);
    // So reopening it shows what was saved rather than what the row was built
    // with.
    if (attendanceSaved) {
      setAttendanceSaved(false);
      onChanged();
    }
  }, [attendanceSaved, onChanged]);

  // At most one line of explanation, and only where the state needs one — four
  // possible notes stacked under every row was most of the old card's height.
  //
  // Nothing for a round awaiting approval: the chip beside the date now says
  // it, and saying it twice on one row was the loudest thing on a screen where
  // the host has nothing to do about it.
  const note = proof.note
    ? { tone: PROOF_NOTE_CLASS[proof.note.tone], text: proof.note.text }
    : event.status === "cancelled" && event.rejection_reason
      ? { tone: "text-red-600", text: `Taken down: ${event.rejection_reason}` }
      : event.status === "cancelled" && event.cancellation_reason
        ? { tone: "text-gray-400", text: `Cancelled: ${event.cancellation_reason}` }
        : null;

  return (
    <li className="px-4 sm:px-5 py-3">
      {/* One line at every width: the date and its numbers read left, the faces
          and anything to do read right, vertically centred against them. It used
          to stack on a phone, from when the row carried Edit and Cancel too —
          with those gone there's room, and the faces belong beside the round
          rather than dropped underneath it. */}
      <div className="flex items-center gap-3 sm:gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="text-sm font-medium text-gray-900">
              {fmtDate(event.event_date)}
            </p>
            {/* Every state that has a chip, except the one the title already
                carries. A live round has none — see STATUS_META. */}
            {!awaitingApproval && meta && (
              <span className={`inline-flex items-center gap-1.5 text-xs ${meta.text}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
                {meta.label}
              </span>
            )}
          </div>
          <p className="text-xs text-gray-500 mt-0.5">
            {event.tee_time ? `${fmtTime(event.tee_time)} · ` : ""}
            {playing} of {event.total_spots} spots
            {event.dinner ? " · dinner" : ""}
          </p>
        </div>

        <div className="flex items-center justify-end gap-2 flex-wrap">
          {/* Who is coming, as faces, and the way into their names — the same
              gesture the member app's booking calendar uses. This used to be a
              count that opened a whole page to answer a question a row of
              circles answers in place. Nothing when the round is empty: the spot
              line above already says "0 of 4".

              To the left of the upload button on purpose: once the round has run
              these two are one job done in one place — tick who played, then send
              the photo of them — and the list is the half that comes first. */}
          {players.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setOpenRoster({
                  date: event.event_date,
                  venueName: event.course?.name ?? "This venue",
                  teeTime: event.tee_time,
                  players,
                  // Only once the round has happened, which is the same moment
                  // the upload button appears beside this — see canMarkAttendance.
                  ...(proof.canUpload ? { onMarkAttendance: saveAttendance } : {}),
                })
              }
              aria-label={
                proof.canUpload
                  ? `Who played on ${fmtDate(event.event_date)} — ${playing} ${playing === 1 ? "member" : "members"}, mark who attended`
                  : `Who's coming on ${fmtDate(event.event_date)} — ${playing} ${playing === 1 ? "member" : "members"}`
              }
              className="focus-ring rounded-full p-0.5 -m-0.5 hover:bg-gray-100"
            >
              <PlayerFaces players={players} />
            </button>
          )}
          {proof.canUpload && (
            <ProofControl event={event} onDone={onChanged} onToast={onToast} />
          )}
        </div>
      </div>

      <RoundPlayersSheet round={openRoster} onClose={closeRoster} />

      {/* Either half can stand alone: a settled round has a photo worth seeing
          and nothing left to say, and a note can exist before any photo does. */}
      {(note || proofImage) && (
        <div className="flex items-center gap-2 mt-2">
          {/* The photo itself, small. A line of text saying proof was sent is
              easy to miss and impossible to check; the thumbnail is the actual
              indicator, and it opens the full image. */}
          {proofImage && (
            <a
              href={proofImage.image_url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-shrink-0"
              aria-label="View the proof you submitted"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={proofImage.image_url}
                alt=""
                className="w-8 h-8 rounded object-cover border border-gray-200"
              />
            </a>
          )}
          {note && <p className={`text-[11px] ${note.tone}`}>{note.text}</p>}
        </div>
      )}
    </li>
  );
});
