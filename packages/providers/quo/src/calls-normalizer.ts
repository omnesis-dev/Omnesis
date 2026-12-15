// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { computeContentHash } from "@omnesis/core";
import { renderTextParts } from "@omnesis/types";
import {
  canonicalPhone,
  classify,
  formatNumber,
  partHeading,
  partTitle,
  quoLid,
} from "./normalizer.js";
import type { DocumentInput, PersonMention, ProviderId, SourceId } from "@omnesis/types";
import type { Party, QuoLine } from "./normalizer.js";
import type { QuoCall, QuoCallTranscript } from "./schemas.js";

/**
 * The most of a call's summary, transcript and voicemail one document
 * carries. A longer call continues in further documents, cut between the
 * lines of its transcript.
 */
export const MAX_CALL_BODY_CHARS = 150_000;

/** Call statuses after which the call itself no longer changes. */
const LIVE_STATUSES = new Set(["queued", "initiated", "ringing", "in-progress"]);
/** Statuses of an incoming call nobody picked up. */
const UNANSWERED_STATUSES = new Set(["missed", "no-answer", "busy", "canceled", "abandoned"]);

/**
 * What is known of a call's transcripts: the list Quo returned, `none` when
 * Quo has nothing to list for the call, `unavailable` when the workspace's
 * key may not read transcripts, and `skipped` for a call nobody spoke on.
 */
export type QuoTranscripts = QuoCallTranscript[] | "none" | "unavailable" | "skipped";

export interface NormalizeCallContext {
  providerId: ProviderId;
  sourceId: SourceId;
  /** The organization id (`OR…`), which is the account id. */
  organizationId: string;
  /** The organization's numbers by Quo phone-number id. */
  lines: ReadonlyMap<string, QuoLine>;
  /** ISO 3166-1 region used when a number is not already international. */
  phoneRegion?: string;
  /** Names from the workspace's Quo contacts, by E.164 number. */
  names?: ReadonlyMap<string, string>;
  /** The workspace's members by user id (`US…`). */
  users?: ReadonlyMap<string, string>;
  /**
   * When a re-read found the call changed (a summary or transcript arrived),
   * the instant of that read: Quo stamps no time on a summary, so the
   * document's update time is when this source saw it.
   */
  observedAt?: string;
}

/**
 * One Quo call as one document: who called whom on which of the workspace's
 * numbers, whether it was answered and by whom, how long it lasted, and
 * everything Quo wrote about it afterwards — the summary and next steps, the
 * transcript with its speakers, and the voicemail's transcript.
 *
 * The workspace's side of the call is the self LID (`quo:<organization>`)
 * together with the Quo number the call was on, as in quo-messages; every
 * other dialable number on the call is a participant. Withheld callers and
 * short codes name nobody.
 */
export function normalizeCall(
  call: QuoCall,
  transcripts: QuoTranscripts,
  ctx: NormalizeCallContext,
): DocumentInput[] {
  const outgoing = call.direction === "outgoing";
  const ownNumbers = new Set(
    [...ctx.lines.values()].map((l) => canonicalPhone(l.number, ctx.phoneRegion) ?? l.number),
  );
  const line = ctx.lines.get(call.phoneNumberId ?? "");
  const lineNumber = line
    ? (canonicalPhone(line.number, ctx.phoneRegion) ?? line.number)
    : undefined;
  if (lineNumber) ownNumbers.add(lineNumber);

  // A participant with an actor is a member of the workspace on one of its
  // numbers; one without is outside it, unless the number is the workspace's.
  const parties = call.participants.map((p) => ({
    party: classify(p.phoneNumber, ctx.phoneRegion),
    internal: Boolean(p.actorId),
  }));
  const isOwn = (p: Party) => p.kind === "phone" && ownNumbers.has(p.value);
  const counterparts = dedupe(
    parties.filter((p) => !p.internal && !isOwn(p.party)).map((p) => p.party),
  );

  const people: PersonMention[] = [
    {
      role: "participant",
      identifiers: [
        { kind: "lid", value: quoLid(ctx.organizationId) },
        ...(lineNumber ? [{ kind: "phone" as const, value: lineNumber }] : []),
      ],
    },
  ];
  for (const party of counterparts) {
    if (party.kind !== "phone") continue;
    const name = ctx.names?.get(party.value);
    people.push({
      role: "participant",
      ...(name ? { name } : {}),
      identifiers: [{ kind: "phone", value: party.value }],
    });
  }

  const label = (p: Party) =>
    p.kind === "phone"
      ? formatNumber(p.value, ctx.names?.get(p.value))
      : p.kind === "withheld"
        ? "a withheld number"
        : p.value;
  const other = counterparts.length ? listLabel(counterparts.map(label)) : "an unknown number";
  const lineLabel = lineNumber ? `${lineNumber}${line?.name ? ` (${line.name})` : ""}` : undefined;
  const answeredBy = call.answeredBy ? ctx.users?.get(call.answeredBy) : undefined;
  const initiatedBy = call.initiatedBy ? ctx.users?.get(call.initiatedBy) : undefined;

  const summary = call.summary?.status === "completed" ? call.summary : undefined;
  const summaryPoints = (summary?.summary ?? []).map((s) => s.trim()).filter(Boolean);
  const nextSteps = (summary?.nextSteps ?? []).map((s) => s.trim()).filter(Boolean);
  const voicemail = call.voicemail;
  const voicemailText =
    voicemail?.status === "completed" ? voicemail.transcript?.trim() : undefined;
  const dialogue = transcriptLines(transcripts, ctx, ownNumbers, label);

  const answered = Boolean(call.answeredAt);
  const kind = outgoing
    ? "Call"
    : voicemail
      ? "Voicemail"
      : !answered && UNANSWERED_STATUSES.has(call.status)
        ? "Missed call"
        : "Call";
  const agentTitle = summary?.title?.trim();
  const title = `${kind} ${outgoing ? "to" : "from"} ${other}${agentTitle ? `: ${agentTitle}` : ""}`;

  const sections: string[] = [];
  if (summaryPoints.length)
    sections.push(["## Summary", ...summaryPoints.map((p) => `- ${p}`)].join("\n"));
  if (nextSteps.length)
    sections.push(["## Next steps", ...nextSteps.map((p) => `- ${p}`)].join("\n"));
  if (dialogue) sections.push(`## Transcript\n${dialogue}`);
  if (voicemailText) sections.push(`## Voicemail\n${voicemailText}`);
  if (!sections.length)
    sections.push(`_(no ${voicemail ? "voicemail transcript" : "transcript"})_`);

  const duration = call.duration ?? 0;
  const facts = [
    outgoing
      ? `Outgoing call from the Quo number ${lineLabel ?? "of this workspace"}${initiatedBy ? `, placed by ${initiatedBy}` : ""}`
      : `Incoming call to the Quo number ${lineLabel ?? "of this workspace"}${
          answered
            ? `, answered by ${answeredBy ?? (call.aiHandled ? "an AI agent" : "the workspace")}`
            : ", not answered"
        }`,
    `${outgoing ? "To" : "From"}: ${other}`,
    `Status: ${call.status} · Duration: ${formatDuration(duration)}`,
  ];
  const rendered = renderTextParts({
    externalId: call.id,
    maxChars: MAX_CALL_BODY_CHARS,
    body: sections.join("\n\n"),
    header: partHeading,
    // Every part says which call it is from.
    footer: () => ["", "", "---", ...facts].join("\n"),
  });

  const createdAt = new Date(call.createdAt).toISOString();
  const updatedAt = latest([
    createdAt,
    call.updatedAt,
    call.completedAt,
    ...(Array.isArray(transcripts) ? transcripts.map((t) => t.createdAt) : []),
    ctx.observedAt,
  ]);
  const lineId = call.phoneNumberId ?? undefined;

  return rendered.map(({ externalId, content, continuation, part, parts }) => ({
    providerId: ctx.providerId,
    sourceId: ctx.sourceId,
    externalId,
    title: partTitle(title, part, parts),
    content,
    contentHash: computeContentHash(content),
    ...(continuation ? { continuation } : {}),
    metadata: {
      documentType: "conversation",
      people,
      extra: {
        direction: call.direction,
        fromSelf: outgoing,
        callStatus: call.status,
        durationSeconds: duration,
        answered,
        ...(answeredBy ? { answeredBy } : {}),
        aiHandled: Boolean(call.aiHandled),
        hasSummary: summaryPoints.length > 0,
        hasTranscript: Boolean(dialogue),
        hasVoicemail: Boolean(voicemail),
        ...(nextSteps.length ? { nextSteps } : {}),
        isGroup: counterparts.length > 1,
        counterparts: counterparts.map((p) => p.value),
        ...(lineId ? { quoNumberId: lineId } : {}),
        ...(lineNumber ? { quoNumber: lineNumber } : {}),
        ...(line?.name ? { quoNumberName: line.name } : {}),
      },
    },
    sourceCreatedAt: createdAt,
    sourceUpdatedAt: updatedAt,
  }));
}

/**
 * Whether anything about the call is still being written: the call itself
 * (still ringing or in progress), its summary, its voicemail, or its
 * transcript. A call that was answered and lasted, but whose transcript list
 * is still empty, counts: Quo lists a transcript only once transcription
 * starts. The source stops asking once the look-back window passes.
 */
export function callIsPending(call: QuoCall, transcripts: QuoTranscripts): boolean {
  if (LIVE_STATUSES.has(call.status)) return true;
  if (call.summary?.status === "in-progress") return true;
  if (call.voicemail?.status === "in-progress") return true;
  if (Array.isArray(transcripts)) {
    if (transcripts.some((t) => t.status === "in-progress")) return true;
    if (transcripts.length === 0 && expectsTranscript(call)) return true;
  }
  return false;
}

/** A call someone spoke on: answered and of some length. Others have nothing to transcribe. */
export function expectsTranscript(call: QuoCall): boolean {
  return Boolean(call.answeredAt) && (call.duration ?? 0) > 0;
}

function transcriptLines(
  transcripts: QuoTranscripts,
  ctx: NormalizeCallContext,
  ownNumbers: ReadonlySet<string>,
  label: (p: Party) => string,
): string | undefined {
  if (!Array.isArray(transcripts)) return undefined;
  const segments = transcripts
    .filter((t) => t.status === "completed" && t.dialogue.length > 0)
    .map((t) =>
      t.dialogue
        .filter((d) => d.content.trim())
        .map((d) => {
          const speaker = speakerLabel(d.identifier, d.actorId, ctx, ownNumbers, label);
          const at = typeof d.start === "number" ? ` [${formatDuration(Math.floor(d.start))}]` : "";
          return `**${speaker}**${at}: ${d.content.trim()}`;
        })
        .join("\n"),
    )
    .filter(Boolean);
  if (!segments.length) return undefined;
  return segments.join("\n\n_(recording resumed)_\n\n");
}

function speakerLabel(
  identifier: string | null | undefined,
  actorId: string | null | undefined,
  ctx: NormalizeCallContext,
  ownNumbers: ReadonlySet<string>,
  label: (p: Party) => string,
): string {
  const member = actorId ? ctx.users?.get(actorId) : undefined;
  if (member) return member;
  if (!identifier) return actorId ? "Workspace member" : "Unknown speaker";
  const party = classify(identifier, ctx.phoneRegion);
  if (party.kind === "phone" && ownNumbers.has(party.value)) {
    const line = [...ctx.lines.values()].find(
      (l) => (canonicalPhone(l.number, ctx.phoneRegion) ?? l.number) === party.value,
    );
    return line?.name ? `${line.name} (${party.value})` : party.value;
  }
  return label(party);
}

/** `m:ss`, or `h:mm:ss` past an hour. */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

function latest(values: Array<string | null | undefined>): string {
  let best = Number.NEGATIVE_INFINITY;
  for (const v of values) {
    const ms = v ? Date.parse(v) : Number.NaN;
    if (Number.isFinite(ms) && ms > best) best = ms;
  }
  return new Date(best).toISOString();
}

function dedupe(parties: Party[]): Party[] {
  const seen = new Set<string>();
  return parties.filter((p) => {
    const key = `${p.kind}:${p.value}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function listLabel(values: string[]): string {
  if (values.length <= 3) return values.join(", ");
  return `${values.slice(0, 3).join(", ")} and ${values.length - 3} more`;
}
