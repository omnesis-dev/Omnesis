// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import type Database from "better-sqlite3";
import type { DaySummary } from "./history.js";

type Db = Database.Database;
type Check = (group: string, name: string, expected: unknown, actual: unknown) => void;
type Metrics = Record<string, number | string>;
const day = 86_400_000;
const elapsed = (start: string, end: string) => (Date.parse(end) - Date.parse(start)) / day;

/** Offline fixture controls. These checks answer temporal and aggregation
 * questions directly from the stored rows. They measure neither model quality
 * nor the production agent's ability to find the evidence. */
export function longitudinal(db: Db) {
  const failures: Array<{ group: string; case: string; expected: unknown; actual: unknown }> = [];
  const groups: Record<string, { checks: number; failed: number }> = {};
  const metrics: Metrics = {};
  let checks = 0;
  const check: Check = (group, name, expected, actual) => {
    const bucket = (groups[group] ??= { checks: 0, failed: 0 });
    bucket.checks++;
    checks++;
    if (!isDeepStrictEqual(expected, actual)) {
      bucket.failed++;
      failures.push({ group, case: name, expected, actual });
    }
  };
  const days = db
    .prepare<[], { date: string; summary: string }>("SELECT date,summary FROM days ORDER BY date")
    .all()
    .map((row) => ({ date: row.date, summary: JSON.parse(row.summary) as DaySummary }));
  calendar(days, check, metrics);
  wearable(db, days, check, metrics);
  nativeJourneys(db, check, metrics);
  nativeTraining(db, check, metrics);
  nativeMoney(db, check, metrics);
  return {
    checks,
    passed: checks - failures.length,
    failed: failures.length,
    groups,
    metrics,
    failures,
  };
}

type Days = Array<{ date: string; summary: DaySummary }>;
function calendar(days: Days, check: Check, metrics: Metrics) {
  const dates = days.map((d) => d.date);
  metrics.days = days.length;
  check("calendar", "inclusive range", ["2016-09-01", "2026-10-02"], [dates.at(0), dates.at(-1)]);
  check(
    "calendar",
    "leap days",
    ["2020-02-29", "2024-02-29"],
    dates.filter((d) => d.endsWith("-02-29")),
  );
  check(
    "calendar",
    "nonconsecutive or mislabelled days",
    [],
    days
      .filter(
        ({ date, summary }, i) =>
          date !== summary.date || (i > 0 && elapsed(dates[i - 1]!, date) !== 1),
      )
      .map((d) => d.date),
  );
  const residences = days.filter(({ summary }, i) => summary.home !== days[i - 1]?.summary.home);
  check(
    "residence",
    "occupancy rather than lease dates",
    [
      ["2016-09-01", "Example Lane"],
      ["2018-07-14", "Sample Terrace"],
      ["2020-08-17", "Example Street"],
      ["2023-04-22", "Fictional Gardens"],
    ],
    residences.map(({ date, summary }) => [date, summary.home]),
  );
  check(
    "residence",
    "physical moves",
    residences.slice(1).map((d) => d.date),
    days
      .filter((d) => d.summary.mode === "move" && d.summary.programme === "carry boxes")
      .map((d) => d.date),
  );
  check(
    "residence",
    "placement days away while London flat retained",
    70,
    days.filter(
      ({ date, summary: s }) =>
        date >= "2019-07-01" &&
        date <= "2019-09-08" &&
        s.mode === "trip" &&
        s.home === "Sample Terrace",
    ).length,
  );
  check(
    "commute",
    "no commute in offsite interval",
    0,
    days.filter(
      (d) =>
        d.date >= "2020-03-23" &&
        d.date < "2021-09-01" &&
        ["bike", "rail"].includes(d.summary.mode),
    ).length,
  );
  const officeRate = (from: string, to: string) => {
    const working = days.filter(
      ({ date }) => date >= from && date < to && ![0, 6].includes(new Date(date).getUTCDay()),
    );
    return Math.round(
      (100 * working.filter((d) => ["rail", "bike"].includes(d.summary.mode)).length) /
        working.length,
    );
  };
  metrics.officeBeforePct = officeRate("2019-09-09", "2020-03-23");
  metrics.officeHybridPct = officeRate("2021-09-01", "2026-10-03");
  check(
    "commute",
    "hybrid weekday share lower than prior share",
    true,
    metrics.officeHybridPct > 0 && metrics.officeHybridPct < metrics.officeBeforePct,
  );
}

interface Aggregate {
  date: string;
  samples: number;
  peak: number;
  steps: number;
  rideMetres: number;
  activeMinutes: number;
  first: string;
  last: string;
  misaligned: number;
  invalidRides: number;
}
function wearable(db: Db, days: Days, check: Check, metrics: Metrics) {
  // Independent reconstruction of every day's totals. UTC sample bins belong
  // to the synthetic generator. Real sleep stages below use local nightOf.
  const aggregates = db
    .prepare<[], Aggregate>(
      `
 SELECT substr(source_created_at,1,10) AS date, count(*) AS samples,
   max(json_extract(content,'$.bpm')) AS peak,
   sum(json_extract(content,'$.steps')) AS steps,
   sum(json_extract(content,'$.rideMetres')) AS rideMetres,
   sum(title IN ('carry boxes','explore','photo walk','lunch walk','bike','intervals','long run','easy run'))*15 AS activeMinutes,
   min(source_created_at) AS first,max(source_created_at) AS last,
   sum(source_created_at<>id OR unixepoch(source_created_at)%900<>0) AS misaligned,
   sum((title='bike')<>(json_extract(content,'$.rideMetres')>0)) AS invalidRides
 FROM documents WHERE source_id='wearable' GROUP BY substr(source_created_at,1,10)
 `,
    )
    .all();
  const byDate = new Map(aggregates.map((a) => [a.date, a]));
  const missing = days.filter((d) => !byDate.has(d.date));
  const observed = days.filter((d) => byDate.has(d.date));
  const total = (
    column: "samples" | "steps" | "rideMetres" | "activeMinutes" | "misaligned" | "invalidRides",
  ) => aggregates.reduce((sum, row) => sum + row[column], 0);
  metrics.samples = total("samples");
  metrics.steps = total("steps");
  metrics.rideMetres = total("rideMetres");
  metrics.activeMinutes = total("activeMinutes");
  metrics.observedDays = observed.length;
  metrics.outageDays = missing.length;
  metrics.missingIntervals = days.length * 96 - metrics.samples;
  metrics.observedMeanSteps = Math.round(metrics.steps / observed.length);
  check(
    "wearable",
    "missing days explicitly lack samples",
    missing.map((d) => d.date),
    days.filter((d) => !d.summary.samples).map((d) => d.date),
  );
  check("wearable", "nonempty outage control", true, missing.length > 0 && observed.length > 0);
  check("wearable", "unmatched observation dates", 0, byDate.size - observed.length);
  check("wearable", "quarter hour alignment", 0, total("misaligned"));
  check("wearable", "distances only when riding", 0, total("invalidRides"));
  check(
    "wearable",
    "partial coverage days",
    true,
    aggregates.some((r) => r.samples > 0 && r.samples < 96),
  );
  check(
    "wearable",
    "observation bounds",
    [],
    aggregates.filter((r) => r.samples > 96 || elapsed(r.first, r.last) >= 1).map((r) => r.date),
  );
  check(
    "wearable",
    "excluding outages changes the denominator",
    true,
    metrics.observedMeanSteps > Math.round(metrics.steps / days.length),
  );
  // One assertion per month across all measures. Report the dates that differ,
  // instead of inflating a score with one check per reading.
  const months = new Set(days.map((d) => d.date.slice(0, 7)));
  for (const month of months) {
    const mismatched = observed.filter(
      ({ date, summary }) =>
        date.startsWith(month) &&
        (["samples", "steps", "rideMetres", "peak", "activeMinutes"] as const).some(
          (k) => byDate.get(date)![k] !== summary[k],
        ),
    );
    check(
      "monthlyReconstruction",
      month,
      [],
      mismatched.map((d) => d.date),
    );
  }
  const charges = db
    .prepare<[], { charges: number; malformed: number }>(
      `
   SELECT count(*) AS charges,sum(json_extract(content,'$.after')<>100 OR json_extract(content,'$.remaining')>=35) AS malformed
   FROM documents WHERE source_id='device' AND title='Charge cycle'`,
    )
    .get()!;
  metrics.chargeIntervals = charges.charges;
  check(
    "wearable",
    "charge intervals sit outside observations",
    true,
    charges.charges > 0 && charges.charges < metrics.missingIntervals,
  );
  check("wearable", "malformed charge receipts", 0, charges.malformed);
}

// Native row IDs encode the source path. Do not rely on regenerated titles,
// flattened dates or the scenario answers to locate or interpret these rows.
function native<T>(db: Db, path: string): T[] {
  return db
    .prepare<[string], { content: string }>("SELECT content FROM documents WHERE id GLOB ?")
    .all(path + "/*")
    .map((r) => JSON.parse(r.content) as T);
}
interface Chat {
  externalId: string;
  date: string;
  messages: Array<{ from: string; text: string; at: string }>;
}
interface Mail {
  externalId: string;
  body: string;
  sentAt: string;
}
function nativeJourneys(db: Db, check: Check, metrics: Metrics) {
  const chats = native<Chat>(db, "whatsapp-messages/messages.json");
  const visits = native<{
    id: string;
    locality: string;
    arrivalTime: string;
    departureTime: string;
  }>(db, "core-location-visits/visits.json");
  const chat = (key: string) => chats.find((c) => c.externalId === key);
  const toDay = (time: string) => time.slice(0, 10);
  const plans = [
    ["lyon-2017", "Lyon", 10],
    ["paris-2018", "Paris", 5],
    ["placement-2019", "San Francisco", 70],
    ["lyon-2022", "Lyon", 10],
    ["porto-2024", "Porto", 8],
  ] as const;
  let confirmed = 0;
  for (const [id, city, duration] of plans) {
    const start = chat("sb-trip-" + id + "-arrival")?.messages.find(
      (m) => m.from === "self" && m.text.includes(city),
    );
    const end = chat("sb-trip-" + id + "-home")?.messages.find(
      (m) => m.from === "self" && m.text.includes("back at the London flat"),
    );
    const visit = visits.find((v) => v.id === "sb-trip-" + id + "-visit");
    const span = start && end ? elapsed(toDay(start.at), toDay(end.at)) + 1 : null;
    check("nativeTravel", id + " inclusive time away", duration, span);
    const independent = !!(
      visit &&
      start &&
      end &&
      visit.locality === city &&
      toDay(visit.arrivalTime) >= toDay(start.at) &&
      visit.departureTime <= end.at
    );
    check("nativeTravel", id + " presence between first-person reports", true, independent);
    if (independent && span === duration) confirmed++;
  }
  metrics.confirmedTrips = confirmed;
  const arrived = chat("sb-trip-arrived")?.date;
  const home = chat("sb-trip-home")?.date;
  const rental = native<Mail>(db, "gmail/messages.json").find(
    (m) => m.externalId === "sb-france-car",
  );
  const times = rental?.body
    .match(/\d+ May 2025 at 10:00/g)
    ?.map((s) => Date.parse(s.replace(" at ", " ") + " UTC"));
  const carDays = times?.length === 2 ? (times[1]! - times[0]!) / day : null;
  check(
    "nativeTravel",
    "holiday calendar days versus rental intervals",
    [8, 4],
    [arrived && home ? elapsed(arrived, home) + 1 : null, carDays],
  );
  check(
    "nativeTravel",
    "location sequence within rental",
    ["Saint-Malo", "Rennes"],
    visits
      .filter(
        (v) =>
          v.id.startsWith("sb-visit-") &&
          times?.length === 2 &&
          Date.parse(v.arrivalTime) >= times[0]! &&
          Date.parse(v.departureTime) <= times[1]!,
      )
      .sort((a, b) => a.arrivalTime.localeCompare(b.arrivalTime))
      .map((v) => v.locality),
  );
  const final = chat("sb-party-final")?.messages ?? [];
  check(
    "nativeCalendar",
    "organiser corrected guest and surprise times",
    ["18:15", "18:30"],
    final
      .find((m) => m.from === "p_nora" && m.text.includes("venue changed"))
      ?.text.match(/\d\d:\d\d/g)
      ?.slice(0, 2),
  );
  check(
    "nativeCalendar",
    "setup commitment predates party, speaker confirmation follows correction",
    true,
    final.some(
      (m, i) =>
        m.from === "p_nora" &&
        m.text.includes("10:00") &&
        m.text.includes("2026-10-10") &&
        m.at < "2026-10-10" &&
        final
          .slice(i + 1)
          .some((reply) => reply.from === "self" && reply.text.includes("promised")),
    ),
  );
}

function nativeTraining(db: Db, check: Check, metrics: Metrics) {
  const nights = native<{ nightOf: string; stages: Array<[string, number, number]> }>(
    db,
    "apple-health/health.json/sleep",
  );
  const workouts = native<{
    type: string;
    dateOf: string;
    startHour: number;
    durationMin: number;
    distanceM: number;
  }>(db, "apple-health/health.json/workouts");
  const sessions = native<{
    externalId: string;
    startTime: string;
    movingTimeSeconds: number;
    distanceMeters: number;
  }>(db, "strava-activities/activities.json").filter((row) =>
    row.externalId.startsWith("sb-late-run-"),
  );
  const change = native<Mail>(db, "gmail/messages.json")
    .find((row) => row.externalId === "sb-running-change-email")
    ?.body.match(/\d{4}-\d{2}-\d{2}/)?.[0];
  check("nativeTraining", "effective date rather than email delivery", "2026-09-13", change);
  const asleep = new Set(["asleepCore", "asleepREM", "asleepDeep"]);
  const hours = (start: number) => {
    const series = nights.filter((n) => {
      const delta = elapsed(change ?? "", n.nightOf);
      return delta >= start && delta < start + 14;
    });
    check(
      "nativeTraining",
      "unique labelled nights from offset " + start,
      14,
      new Set(series.map((n) => n.nightOf)).size,
    );
    return (
      series.reduce(
        (sum, n) =>
          sum + n.stages.filter(([stage]) => asleep.has(stage)).reduce((a, [, , m]) => a + m, 0),
        0,
      ) /
      (60 * series.length)
    );
  };
  metrics.beforeSleepHours = hours(-14);
  metrics.afterSleepHours = hours(0);
  check(
    "nativeTraining",
    "mean hours excluding awake segments",
    [7.5, 6],
    [metrics.beforeSleepHours, metrics.afterSleepHours],
  );
  const localHour = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    hourCycle: "h23",
    timeZone: "Europe/London",
  });
  check(
    "nativeTraining",
    "service wall time during British Summer Time",
    ["21"],
    [...new Set(sessions.map((r) => localHour.format(new Date(r.startTime))))],
  );
  const matched = sessions.filter((r) => {
    const t = new Date(r.startTime);
    return (
      workouts.filter(
        (w) =>
          w.type === "running" &&
          w.dateOf === r.startTime.slice(0, 10) &&
          w.startHour === t.getUTCHours() &&
          w.distanceM === r.distanceMeters &&
          w.durationMin * 60 === r.movingTimeSeconds,
      ).length === 1
    );
  });
  metrics.matchedRuns = matched.length;
  check(
    "nativeTraining",
    "same session across two streams counts once",
    [7, 7, 77000],
    [sessions.length, matched.length, matched.reduce((sum, r) => sum + r.distanceMeters, 0)],
  );
}

function nativeMoney(db: Db, check: Check, metrics: Metrics) {
  type Transaction = {
    id: string;
    accountId: number;
    amount: number;
    currency: string;
    date: string;
    merchant: string;
    isPending: boolean;
  };
  const posted = native<{ transactions: Transaction[] }>(db, "lunchflow-accounts/transactions.json")
    .flatMap((a) => a.transactions)
    .filter((r) => r.currency === "GBP" && !r.isPending);
  const current = posted.filter((t) => t.accountId === 901);
  const holiday = current.filter((t) => t.id.startsWith("sb-txn-trip-"));
  const sum = (rows: Transaction[]) =>
    rows.reduce((s, t) => s + Math.round(t.amount * 100), 0) / 100;
  const prior = holiday.filter((t) => t.amount < 0);
  const refund = holiday.filter((t) => t.id.endsWith("-refund"));
  const settlement = holiday.filter((t) => t.id.endsWith("-split"));
  metrics.holidayNetGBP = -sum(holiday);
  check("nativeMoney", "trip outflows before credits", -1220, sum(prior));
  check("nativeMoney", "cancelled stay restored once", [1, 90], [refund.length, sum(refund)]);
  check(
    "nativeMoney",
    "shared expenses before household settlement",
    -1130,
    sum([...prior, ...refund]),
  );
  check(
    "nativeMoney",
    "partner transfer halves net cost",
    [565, 565],
    [sum(settlement), metrics.holidayNetGBP],
  );
  check(
    "nativeMoney",
    "as of return date before partner transfer",
    -1130,
    sum(holiday.filter((t) => t.date <= "2025-05-08")),
  );
  const savings = posted.filter((t) => t.id.startsWith("sb-saving-"));
  const debits = savings.filter((t) => t.amount < 0);
  const byId = new Map(savings.map((t) => [t.id, t]));
  check(
    "nativeMoney",
    "internal transfers are net neutral",
    [72, 0],
    [savings.length, sum(savings)],
  );
  check(
    "nativeMoney",
    "separate receiving accounts, dates and amounts",
    36,
    debits.filter((t) => {
      const credit = byId.get(t.id.replace("sb-saving-debit-", ""));
      return (
        credit &&
        credit.amount === -t.amount &&
        credit.date === t.date &&
        credit.accountId !== t.accountId
      );
    }).length,
  );
  const approved = native<Mail>(db, "gmail/messages.json").find(
    (m) => m.externalId === "sb-refund-promise",
  );
  const merchant = current.filter(
    (t) => approved?.body.includes(t.merchant) && t.merchant === "ROCKLIGHT LEARNING",
  );
  check(
    "nativeMoney",
    "approval after purchase",
    true,
    !!(approved && merchant.some((t) => t.amount === -84 && t.date < approved.sentAt)),
  );
  check(
    "nativeMoney",
    "unrelated posted refund does not settle climbing course",
    [0, 18],
    [
      merchant.filter((t) => t.amount > 0).length,
      sum(current.filter((t) => t.id === "sb-txn-refund-control")),
    ],
  );
  const eur = native<{
    transactions: Array<{
      status: string;
      credit_debit_indicator: string;
      transaction_amount: { amount: string; currency: string };
    }>;
  }>(db, "enable-banking-accounts/transactions.json")
    .flatMap((a) => a.transactions)
    .filter((t) => t.status === "BOOK" && t.transaction_amount.currency === "EUR");
  const usd = native<{
    added: Array<{ amount: number; iso_currency_code: string; pending: boolean }>;
  }>(db, "plaid/responses.json/transactionsSyncPages")
    .flatMap((p) => p.added)
    .filter((t) => !t.pending && t.iso_currency_code === "USD");
  // Independent controls for the frozen universe. Do not add unlike currencies.
  check(
    "nativeMoney",
    "booked euro cents",
    [700, -408274],
    [
      eur.length,
      eur.reduce(
        (s, t) =>
          s +
          (t.credit_debit_indicator === "DBIT" ? -1 : 1) *
            Math.round(Number(t.transaction_amount.amount) * 100),
        0,
      ),
    ],
  );
  check(
    "nativeMoney",
    "US outflows have the opposite native sign",
    [350, -258984],
    [usd.length, usd.reduce((s, t) => s - Math.round(t.amount * 100), 0)],
  );
}
