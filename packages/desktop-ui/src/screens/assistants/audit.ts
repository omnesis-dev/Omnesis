// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { pathPart } from "../../library/api.js";
import { agent, citation } from "../../library/approvals.js";
import type { Library } from "../../library/library.js";

const texts = z
  .array(z.string())
  .nullish()
  .transform((list) => list ?? []);
const citations = z
  .array(citation)
  .nullish()
  .transform((list) => list ?? []);

/** Who asked, by its full name, and the shorter one a sentence uses. */
const caller = agent.extend({ narrativeName: z.string().nullish() });
export type Caller = z.infer<typeof caller>;

const failure = z.looseObject({
  code: z.string().nullish(),
  message: z.string().nullish(),
  stage: z.string().nullish(),
  detail: z.string().nullish(),
});

const review = z.looseObject({
  fallbackCause: z.string().nullish(),
  rationale: z.string().nullish(),
  findings: z
    .array(
      z.looseObject({
        category: z.string().nullish(),
        subject: z.string().nullish(),
        detailLevel: z.string().nullish(),
      }),
    )
    .nullish()
    .transform((list) => list ?? []),
  policyFamilyId: z.string().nullish(),
  policyFamilyName: z.string().nullish(),
  provider: z.string().nullish(),
  model: z.string().nullish(),
});
export type Review = z.infer<typeof review>;

const message = z.looseObject({
  role: z.string().nullish(),
  type: z.string().nullish(),
  parts: z
    .array(z.unknown())
    .nullish()
    .transform((list) => list ?? []),
});
const messages = z.array(message);
export type TraceMessage = z.infer<typeof message>;

const trace = z.looseObject({
  attempt: z.number(),
  provider: z.string().nullish(),
  model: z.string().nullish(),
  messages,
  terminalStopReason: z.string().nullish(),
  truncated: z.boolean().nullish(),
  omittedParts: z.number().nullish(),
});
export type Trace = z.infer<typeof trace>;

const exchange = z.looseObject({
  taskId: z.string(),
  conversationId: z.string(),
  externalAgent: caller,
  workflow: z.looseObject({ name: z.string().nullish(), purpose: z.string().nullish() }).nullish(),
  question: z.string(),
  status: z.string(),
  outcome: z.string(),
  createdAt: z.number(),
  resolvedAt: z.number().nullish(),
  sharedAt: z.number().nullish(),
  sharedAnswer: z.string().nullish(),
  draftAnswer: z.string().nullish(),
  pendingCandidate: z.string().nullish(),
  sharedCitations: citations,
  draftCitations: citations,
  pendingCitations: citations,
  reductions: texts,
  approval: z.looseObject({ id: z.string(), status: z.string() }).nullish(),
  userDecision: z.string().nullish(),
  denialReason: z.string().nullish(),
  review: review.nullish(),
  failure: failure.nullish(),
  agentTraces: z
    .array(trace)
    .nullish()
    .transform((list) => list ?? []),
  agentTraceOmittedAttempts: z.number().nullish(),
  watchFiring: z.looseObject({ watchId: z.string().nullish() }).nullish(),
});
export type Exchange = z.infer<typeof exchange>;

const comparisonLine = z.looseObject({
  op: z.string(),
  text: z.string(),
  spans: z.array(z.looseObject({ op: z.string(), text: z.string() })).nullish(),
});
const comparison = z.looseObject({
  kind: z.string(),
  lines: z.array(comparisonLine).nullish(),
  reason: z.string().nullish(),
});
export type Comparison = z.infer<typeof comparison>;

const auditEvent = z.looseObject({
  id: z.string(),
  taskId: z.string(),
  kind: z.string(),
  createdAt: z.number(),
  display: z.looseObject({
    title: z.string().nullish(),
    text: z.string().nullish(),
    detail: z.string().nullish(),
    status: z.looseObject({ code: z.string().nullish(), label: z.string().nullish() }).nullish(),
    provider: z.string().nullish(),
    model: z.string().nullish(),
    reductions: texts,
    failureMessage: z.string().nullish(),
    failure: failure.nullish(),
  }),
  answerComparison: comparison.nullish(),
});
export type AuditEvent = z.infer<typeof auditEvent>;

const directSession = z.looseObject({
  id: z.string(),
  principalName: z.string().nullish(),
  clientName: z.string().nullish(),
  explicitKey: z.string().nullish(),
  createdAt: z.number(),
  lastEventAt: z.number().nullish(),
  eventCount: z.number(),
});
export type DirectSession = z.infer<typeof directSession>;

const directCall = z.looseObject({
  id: z.string(),
  sequence: z.number(),
  tool: z.string(),
  outcome: z.string(),
  display: z.looseObject({ title: z.string().nullish(), text: z.string().nullish() }).nullish(),
  createdAt: z.number(),
});
export type DirectCall = z.infer<typeof directCall>;

const watchReview = z.looseObject({
  id: z.string(),
  integration: agent,
  interpretedCondition: z.looseObject({ summary: z.string() }),
  revisionId: z.string(),
  revision: z.number(),
  status: z.string(),
  resolvedBy: z.string().nullish(),
  reviewed: z.boolean().nullish(),
  privacyReview: review.nullish(),
  createdAt: z.number(),
  expiresAt: z.number(),
});
export type WatchReview = z.infer<typeof watchReview>;
export { review as reviewSchema };

const watchActivity = z.looseObject({
  id: z.string(),
  at: z.number(),
  kind: z.string(),
  connection: z.looseObject({ externalAgent: caller }),
  method: z.string().nullish(),
  outcome: z.string().nullish(),
  subject: z
    .looseObject({
      watchId: z.string().nullish(),
      compiling: z.boolean().nullish(),
      instructionsChange: z.boolean().nullish(),
      paused: z.boolean().nullish(),
      allWatches: z.boolean().nullish(),
    })
    .nullish(),
  watch: z
    .looseObject({ watchId: z.string(), condition: z.string(), label: z.string().nullish() })
    .nullish(),
  watchId: z.string().nullish(),
  webhookHost: z.string().nullish(),
  deliveryKind: z.string().nullish(),
  channel: z.string().nullish(),
  status: z.string().nullish(),
  attempts: z.number().nullish(),
  lastError: z.string().nullish(),
  reason: z.string().nullish(),
  decision: z.string().nullish(),
});
export type WatchActivity = z.infer<typeof watchActivity>;

const live = z.looseObject({
  state: z.string(),
  provider: z.string().nullish(),
  model: z.string().nullish(),
  messages,
  omittedParts: z.number().default(0),
});
export type LiveTranscript = z.infer<typeof live>;
export const liveSchema = live;
export const liveChange = z.looseObject({
  from: z.number(),
  messages,
  omittedParts: z.number().default(0),
});

export interface Page<T> {
  readonly items: readonly T[];
  readonly next: string | undefined;
}

const cursorPart = (cursor: string | undefined): string =>
  cursor === undefined ? "" : `&cursor=${encodeURIComponent(cursor)}`;
const nextCursor = z.string().nullish();

export const PAGE_SIZE = 50;
/** The library lists no more direct sessions than this. */
export const MOST_SESSIONS = 100;
export const MOST_CALLS = 100;

export async function readExchanges({ api }: Library, cursor?: string): Promise<Page<Exchange>> {
  const page = await api.json(
    "GET",
    `/admin/privacy/exchanges?limit=${PAGE_SIZE}${cursorPart(cursor)}`,
    z.looseObject({ exchanges: z.array(exchange), nextCursor }),
  );
  return { items: page.exchanges, next: page.nextCursor ?? undefined };
}

export async function readDirectSessions({ api }: Library): Promise<Page<DirectSession>> {
  const { sessions } = await api.json(
    "GET",
    `/admin/privacy/direct/sessions?limit=${MOST_SESSIONS}`,
    z.looseObject({ sessions: z.array(directSession) }),
  );
  return { items: sessions, next: undefined };
}

export async function readWatchReviews(
  { api }: Library,
  cursor?: string,
): Promise<Page<WatchReview>> {
  const page = await api.json(
    "GET",
    `/admin/privacy/subscription-approvals?limit=${PAGE_SIZE}${cursorPart(cursor)}`,
    z.looseObject({ approvals: z.array(watchReview), nextCursor }),
  );
  return { items: page.approvals, next: page.nextCursor ?? undefined };
}

export async function readWatchActivity(
  { api }: Library,
  cursor?: string,
): Promise<Page<WatchActivity>> {
  const page = await api.json(
    "GET",
    `/admin/watch/agents/activity?limit=${PAGE_SIZE}${cursorPart(cursor)}`,
    z.looseObject({
      items: z.array(watchActivity),
      pageInfo: z.looseObject({ nextCursor }).nullish(),
    }),
  );
  return { items: page.items, next: page.pageInfo?.nextCursor ?? undefined };
}

const conversationPath = (id: string): string => `/admin/privacy/conversations/${pathPart(id)}`;

export interface AuditRecord {
  readonly exchange: Exchange;
  /** What was recorded about it, oldest first. */
  readonly events: readonly AuditEvent[];
}

/** One conversation can be longer than a page; no more of it than this is searched. */
const MOST_PAGES = 20;

/** Each page is oldest first, and its cursor goes further into the past. */
async function readRecordExchange({ api }: Library, from: Exchange): Promise<Exchange | undefined> {
  let cursor: string | undefined;
  for (let page = 0; page < MOST_PAGES; page++) {
    const found = await api.json(
      "GET",
      `${conversationPath(from.conversationId)}/exchanges?limit=${PAGE_SIZE}` +
        `&includeAgentTracesTaskId=${encodeURIComponent(from.taskId)}${cursorPart(cursor)}`,
      z.looseObject({ exchanges: z.array(exchange), previousCursor: nextCursor }),
    );
    const match = found.exchanges.find(({ taskId }) => taskId === from.taskId);
    if (match || !found.previousCursor || found.previousCursor === cursor) return match;
    cursor = found.previousCursor;
  }
  return undefined;
}

async function readRecordEvents({ api }: Library, from: Exchange): Promise<AuditEvent[]> {
  const events: AuditEvent[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MOST_PAGES; page++) {
    const found = await api.json(
      "GET",
      `${conversationPath(from.conversationId)}/events?limit=100${cursorPart(cursor)}`,
      z.looseObject({ events: z.array(auditEvent), previousCursor: nextCursor }),
    );
    const own = found.events.filter(({ taskId }) => taskId === from.taskId);
    if (own.length === 0 && events.length > 0) break;
    events.unshift(...own);
    const complete = own.some(({ kind }) => kind === "external_request");
    if (complete || !found.previousCursor || found.previousCursor === cursor) break;
    cursor = found.previousCursor;
  }
  return events;
}

/** One question and everything that happened to it, or nothing once it was deleted. */
export async function readRecord(
  library: Library,
  from: Exchange,
): Promise<AuditRecord | undefined> {
  const [found, events] = await Promise.all([
    readRecordExchange(library, from),
    readRecordEvents(library, from),
  ]);
  return found && { exchange: found, events };
}

export const deleteConversation = ({ api }: Library, id: string): Promise<void> =>
  api.send("DELETE", conversationPath(id));

export const livePath = (taskId: string): string =>
  `/admin/privacy/answers/${pathPart(taskId)}/live`;

const sessionPath = (id: string): string => `/admin/privacy/direct/sessions/${pathPart(id)}`;

export const readDirectCalls = ({ api }: Library, id: string): Promise<DirectCall[]> =>
  api
    .json(
      "GET",
      `${sessionPath(id)}/events?limit=${MOST_CALLS}`,
      z.looseObject({ events: z.array(directCall) }),
    )
    .then(({ events }) => events.sort((left, right) => left.sequence - right.sequence));

/** What a call was given and what it returned. */
export const readDirectPayload = ({ api }: Library, id: string): Promise<unknown> =>
  api
    .json(
      "GET",
      `/admin/privacy/direct/events/${pathPart(id)}`,
      z.looseObject({ event: z.looseObject({ payload: z.unknown() }) }),
    )
    .then(({ event }) => event.payload);

export const deleteDirectSession = ({ api }: Library, id: string): Promise<void> =>
  api.send("DELETE", sessionPath(id));

/** Whether recent automatic checks failed, so that more answers than usual wait for the owner. */
export const readReviewerTrouble = ({ api }: Library): Promise<boolean> =>
  api
    .json("GET", "/admin/privacy/reviewer-health", z.looseObject({ status: z.string().nullish() }))
    .then(({ status }) => status === "attention");
