// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  sha256Hex,
  personMention,
  getPerson,
  resolvePerson,
  loadActiveUniverse,
  loadSourceFixtureJson,
} from "@omnesis/providers-synth-common";
import { ItemizedText } from "@omnesis/types";
import type {
  DocumentInput,
  DocumentItemAuthor,
  DocumentItemFacts,
  PersonIdentifier,
  PersonMention,
  ProviderId,
  SourceId,
} from "@omnesis/types";

interface CallEntry {
  /** The call's row id in the phone's call log, the way `CallLog.Calls._ID` numbers it. */
  id: string;
  time: string;
  direction: "incoming" | "outgoing";
  callType:
    | "incoming"
    | "outgoing"
    | "missed"
    | "voicemail"
    | "rejected"
    | "blocked"
    | "answered_externally";
  medium: "voice" | "video";
  durationSeconds: number;
  connected: boolean;
  /** Cast personRef for the peer (resolved via `getPerson`/`resolvePerson`), or null if unidentifiable. */
  counterparty: string | null;
}

export interface DailyCallLogEntry {
  externalId: string;
  date: string;
  calls: CallEntry[];
}

let callLogCache: DailyCallLogEntry[] | null = null;
export function loadCallLog(): DailyCallLogEntry[] {
  if (callLogCache) return callLogCache;
  callLogCache = loadSourceFixtureJson<DailyCallLogEntry[]>(
    loadActiveUniverse(),
    "android-call-log",
    "calls.json",
  );
  return callLogCache;
}

function formatCallDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

/**
 * The author a call's item names: the identifiers the persona's participant
 * entry carries, and the name the body shows for them.
 */
function personaAuthor(ref: string): DocumentItemAuthor {
  const person = resolvePerson(ref);
  const identifiers: PersonIdentifier[] = [
    ...person.emails.map((value) => ({ kind: "email" as const, value })),
    ...person.phones.map((value) => ({ kind: "phone" as const, value })),
    ...person.lids.map((value) => ({ kind: "lid" as const, value })),
  ];
  return {
    name: person.name,
    ...(identifiers.length > 0 ? { identifiers } : {}),
    ...(person.isSelf ? { isSelf: true } : {}),
  };
}

export function mapCallLog(
  e: DailyCallLogEntry,
  ctx: { sourceId: SourceId; providerId: ProviderId },
): DocumentInput {
  let totalDuration = 0;
  const people: PersonMention[] = [personMention("self", "participant")];
  const seenPeers = new Set<string>();
  const calls: Record<string, unknown>[] = [];

  // The total is written above the calls, so every call is worked out before
  // any of the body is.
  const entries = e.calls.map((call) => {
    const time = call.time.slice(11, 16);
    const outgoing = call.direction === "outgoing";
    const medium = call.medium === "video" ? "Video" : "Phone";
    const label = call.counterparty ? getPerson(call.counterparty).name : "Unknown";
    const arrow = outgoing ? "→" : "←";
    const direction = outgoing ? "Outgoing" : "Incoming";
    let qualifier: string;
    if (call.connected) {
      qualifier = `, ${formatCallDuration(call.durationSeconds)}`;
      totalDuration += call.durationSeconds;
    } else {
      qualifier = `, ${call.callType}`;
    }

    if (call.counterparty && !seenPeers.has(call.counterparty)) {
      seenPeers.add(call.counterparty);
      people.push(personMention(call.counterparty, "participant"));
    }

    calls.push({
      time: call.time,
      direction: call.direction,
      callType: call.callType,
      medium: call.medium,
      durationSeconds: call.durationSeconds,
      connected: call.connected,
      peer: call.counterparty ? (resolvePerson(call.counterparty).phones[0] ?? null) : null,
    });

    const author = outgoing
      ? personaAuthor("self")
      : call.counterparty
        ? personaAuthor(call.counterparty)
        : undefined;
    const facts: DocumentItemFacts = {
      id: call.id,
      at: call.time,
      ...(author ? { author } : {}),
      ...(outgoing ? { flags: ["fromSelf"] as const } : {}),
      // A call has no words: it changes when its direction, length or
      // outcome does.
      fingerprintOf: [call.direction, call.durationSeconds, call.callType].join("|"),
    };
    return { facts, line: `- ${time} ${direction} ${medium} ${arrow} ${label}${qualifier}` };
  });

  const out = new ItemizedText();
  out.append(
    `# Calls — ${e.date}\n\n**Total:** ${e.calls.length} call${e.calls.length === 1 ? "" : "s"}, ${formatCallDuration(totalDuration)}\n`,
  );
  for (const { facts, line } of entries) {
    out.append("\n");
    out.item(facts, (writer) => writer.append(line));
  }
  const { content, items } = out.finish();

  return {
    sourceId: ctx.sourceId,
    providerId: ctx.providerId,
    externalId: e.externalId,
    title: `Calls — ${e.date}`,
    content,
    contentHash: sha256Hex(`${e.externalId}:${content}`),
    items,
    metadata: {
      documentType: "call-log",
      rollingAggregate: true,
      people,
      extra: {
        date: e.date,
        callCount: e.calls.length,
        totalDurationSeconds: totalDuration,
        calls,
      },
    },
    sourceCreatedAt: `${e.date}T00:00:00.000Z`,
    sourceUpdatedAt: `${e.date}T23:59:59.999Z`,
  };
}
