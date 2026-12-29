// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The wire vocabulary, written down once, as bytes.
 *
 * A phone and an external producer speak the same contract as the collector,
 * and until now they learned it by having it re-implemented for them. Three
 * implementations of one vocabulary drift in the direction nobody notices: a
 * value the TypeScript side started sending that Swift silently decodes as
 * absent, an enum arm Kotlin maps to its own default. Each is invisible until
 * a real device meets a real gateway.
 *
 * So the vocabulary is a corpus of checked-in JSON, and every implementation
 * decodes the same bytes. When one of them cannot, the disagreement surfaces
 * in its own test suite rather than in a phone that quietly stopped reporting
 * something.
 *
 * These are deliberately *values*, not schemas. A schema states what is
 * allowed; a fixture states what is actually sent, including the arms that are
 * easy to leave unhandled — an envelope from a version this build does not
 * have, a coverage of `unknown`, a failure that names no quota.
 *
 * `wire-fixtures/` holds the generated files; `wire-fixtures.test.ts` fails
 * when they drift from what these definitions produce, so a contract change
 * that forgets the native clients cannot land quietly.
 */

import { AGENT_TOOL_CARDS } from "./agent-tool-cards.js";

/** One named example: what it is, and the exact value that goes on the wire. */
export interface WireFixture {
  /** File name under `wire-fixtures/`, without the extension. */
  readonly name: string;
  /** Why this arm exists — read by a person deciding whether to handle it. */
  readonly note: string;
  readonly value: unknown;
}

/**
 * Persisted source state, as the gateway stores it.
 *
 * The last two are the arms a decoder is most likely to get wrong: an envelope
 * from a build ahead of this one must be refused rather than read as empty,
 * and a raw pre-envelope value must be recognised as legacy rather than as
 * corruption.
 */
export const STATE_FIXTURES: readonly WireFixture[] = [
  {
    name: "state-envelope-current",
    note: "A source's state at the version this build writes.",
    value: { e: 1, v: 2, s: "things:local", state: { offset: 12 } },
  },
  {
    name: "state-envelope-with-minor",
    note: "A minor version rides alongside the major; a decoder that ignores `m` still reads the state.",
    value: { e: 1, v: 2, m: 3, s: "things:local", state: { offset: 12 } },
  },
  {
    name: "state-envelope-from-newer-build",
    note: "Written by a build ahead of this one. Must be refused, not read as an empty cursor.",
    value: { e: 1, v: 99, s: "things:local", state: { somethingNew: true } },
  },
  {
    name: "state-legacy-raw",
    note: "A cursor written before envelopes existed. Recognised as legacy, not as corruption.",
    value: { offset: 12 },
  },
];

/** How much a failure took with it, and what budget it spent. */
export const FAILURE_FIXTURES: readonly WireFixture[] = [
  {
    name: "failure-item",
    note: "One upstream item; the page steps over it and keeps going.",
    value: { kind: "unknown", scope: "item", message: "note 404 on detail fetch" },
  },
  {
    name: "failure-connection",
    note: "The credential died, so every source on it is affected whether or not it has noticed.",
    value: { kind: "auth", scope: "connection", message: "grant revoked" },
  },
  {
    name: "failure-rate-limit-app-quota",
    note: "Counted per registered application: backing off one account spends the same budget from another direction.",
    value: {
      kind: "rate-limit",
      scope: "source",
      retryAfterMs: 900000,
      quota: { kind: "app" },
      message: "daily application quota exhausted",
    },
  },
  {
    name: "failure-rate-limit-unattributed",
    note: "A limit naming no budget. Only the source that hit it backs off; a guess would stop sources that were working.",
    value: { kind: "rate-limit", scope: "source", retryAfterMs: 60000, message: "429" },
  },
];

/** What a source claims about how much of its history it holds. */
export const COVERAGE_FIXTURES: readonly WireFixture[] = [
  {
    name: "coverage-complete",
    note: "The source knows it holds everything.",
    value: { phase: "incremental", processed: 40, coverage: "complete" },
  },
  {
    name: "coverage-partial",
    note: "Still fetching older history; live sync is current.",
    value: {
      phase: "bootstrap",
      processed: 40,
      coverage: "partial",
      detail: "catching up on older history",
    },
  },
  {
    name: "coverage-unknown",
    note: "The source cannot establish whether it is missing history. Not a synonym for complete.",
    value: { phase: "incremental", processed: 40, coverage: "unknown" },
  },
  {
    name: "coverage-absent",
    note: "The question does not apply to this source. A client shows nothing, rather than a warning.",
    value: { phase: "incremental", processed: 40 },
  },
];

/** Complete events, rather than fragments that bypass transport validation. */
export const AUTH_CHALLENGE_FIXTURES: readonly WireFixture[] = [
  {
    kind: "redirect",
    title: "Connect account",
    url: "https://example.com/connect",
    via: "elsewhere",
  },
  { kind: "code", title: "Enter code", pattern: "^[0-9]{6}$", patternHint: "Six digits" },
  { kind: "qr", title: "Scan code", data: "fictional-pairing-payload" },
  {
    kind: "fields",
    title: "Enter credentials",
    fields: [{ name: "token", label: "Token", type: "secret", required: true }],
  },
  {
    kind: "widget",
    title: "Connect account",
    renderer: "fixture-widget",
    payload: { token: "fictional-widget-token" },
  },
  { kind: "wait", title: "Approve connection", instructions: "Approve in the other application." },
].map((challenge) => ({
  name: `auth-challenge-${challenge.kind}`,
  note: `The ${challenge.kind} challenge survives subprocess validation and gateway forwarding without losing its payload.`,
  value: {
    flowId: "fixture-flow",
    type: "challenge",
    id: `question-${challenge.kind}`,
    challenge,
    expectsAnswer: ["code", "fields", "widget"].includes(challenge.kind),
  },
}));

export const CONTRACT_MESSAGE_FIXTURES: readonly WireFixture[] = [
  {
    name: "auth-challenge-redirect-page",
    note: "A redirect that ends on a sign-in page names that page, which the client opens instead of the provider's address.",
    value: {
      flowId: "fixture-flow",
      type: "challenge",
      id: "question-page",
      challenge: {
        kind: "redirect",
        title: "Connect account",
        url: "https://accounts.example.com/authorize?state=fixture-flow&redirect_uri=https%3A%2F%2Fsignin.example.com%2Freturn",
        via: "page",
        page: "https://signin.example.com/return",
        otherWay: ["https://signin.example.com/return"],
        ways: [
          {
            via: "gateway",
            address: "https://omnesis.example.com/oauth/callback",
            skip: ["https://signin.example.com/return", "localhost"],
            passedOver: true,
          },
          {
            via: "page",
            address: "https://signin.example.com/return",
            skip: ["https://omnesis.example.com/oauth/callback", "localhost"],
            current: true,
          },
          {
            via: "loopback",
            address: "http://localhost:3000/oauth2callback",
            skip: [
              "https://omnesis.example.com/oauth/callback",
              "https://signin.example.com/return",
            ],
          },
        ],
        catchable: true,
      },
      expectsAnswer: true,
    },
  },
  {
    name: "auth-complete-extras",
    note: "Terminal auth preserves connection deadlines, notices and the retry remedy across the gateway.",
    value: {
      flowId: "fixture-flow",
      ok: true,
      accountId: "workspace:demo",
      accountIds: ["workspace:demo"],
      accountStates: {
        "workspace:demo": { status: "connected", expiresAt: "2030-01-01T00:00:00.000Z" },
      },
      notices: [{ title: "History is partial", detail: "Earlier history was not supplied." }],
      remedy: "Review the connection permissions.",
      retryAfterMs: 60000,
    },
  },
  {
    name: "sync-status-partial-warning",
    note: "A completed run retains unknown coverage and a nonfatal actionable warning instead of claiming completeness.",
    value: {
      sourceId: "fixture:workspace:demo",
      state: "completed",
      coverage: "unknown",
      progress: { phase: "incremental", processed: 40, coverage: "unknown" },
      issueAssessments: [
        { code: "snapshot-withheld", scope: "partition", subject: "Unreadable folder" },
      ],
      issues: [
        {
          code: "snapshot-withheld",
          scope: "partition",
          kind: "permission",
          count: 1,
          subject: "Unreadable folder",
          message: "Deletion detection is withheld for an unreadable folder.",
          remediation: {
            summary: "Restore folder access",
            steps: ["Check folder permissions."],
            restartRequired: false,
          },
        },
      ],
    },
  },
  {
    name: "sync-status-notices-members",
    note: "Each member of a multi-device source carries its own person-facing notices; clients render them verbatim and tolerate a kind or severity they do not know.",
    value: {
      sourceId: "fixture:workspace:demo",
      state: "completed",
      members: [
        {
          sourceId: "fixture:workspace:demo",
          deviceId: "fixture-device-a",
          state: "completed",
          notices: [
            {
              kind: "coverage-partial",
              severity: "info",
              title: "Only recent history is reachable",
              detail: "Earlier history was not supplied.",
            },
          ],
        },
        {
          sourceId: "fixture:workspace:demo",
          deviceId: "fixture-device-b",
          state: "error",
          errorMessage: "Connection refused",
          notices: [
            {
              kind: "error",
              severity: "error",
              title: "The last sync failed",
              detail: "Connection refused",
              steps: ["Check the network connection.", "Sync again."],
              since: "2030-01-01T00:00:00.000Z",
            },
            {
              kind: "replica-dispute",
              severity: "info",
              title: "Some items were restored on this device",
            },
            {
              kind: "fixture-future-kind",
              severity: "fixture-future-severity",
              title: "A notice from a newer gateway",
            },
          ],
        },
      ],
    },
  },
  {
    name: "documents-partition-claims",
    note: "A page stamps the same partition it claims, including an independently empty sibling partition.",
    value: {
      providerId: "fixture",
      sourceId: "fixture:workspace:demo",
      documents: [
        {
          providerId: "fixture",
          sourceId: "fixture:workspace:demo",
          externalId: "note-1",
          title: "Fixture note",
          content: "Fictional content",
          contentHash: "fixture-hash",
          metadata: {},
          sourceCreatedAt: "2030-01-01T00:00:00.000Z",
          sourceUpdatedAt: "2030-01-01T00:00:00.000Z",
          partitionKey: "folder:one",
        },
      ],
      presentClaims: [
        { partition: "folder:one", ids: ["note-1"] },
        { partition: "folder:two", ids: [] },
      ],
      hasMore: false,
      cursor: { offset: 12 },
    },
  },
  {
    name: "analytics-tuple-keys",
    note: "Composite deletion and presence keys retain scalar types and empty snapshots are distinguishable from omission.",
    value: {
      sourceId: "fixture:workspace:demo",
      tableName: "fixture_rows",
      records: [],
      deletedKeys: [{ group_id: "group:one", sequence: 2, active: false }],
      presentKeys: [],
    },
  },
  {
    name: "source-account-family",
    note: "Opaque colon-bearing account identity, aliases and family display metadata remain distinct during registration.",
    value: {
      cursor: {},
      account: {
        id: "workspace:demo",
        label: "Demo workspace",
        subject: { kind: "opaque", value: "workspace:demo" },
        tenant: { id: "tenant:demo", label: "Demo tenant" },
        aliases: [{ kind: "email", value: "owner@example.com" }],
      },
      family: {
        icon: "folder",
        label: "Fixture source",
        bgColor: "#112233",
        accentColor: "#445566",
      },
    },
  },
];

/**
 * How each agent tool call reads in a transcript. Not a message on the wire,
 * but the same problem: three renderers that must agree, each in its own
 * language, so each checks its copy against these bytes.
 */
export const AGENT_TOOL_CARD_FIXTURES: readonly WireFixture[] = [
  {
    name: "agent-tool-cards",
    note: "Every conversational agent tool: whether its card dismisses, persists or is never drawn, its label, glyph and whether it scrolls a body of text.",
    value: AGENT_TOOL_CARDS,
  },
];

/** What each candidate of a suggestion case carries beside its two people. */
interface MergeOpinionSample {
  readonly status?: "pending" | "accepted" | "denied";
  readonly verdict?: string;
  readonly lane?: string;
  readonly enforced?: boolean;
}

/** One group of people who may be the same, joined by a candidate for each opinion. */
function mergeSuggestionCase(
  name: string,
  startsTicked: boolean,
  stances: readonly (string | null)[],
  opinions: readonly MergeOpinionSample[],
) {
  const person = (index: number) => ({
    id: `person-${index}`,
    canonicalName: `Maya Reeves ${index}`,
    aliases: [{ aliasType: "email", alias: `maya.reeves${index}@example.com` }],
    sourceIds: [],
  });
  return {
    name,
    startsTicked,
    stances,
    items: opinions.map(({ status = "pending", verdict, lane, enforced = false }, index) => ({
      id: `candidate-${index}`,
      clusterId: "group",
      status,
      resolvedSideA: [person(0)],
      resolvedSideB: [person(index + 1)],
      adjudicationVerdict: verdict ?? null,
      adjudicationReason: verdict ? "They share a first name and a project." : null,
      adjudicatedAt: verdict ? "2026-10-02T09:00:00.000Z" : null,
      needsOperator: false,
      judgement: lane
        ? {
            id: `decision-${index}`,
            lane,
            verdict: lane === "unavailable" ? "unavailable" : "pass",
            score: lane === "unavailable" ? null : 2,
            threshold: 3,
            enforced,
            createdAt: Date.parse("2026-10-01T09:00:00.000Z"),
          }
        : null,
    })),
  };
}

/**
 * How possible duplicates read and start. Each case is the `items` of one group
 * as `GET /people/merge-candidates` serves them, whether everyone in the group
 * starts ticked or nobody does, and what each candidate's one sentence says:
 * `same`, `different`, `unsure`, `unchecked`, or null for no sentence. A merge
 * the assistant decided takes its pair out of the pending ones, so one that is
 * still pending was refused and leaves the pair unsure. Every client works all
 * of this out itself, so every client runs these cases.
 */
export const MERGE_SUGGESTION_FIXTURES: readonly WireFixture[] = [
  {
    name: "merge-suggestions",
    note: "The judgement's lane decides, never its verdict: `pass` rides on an unsure lane too.",
    value: [
      mergeSuggestionCase("nobody has an opinion", true, [null], [{}]),
      mergeSuggestionCase("the check says merge", true, ["same"], [{ lane: "merge" }]),
      mergeSuggestionCase(
        "an acting check says merge",
        true,
        ["same"],
        [{ lane: "merge", enforced: true }],
      ),
      mergeSuggestionCase(
        "the assistant's merge was refused",
        false,
        ["unsure"],
        [{ verdict: "merge" }],
      ),
      mergeSuggestionCase(
        "the assistant's merge was refused and the check says merge",
        false,
        ["unsure"],
        [{ verdict: "merge", lane: "merge" }],
      ),
      mergeSuggestionCase(
        "the assistant's merge was made",
        true,
        ["same"],
        [{ status: "accepted", verdict: "merge" }],
      ),
      mergeSuggestionCase(
        "the assistant's merge was made and the check says merge",
        true,
        ["same"],
        [{ status: "accepted", verdict: "merge", lane: "merge" }],
      ),
      mergeSuggestionCase(
        "the assistant says merge of a dismissed pair",
        true,
        ["same"],
        [{ status: "denied", verdict: "merge" }],
      ),
      mergeSuggestionCase("the check is unsure", false, ["unsure"], [{ lane: "unsure" }]),
      mergeSuggestionCase("the check says different", false, ["different"], [{ lane: "distinct" }]),
      mergeSuggestionCase(
        "a merge was held",
        false,
        ["unsure"],
        [{ lane: "merge-held", enforced: true }],
      ),
      mergeSuggestionCase(
        "a dismissal was held",
        false,
        ["unsure"],
        [{ lane: "distinct-held", enforced: true }],
      ),
      mergeSuggestionCase(
        "the check could not run",
        false,
        ["unchecked"],
        [{ lane: "unavailable" }],
      ),
      mergeSuggestionCase("a lane from a newer gateway", false, ["unsure"], [{ lane: "later" }]),
      mergeSuggestionCase("the assistant is unsure", false, ["unsure"], [{ verdict: "unsure" }]),
      mergeSuggestionCase(
        "the assistant says different",
        false,
        ["different"],
        [{ verdict: "distinct" }],
      ),
      mergeSuggestionCase(
        "the assistant's merge was made and the check is unsure",
        false,
        ["unsure"],
        [{ status: "accepted", verdict: "merge", lane: "unsure" }],
      ),
      mergeSuggestionCase(
        "the assistant is unsure and the check says merge",
        false,
        ["unsure"],
        [{ verdict: "unsure", lane: "merge" }],
      ),
      mergeSuggestionCase(
        "the assistant's merge was made and the check could not run",
        false,
        ["unsure"],
        [{ status: "accepted", verdict: "merge", lane: "unavailable" }],
      ),
      mergeSuggestionCase(
        "one pair says merge and the other has no opinion",
        true,
        ["same", null],
        [{ lane: "merge" }, {}],
      ),
      mergeSuggestionCase(
        "one pair says merge and the other is unsure",
        false,
        ["same", "unsure"],
        [{ lane: "merge" }, { lane: "unsure" }],
      ),
      mergeSuggestionCase(
        "one pair says merge and the assistant's merge of the other was refused",
        false,
        ["same", "unsure"],
        [{ lane: "merge" }, { verdict: "merge" }],
      ),
      mergeSuggestionCase(
        "one pair has no opinion and the other says different",
        false,
        [null, "different"],
        [{}, { verdict: "distinct" }],
      ),
    ],
  },
];

// Also served by the mounted gateway in sync-status-contract.test.ts.
// Unlike the forward-compatibility samples, this page contains only current values.
const failedSync = {
  sourceId: "fixture:demo",
  deviceId: "11111111-1111-4111-8111-111111111111",
  state: "error",
  lastSyncAt: null,
  lastUpdated: 1700000000000,
  errorMessage: "store locked",
  erroredAt: "2023-11-14T22:13:20.000Z",
};

const SYNC_STATUS_PAGE: WireFixture = {
  name: "sync-status-page",
  note: "GET /admin/sync/status reports the latest member's failure and keeps each notice with its own device.",
  value: {
    items: [
      {
        ...failedSync,
        members: [
          {
            ...failedSync,
            notices: [
              {
                kind: "error",
                severity: "error",
                title: "The last sync failed",
                detail: "store locked",
                steps: ["It is retried on the next sync."],
                since: "2023-11-14T22:13:20.000Z",
              },
            ],
          },
          {
            sourceId: "fixture:demo",
            deviceId: "22222222-2222-4222-8222-222222222222",
            state: "idle",
            lastSyncAt: null,
            lastUpdated: 1699999999000,
            unitName: "notes",
            coverage: "unknown",
            coverageDetail: "The app deletes old notes on its own",
            notices: [
              {
                kind: "coverage-unknown",
                severity: "info",
                title: "Older history may be incomplete",
                detail: "The app deletes old notes on its own. Nothing needs doing.",
              },
            ],
          },
        ],
      },
    ],
    pageInfo: { hasMore: false, limit: 1 },
  },
};

const MODEL_PENDING: WireFixture = {
  name: "model-pending",
  note: "GET /admin/models/pending: the work waiting for each model that enriches data; `total` only where there is one.",
  value: {
    roles: [
      { role: "embedder", state: "working", pending: 1240, unit: "document", total: 98000 },
      { role: "image-embedder", state: "working", pending: 5600, unit: "picture", total: 9000 },
      { role: "image-captioner", state: "paused", pending: 7150, unit: "picture", total: 9000 },
      { role: "transcriber", state: "working", pending: 12, unit: "recording" },
      { role: "ocr", state: "working", pending: 3, unit: "file" },
    ],
  },
};

/** Every fixture, in the order they are written to disk. */
export const WIRE_FIXTURES: readonly WireFixture[] = [
  ...STATE_FIXTURES,
  ...FAILURE_FIXTURES,
  ...COVERAGE_FIXTURES,
  ...AUTH_CHALLENGE_FIXTURES,
  ...CONTRACT_MESSAGE_FIXTURES,
  ...AGENT_TOOL_CARD_FIXTURES,
  ...MERGE_SUGGESTION_FIXTURES,
  SYNC_STATUS_PAGE,
  MODEL_PENDING,
];

/** The bytes a fixture becomes on disk — stable ordering, trailing newline. */
export function renderWireFixture(fixture: WireFixture): string {
  return `${JSON.stringify(fixture.value, null, 2)}\n`;
}
