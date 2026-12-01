"use client";

// Host dashboard: event statistics and the credit summary at a glance.

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import {
  AdminPageHeader,
  StatCard,
  AdminCard,
} from "@/components/admin/AdminUI";
import { ContentLoader } from "@/components/ui/Loading";
import type { HostEventCounts } from "@/lib/events/host-counts";
import type { CreditSummary, Host } from "@/types";

const fmtMoney = (n: number) =>
  n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

interface OverviewResponse {
  host: Host;
  events: HostEventCounts;
  credits: CreditSummary;
}

export default function HostOverviewPage() {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const res = await fetch("/api/host/overview");
    const json = await res.json().catch(() => ({}));
    if (res.ok) setData(json);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="p-4 sm:p-8 max-w-4xl mx-auto">
      <AdminPageHeader
        title="Host Dashboard"
        description={
          data ? `Hosting as ${data.host.name}` : "Your events and credits"
        }
        action={
          <Link href="/host/events" className="btn btn-gold btn-sm">
            Manage events
          </Link>
        }
      />

      {loading ? (
        <ContentLoader />
      ) : !data ? (
        <div className="py-16 text-center text-sm text-red-500">
          Could not load your dashboard.
        </div>
      ) : (
        <>
          <p className="section-label mb-3">Events</p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-8">
            <StatCard
              label="To confirm"
              value={data.events.unconfirmed}
              sub="Not confirmed with the club"
              colour="gold"
            />
            <StatCard
              label="Upcoming"
              value={data.events.upcoming}
              sub="On the calendar"
              colour="green"
            />
            <StatCard
              label="Played"
              value={data.events.played}
              sub="Events that ran"
              colour="blue"
            />
            <StatCard
              label="Cancelled"
              value={data.events.cancelled}
              sub="Called off"
              colour="gray"
            />
          </div>

          <p className="section-label mb-3">Credits</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-8">
            <StatCard
              label="Earned"
              value={fmtMoney(data.credits.earned)}
              sub="Approved to date"
              colour="green"
            />
            <StatCard
              label="Redeemed"
              value={fmtMoney(data.credits.redeemed)}
              sub="Spent"
              colour="gray"
            />
            <StatCard
              label="Available"
              value={fmtMoney(data.credits.balance)}
              sub="Balance"
              colour="gold"
              large
            />
          </div>

          <AdminCard title="How credits work">
            <ul className="text-sm text-gray-600 space-y-2 list-disc pl-5">
              <li>
                After an event you hosted, send a photo of the group from My
                Events. One credit per day at a venue, when at least one member
                played.
              </li>
              <li>
                An admin reviews your proof and approves the credit — based on
                your member guest rate.
              </li>
              <li>
                Redeem your available balance any time from the Credits tab.
              </li>
            </ul>
          </AdminCard>
        </>
      )}
    </div>
  );
}
