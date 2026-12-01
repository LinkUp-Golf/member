"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Flag, Plus, X } from "lucide-react";
import NewClubFields from "@/components/host/NewClubFields";
import { useProfile } from "@/hooks/useProfile";
import { apiClient } from "@/lib/api-client";
import { Spinner } from "@/components/ui/Loading";
import AppShell from "@/components/layout/AppShell";
import { HOST_EVENT_GUEST_RATE_USD } from "@/lib/constants";
import {
  clubRequest,
  emptyNewClub,
  newClubStarted,
  validateNewClub,
  type NewClubErrors,
} from "@/lib/hosts/new-linkup";
import type { Host, Course } from "@/types";

const fmtMoney = (n: number) =>
  n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });

type VenueOption = Pick<Course, "id" | "name" | "city"> & {
  /** 'pending' for a club the applicant proposed that an admin hasn't set up yet. */
  approval_status?: Course["approval_status"];
};

interface HostState {
  host: Pick<Host, "id" | "name" | "status"> | null;
  venues?: VenueOption[];
}

export default function HostApplicationPage() {
  const { user } = useProfile();
  const [state, setState] = useState<HostState>({ host: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // A failed status read is not the same as "you have never applied". Rendering
  // the apply form on a failed load showed a blank form to someone with a live
  // application, whose submit then 409'd with "you already have one under review".
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    const res = await apiClient.get<HostState>("/api/host/application");
    if (res.data) {
      setState(res.data);
      setLoadFailed(false);
    } else {
      setLoadFailed(true);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (user) load();
  }, [user, load]);

  // Re-read when the tab regains focus. Nothing waits on an admin any more, but
  // a host row can still appear from elsewhere — the GHL host tag grants one on
  // login — and this page should show that rather than an apply form.
  useEffect(() => {
    if (!user) return;
    const onFocus = () => {
      if (document.visibilityState === "visible") load();
    };
    window.addEventListener("visibilitychange", onFocus);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("visibilitychange", onFocus);
      window.removeEventListener("focus", onFocus);
    };
  }, [user, load]);

  const router = useRouter();

  const { host } = state;
  // Nothing waits any more: a submission makes the member a host before the
  // request returns. What used to be three states — pending, rejected, host —
  // is one.

  // The host row is the role — an admin can grant it without an application.
  // Suspended hosts are excluded: the workspace gates refuse them, so offering
  // the dashboard link would be a closed loop.
  const isHost = !!host && host.status === "active";

  return (
    <AppShell
      header={
        <div className="top-bar flex items-center justify-between">
          <div>
            <div
              className="font-sans font-black text-2xl"
              style={{ color: "var(--color-gold)" }}
            >
              Become a Host
            </div>
            <div className="logo-subtitle">
              Run your own rounds and earn credits
            </div>
          </div>
        </div>
      }
    >
      {/* Three-quarter width on a wide screen, centred; full width on a phone,
          where anything narrower just wastes the screen. */}
      <div className="px-5 py-5 pb-8 w-full md:w-3/4 md:mx-auto">
        {loading ? (
          <div className="py-16 flex justify-center">
            <Spinner className="w-5 h-5 text-green-900" />
          </div>
        ) : (
          <>
            {/* How it works */}
            <div className="card card-pad mb-5 space-y-3">
              <p className="section-label">How it works</p>
              <Step
                n={1}
                text="Tell us the private or semi-private golf club where you have a membership and would like to host LinkUps. You may select from the list below or add a new club not already on the list."
              />
              <Step
                n={2}
                text="Post your events on the LinkUp calendar from your host screen: the date, the tee time, how many foursomes and the price. Confirm each one once the club has."
              />
              <Step
                n={3}
                text="Members sign up on the LinkUp calendar and pay at the club. We tell you who is playing."
              />
              <Step
                n={4}
                text={`For each event you submit proof of hosting with a group pic, you receive LinkUp credit of ${fmtMoney(HOST_EVENT_GUEST_RATE_USD)}, which you can spend on any LinkUp round.`}
              />
            </div>

            {/* Already a host */}
            {isHost && (
              <div className="card card-pad mb-5">
                <StatusPill label="Approved" tone="green" />
                <p className="text-sm text-green-900/70 leading-relaxed mt-3">
                  You&apos;re a host, operating as <strong>{host.name}</strong>.
                  Create events and track your credits from your dashboard.
                </p>

                {/* Which clubs the approval granted. Previously the only way to
                    find this out was to open the event form's course dropdown. */}
                {state.venues && state.venues.length > 0 && (
                  <div className="mt-3 space-y-1">
                    {state.venues.map((v) => (
                      <p
                        key={v.id}
                        className="text-xs text-green-900/60 flex items-center gap-1.5"
                      >
                        <span className="w-1 h-1 rounded-full bg-green-900/40 flex-shrink-0" />
                        {v.city ? `${v.name} — ${v.city}` : v.name}
                        {v.approval_status === "pending" && (
                          <span className="text-yellow-700">(pending)</span>
                        )}
                      </p>
                    ))}
                  </div>
                )}

                <Link
                  href="/host"
                  className="btn btn-gold btn-full justify-center mt-4"
                >
                  Open host dashboard
                </Link>
              </div>
            )}

            {/* Status couldn't be read — say so rather than implying the member
                has never applied, which is what an unguarded apply form does. */}
            {loadFailed && !isHost && (
              <div className="card card-pad mb-5">
                <StatusPill label="Unavailable" tone="yellow" />
                <p className="text-sm text-green-900/70 leading-relaxed mt-3">
                  We couldn&apos;t load your host status. Check your connection and
                  try again.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setLoading(true);
                    load();
                  }}
                  className="btn btn-gold btn-full justify-center mt-4"
                >
                  Try again
                </button>
              </div>
            )}

            {/* The form — the only thing on this page for a member who
                isn't a host yet. Submitting it makes them one. */}
            {!loadFailed && !isHost && (
              <ApplicationForm
                heading="Become a host"
                error={error}
                onSubmit={async (course_ids) => {
                  setError(null);
                  const res = await apiClient.post("/api/host/application", {
                    course_ids,
                  });
                  if (res.error) {
                    setError(res.error.message);
                    return false;
                  }
                  // They are a host as of this response — there is nothing to
                  // come back to this page for, so send them to the workspace
                  // rather than re-rendering it as an approved card.
                  router.replace("/host");
                  return true;
                }}
              />
            )}

            {!isHost && (
              <p className="text-xs text-green-900/35 text-center mt-5 flex items-center justify-center gap-1.5">
                <Flag className="w-3.5 h-3.5" strokeWidth={1.75} />
                Credits are awarded after each event, once an admin approves
                your proof.
              </p>
            )}
          </>
        )}
      </div>
    </AppShell>
  );
}

// ---- Application form ---------------------------------------
//
// The clubs they'd host at: listed ones, and one that isn't on LinkUp yet. No
// dates — they post events from the host screen (Greg, 2026-11-30).

function ApplicationForm({
  heading,
  error,
  onSubmit,
}: {
  heading: string;
  /** Server-side error. */
  error: string | null;
  onSubmit: (courseIds: string[]) => Promise<boolean>;
}) {
  const [venues, setVenues] = useState<VenueOption[]>([]);
  // Distinguish "still loading" from "there genuinely are none" — otherwise a
  // failed fetch leaves the applicant staring at a loading line forever.
  const [venuesLoaded, setVenuesLoaded] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [clubOpen, setClubOpen] = useState(false);
  const [club, setClub] = useState(emptyNewClub);
  const [clubErrors, setClubErrors] = useState<NewClubErrors>({});
  // Proposing the club itself failed — said beside the fields, since nothing
  // was submitted.
  const [clubError, setClubError] = useState<string | null>(null);
  const [venueError, setVenueError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    apiClient.get<{ courses: VenueOption[] }>("/api/courses").then((res) => {
      if (res.data?.courses) setVenues(res.data.courses);
      setVenuesLoaded(true);
    });
  }, []);

  const toggle = (id: string) => {
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
    setVenueError(null);
  };

  async function submit() {
    const proposing = clubOpen && newClubStarted(club);
    const errs = proposing ? validateNewClub(club) : {};
    setClubErrors(errs);
    if (Object.keys(errs).length) return;
    if (picked.length === 0 && !proposing) {
      setVenueError("Choose at least one venue you want to host at, or add a club.");
      return;
    }
    setSubmitting(true);
    try {
      let courseIds = picked;
      // The club goes in first, as a pending course, so the application can
      // name it by id. Retrying finds the same pending course.
      if (proposing) {
        setClubError(null);
        const res = await apiClient.post<{ course: { id: string } }>(
          "/api/courses/request",
          clubRequest(club),
        );
        const courseId = res.data?.course?.id;
        if (res.error || !courseId) {
          setClubError(res.error?.message ?? "Could not add that club. Try again.");
          return;
        }
        courseIds = Array.from(new Set([...picked, courseId]));
      }
      await onSubmit(courseIds);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="card card-pad space-y-4"
      noValidate
    >
      <p className="section-label">{heading}</p>

      <fieldset>
        <legend className="text-xs text-green-900/50 mb-1.5 block">
          Which venues do you want to host at?
        </legend>

        {!venuesLoaded ? (
          <p className="text-xs text-green-900/35">Loading venues…</p>
        ) : (
          <div className="space-y-1.5">
            {venues.map((v) => (
              <label
                key={v.id}
                className="flex items-center gap-3 rounded-xl border border-green-900/10 px-3 py-2.5 cursor-pointer"
              >
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-green-900/30 text-green-900 focus:ring-green-800"
                  checked={picked.includes(v.id)}
                  onChange={() => toggle(v.id)}
                />
                <span className="text-sm text-green-900/80">
                  {v.city ? `${v.name} — ${v.city}` : v.name}
                </span>
                {v.approval_status === "pending" && (
                  <span className="ml-auto text-xs font-medium px-2 py-0.5 rounded-full text-yellow-700 bg-yellow-50">
                    Pending
                  </span>
                )}
              </label>
            ))}
          </div>
        )}

        <div className="mt-2.5">
          {clubOpen ? (
            <div className="rounded-xl border border-green-900/15 bg-white p-3 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-green-950">Add a club</p>
                  <p className="text-[11px] text-green-900/45 leading-snug mt-0.5">
                    A club that isn&apos;t on LinkUp yet. We&apos;ll set it up and
                    tell you, then you can post events there.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setClubOpen(false);
                    setClub(emptyNewClub());
                    setClubErrors({});
                    setClubError(null);
                  }}
                  aria-label="Remove the club"
                  className="focus-ring -mt-0.5 -mr-0.5 p-0.5 rounded text-green-900/35 hover:text-green-900/70"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={2.2} />
                </button>
              </div>
              <NewClubFields
                value={club}
                onChange={(next) => {
                  setClub(next);
                  setClubErrors({});
                  setClubError(null);
                  setVenueError(null);
                }}
                errors={clubErrors}
                tone="member"
                idPrefix="apply-club"
              />
              {clubError && <p className="text-xs text-red-500">{clubError}</p>}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setClubOpen(true)}
              className="focus-ring inline-flex items-center gap-1.5 text-xs font-semibold text-green-800 hover:text-green-900"
            >
              <Plus className="w-3.5 h-3.5 flex-shrink-0" strokeWidth={2.2} />
              Can&apos;t find your club? Add it
            </button>
          )}
        </div>

        {venueError && <p className="text-xs text-red-500 mt-1.5">{venueError}</p>}
      </fieldset>

      {error && <p className="text-xs text-red-500">{error}</p>}

      <button
        type="submit"
        disabled={submitting}
        className="btn btn-gold btn-full justify-center"
      >
        {submitting ? <Spinner className="w-4 h-4 text-green-900" /> : "Submit application"}
      </button>
    </form>
  );
}

// ---- Sub-components -----------------------------------------

const PILL_TONES = {
  green: "text-green-800 bg-green-100",
  yellow: "text-yellow-700 bg-yellow-50",
  red: "text-red-500 bg-red-50",
} as const;

function StatusPill({
  label,
  tone,
}: {
  label: string;
  tone: keyof typeof PILL_TONES;
}) {
  return (
    <span
      className={`text-xs font-medium px-2.5 py-1 rounded-full ${PILL_TONES[tone]}`}
    >
      {label}
    </span>
  );
}

function Step({ n, text }: { n: number; text: string }) {
  return (
    <div className="flex gap-3 items-start">
      <div className="w-6 h-6 rounded-full bg-green-900 text-gold text-xs font-semibold flex items-center justify-center flex-shrink-0 mt-0.5">
        {n}
      </div>
      <p className="text-sm text-green-900/70 leading-relaxed">{text}</p>
    </div>
  );
}
