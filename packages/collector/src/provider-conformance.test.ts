// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import {
  formatConformanceReport,
  runProviderConformance,
  runSourceConformance,
  type SourceConformanceOptions,
} from "@omnesis/source-sdk/testing";
import {
  mergeContractDeclarations,
  resolveSourceState,
  type SourceDefinition,
  type SourceInstance,
} from "@omnesis/source-sdk";
import { allDefinitions } from "./source-descriptors.js";

// Hand-authored contract fixtures, not captured release output. Keep nonempty
// bookmarks so dropping a token/map during migration cannot pass as a fresh run.
const timestamp = "2026-01-02T00:00:00.000Z";
const agentCursor = {
  version: 2,
  scanKey: "fixture-root",
  files: {
    "session.jsonl": {
      size: 12,
      mtimeMs: 10,
      ctimeMs: 10,
      ino: 7,
      externalIds: ["session-a"],
      complete: true,
    },
  },
};
const githubCursor = {
  repos: { "example/widgets": { wm: timestamp } },
  pending: [],
  discoveryQueue: ["example/widgets"],
  missingRepos: { "example/retired": 1 },
  lane: { repo: "example/widgets", kind: "issues", after: "page-2", page: 2 },
  snapshotMode: false,
};
const notionCursor = {
  phase: "sync-db",
  databases: [{ id: "db-1", title: "Tasks", lastEditedTime: timestamp }],
  currentDbIndex: 0,
  inSnapshotMode: false,
  dbPageCursor: "page-2",
  emittedSummary: true,
  lastSyncTime: timestamp,
};
const notionPagesLegacy = {
  lastEditedTime: timestamp,
  startCursor: "page-2",
  snapshotIds: ["page-1"],
};
const calendarLegacy = {
  calendarSyncTokens: { primary: "sync-token" },
  pendingCalendars: ["primary"],
  resumePageToken: "page-2",
};
const outlookLegacy = {
  calendarLinks: { primary: "https://graph.microsoft.com/delta/primary" },
  pendingCalendars: ["secondary"],
  resumeLink: "https://graph.microsoft.com/page/secondary",
  windowStart: "2025-01-01T00:00:00.000Z",
  windowRefreshAfter: "2027-01-01T00:00:00.000Z",
  snapshotPresentIds: ["primary:event-1"],
  knownMasters: ["primary:master-1"],
};
const screenLegacy = {
  phase: "sessions",
  lastCreationDate: 100,
  sessionsProcessed: 12,
  affectedDates: ["2026-01-02"],
};

const slackCursor = {
  v: 1,
  startedAt: 1767312000000,
  lastDeepAt: 1767312000000,
  channels: {
    C100: { newest: "1767355200.000100", through: "2026-01-02T00:00:00.000Z", complete: true },
  },
  pending: {
    cut: 1767398400000,
    deep: false,
    queue: [{ id: "C100", name: "general", is_member: true }],
    day: "2026-01-02T00:00:00.000Z",
  },
};

const quoCursor = {
  v: 1,
  watermark: { at: timestamp, ids: ["ACmsg0001"] },
  walk: {
    top: { at: "2026-01-03T00:00:00.000Z", ids: ["ACmsg0009"] },
    below: { at: "2026-01-02T12:00:00.000Z", ids: ["ACmsg0004", "ACmsg0005"] },
  },
};
const current: Record<string, unknown> = {
  "apple-notes": { lastModifiedTimestamp: 700, lastModifiedPk: 12 },
  "apple-reminders": { lastModifiedTimestamp: 700, lastModifiedPk: 12 },
  "apple-imessage": { lastRowId: 500, lastDaySignatures: { "chat:2026-01-02": "signature" } },
  "apple-contacts": {
    lastModifiedTimestamp: 700,
    lastUniqueId: "person-1",
    bootstrapInProgress: true,
  },
  "apple-calendar": { lastModifiedTimestamp: 700, insertRowIdHighWater: 12 },
  "apple-call-log": { lastModifiedTimestamp: 700, affectedDates: ["2026-01-02"] },
  "apple-voicemail": { daySignatures: { "2026-01-02": "signature" } },
  "browser-history": {
    phase: "visits",
    lastVisitTime: { Default: 700 },
    visitsProcessed: 12,
    affectedDates: ["2026-01-02"],
  },
  "chrome-bookmarks": { fileChecksum: "checksum", knownIds: ["bookmark-1"] },
  discord: {
    v: 1,
    channels: { "100": { lastId: "500", lastDay: "2026-01-02", lastHash: "hash" } },
    queue: [
      {
        id: "100",
        guildId: "10",
        guildName: "Server",
        name: "channel",
        kind: "text",
      },
    ],
    cycle: { readable: 1, unreadable: 0 },
  },
  "enable-banking-accounts": {
    phase: "incremental",
    accountIndex: 1,
    lastBookingDates: { account: "2026-01-02" },
    windowHashCounts: { transaction: 1 },
  },
  gmail: { phase: "incremental", historyId: "700", nextPageToken: "page-2" },
  "google-activity": {
    resources: {
      search: {
        job: { id: "job-2", requestedAt: "2026-01-03T00:00:00.000Z", retries: 0 },
        storedThrough: "2026-01-02T00:00:00.000Z",
        nextExportAt: "2026-01-04T00:00:00.000Z",
      },
    },
    pendingDocuments: ["activity|search|2026-01-02"],
    stored: 12,
  },
  "google-calendar": { ...calendarLegacy, occurrenceExpansion: false },
  "google-drive": { phase: "incremental", startPageToken: "token" },
  "google-contacts": { syncToken: "sync-token", pageToken: "page-2", processedThisCycle: 12 },
  imap: {
    phase: "incremental",
    mailboxes: { INBOX: { uidValidity: "1", lastUid: 42 } },
    pendingMailboxPaths: ["Archive"],
  },
  maildir: { generation: "0f3c2a9e-5b1d-4c7e-9a2f-6d8b1e4c3a70", seq: 12 },
  "local-files": {
    version: 1,
    fileMap: {
      "notes.txt": {
        mtime: 10,
        contentHash: "hash",
        rawHash: "raw",
        size: 12,
        inode: 7,
        device: 1,
        stableId: "file-1",
      },
    },
  },
  "lunchflow-accounts": {
    phase: "transactions",
    accountIndex: 1,
    lastDates: { account: "2026-01-02" },
    currencies: { account: "USD" },
  },
  "notion-pages": {
    known: { "page-1": "t4xs2o.0a1b2c3d4e5f" },
    startCursor: "page-2",
    pageCursors: ["page-2"],
    snapshotIds: ["page-1"],
    snapshotMode: true,
    lastReadAt: timestamp,
  },
  "notion-databases": {
    ...notionCursor,
    rows: { notion_tasks: { "row-1": "t4xs2o.0a1b2c3d4e5f" } },
  },
  "obsidian-notes": {
    version: 2,
    fileMap: {
      "note.md": { mtime: 10, contentHash: "hash", size: 12, inode: 7, stableId: "note-1" },
    },
  },
  "outlook-email": { phase: "incremental", folderDeltas: { inbox: "delta-token" } },
  onedrive: {
    phase: "incremental",
    link: "https://graph.microsoft.com/delta",
    seen: { "file-1": "etag" },
  },
  "outlook-calendar": {
    calendarLinks: outlookLegacy.calendarLinks,
    pendingCalendars: outlookLegacy.pendingCalendars,
    resumeLink: outlookLegacy.resumeLink,
    windowStart: outlookLegacy.windowStart,
    windowRefreshAfter: outlookLegacy.windowRefreshAfter,
    snapshotCalendars: ["primary"],
  },
  "screen-time": { ...screenLegacy, lastPk: 42 },
  "strava-activities": {
    phase: "incremental",
    lastActivityTimestamp: 700,
    pendingSocialStamps: ["1"],
    pendingDetailStamps: ["2"],
  },
  things: { lastModifiedTimestamp: 700, cycleQueueTotal: 12 },
  "claude-code": agentCursor,
  codex: agentCursor,
  pi: agentCursor,
  antigravity: agentCursor,
  coinbase: { phase: "orders", pageCursor: "page-2", ledgerWatermarks: { account: timestamp } },
  github: githubCursor,
  "github-commits": githubCursor,
  "granola-meetings": {
    reconciliationVersion: 2,
    phase: "incremental",
    pageCursor: "page-2",
    syncedUpTo: timestamp,
  },
  immich: {
    phase: "snapshot",
    page: 3,
    windowEnd: timestamp,
    syncedUpTo: timestamp,
    snapshot: { ids: { assets: ["x"] } },
    sweepIssues: [
      {
        code: "partial-read",
        scope: "partition",
        kind: "permission",
        count: 1,
        subject: "Album names",
        message: "Albums could not be read",
      },
    ],
  },
  "paperless-documents": {
    phase: "snapshot",
    watermark: timestamp,
    sweepWatermark: timestamp,
    pending: [7, 3],
    lookups: { t1: "0a1b2c3d4e", c10: "5f6a7b8c9d" },
    known: { "3": "", "7": "1e2d3c4b5a", "9": "" },
    skipped: [5],
    lastSnapshotAt: timestamp,
    snapshot: { ids: { documents: ["3", "7", "9"] } },
  },
  beeper: {
    v: 1,
    accounts: { linkedin: { watermark: 700, recent: { "!chat-1:beeper.example": 690 } } },
    pass: {
      queue: ["instagramgo"],
      walk: {
        account: "linkedin",
        floor: 600,
        target: 900,
        listing: true,
        listCursor: "opaque-cursor",
        pending: [{ chatId: "!chat-2:beeper.example", activityAt: 850 }],
        seen: { "!chat-3:beeper.example": 880 },
      },
      skipped: 1,
      truncated: 0,
    },
  },
  kondo: {
    v: 1,
    watermark: 700,
    pass: {
      floor: 700,
      target: 900,
      inbox: "archive",
      before: 800,
      boundary: ["thread-2"],
      pending: [{ profileUrn: "100", threadKey: "thread-1", activityAt: 850, archived: false }],
      labels: { "label-1": "Label" },
    },
  },
  "omatel-calls": { render: 1, groups: { "2026-01-02": "0a1b2c3d4e5f6a7b" } },
  "omatel-messages": {
    render: 1,
    groups: { "+12025550141:2026-01-02": "0a1b2c3d4e5f6a7b" },
    dirty: true,
  },
  plaid: { phase: "transactions", transactionsCursor: "page-2", lastSnapshotDate: "2026-01-02" },
  "plaud-recordings": {
    known: { "rec-1": "0a1b2c3d4e5f6a7b" },
    pending: [{ id: "rec-2", filename: "Weekly planning", start_time: 1_790_000_000_000 }],
    lastSnapshotAt: timestamp,
    snapshot: { ids: { recordings: ["rec-1", "rec-2"] } },
  },
  "quo-messages": { ...quoCursor, v: 2 },
  "quo-calls": {
    v: 1,
    watermark: { at: timestamp, ids: ["ACcall0001"] },
    pending: [{ id: "ACcall0001", at: timestamp, hash: "hash" }],
  },
  slack: slackCursor,
  "slack-session": slackCursor,
  "telegram-messages": { phase: "incremental", committedSeq: 42, storeId: "store-1" },
  "whatsapp-messages": {
    phase: "incremental",
    lastTimestamp: 700,
    committedSeq: 42,
    storeId: "store-1",
  },
};

const historical: Record<string, unknown> = {
  "quo-messages": quoCursor,
  "granola-meetings": { phase: "incremental", pageCursor: "page-2", syncedUpTo: timestamp },
  "google-calendar": calendarLegacy,
  "notion-databases": notionCursor,
  "notion-pages": notionPagesLegacy,
  "obsidian-notes": { fileMap: { "note.md": { mtime: 10, contentHash: "hash" } } },
  "outlook-calendar": outlookLegacy,
  "screen-time": screenLegacy,
  github: githubCursor,
  "github-commits": githubCursor,
};
// Other cursors an install could hold besides the current fixture. Each must
// resume as itself, whether stored bare or in the envelope the host writes.
const installed: Record<string, Record<string, Record<string, unknown>>> = {
  beeper: {
    // Between cycles: each account's watermark and its chats inside the late-arrival window.
    settled: {
      v: 1,
      accounts: {
        linkedin: { watermark: 700, recent: { "!chat-1:beeper.example": 690 } },
        instagramgo: { watermark: 650, recent: {} },
      },
    },
    // A first cycle between two accounts: one walked, one still queued.
    bootstrap: {
      v: 1,
      accounts: { linkedin: { watermark: 650, recent: {} } },
      pass: { queue: ["instagramgo"], skipped: 0, truncated: 0 },
    },
  },
  kondo: {
    // Between cycles: only the watermark.
    settled: { v: 1, watermark: 700 },
    // A first cycle partway through its listing, before any watermark exists.
    bootstrap: {
      v: 1,
      pass: { floor: 600, target: 650, inbox: "all", before: 640, pending: [] },
    },
  },
  immich: {
    // Between sweeps: no page in progress, no ledger.
    settled: { phase: "incremental", syncedUpTo: timestamp, lastSnapshotAt: timestamp },
    // Mid-way through the first sweep: a page in progress and its ledger.
    backfill: {
      phase: "backfill",
      page: 7,
      windowEnd: timestamp,
      snapshot: { ids: { assets: ["x", "y"] } },
    },
    // Re-reading an incremental window that took more than one page.
    recheck: { phase: "incremental", page: 1, windowEnd: timestamp, recheck: true },
    // A sweep too large to vouch for: no ledger, presence withheld.
    withheld: { phase: "snapshot", page: 2, windowEnd: timestamp, presenceWithheld: true },
  },
  "paperless-documents": {
    // Between sweeps: nothing pending, the watermark settled.
    settled: {
      phase: "incremental",
      watermark: timestamp,
      lookups: { t1: "0a1b2c3d4e" },
      known: { "3": "" },
      lastSnapshotAt: timestamp,
    },
    // Partway through the first full sweep, before any watermark exists.
    bootstrap: {
      phase: "full",
      sweepWatermark: timestamp,
      pending: [3],
      lookups: { t1: "0a1b2c3d4e" },
      known: { "1": "", "3": "" },
      snapshot: { ids: { documents: ["1", "3"] } },
    },
    // Partway through a changes-only sweep that ran past one page.
    midIncremental: {
      phase: "incremental",
      watermark: timestamp,
      sweepWatermark: timestamp,
      pending: [5],
      lookups: { t1: "0a1b2c3d4e" },
      known: { "3": "" },
      lastSnapshotAt: timestamp,
    },
  },
  "quo-calls": {
    // Between walks, with one call still waiting for its summary.
    settled: {
      v: 1,
      watermark: { at: timestamp, ids: ["ACcall0001"] },
      pending: [{ id: "ACcall0001", at: timestamp, hash: "hash" }],
    },
    // Partway through the first walk, before any watermark exists.
    bootstrap: {
      v: 1,
      walk: {
        floor: "2025-07-06T00:00:00.000Z",
        top: { at: timestamp, ids: ["ACcall0009"] },
        below: { at: "2026-01-01T00:00:00.000Z", ids: ["ACcall0004"] },
      },
    },
  },
  "quo-messages": {
    // Between walks: only the watermark and the ids sharing its millisecond.
    settled: { v: 2, watermark: { at: timestamp, ids: ["ACmsg0001"] } },
    // Partway through the first walk, before any watermark exists.
    bootstrap: {
      v: 2,
      walk: {
        floor: "2025-07-06T00:00:00.000Z",
        top: { at: timestamp, ids: ["ACmsg0009"] },
        below: { at: "2025-12-01T00:00:00.000Z", ids: ["ACmsg0002"] },
      },
    },
    // A first walk that found an empty workspace settles on its floor.
    empty: { v: 2, watermark: { at: "2025-07-06T00:00:00.000Z", ids: [] } },
  },
  "telegram-messages": {
    // Mid-way through the history walk: the drain acknowledges during bootstrap.
    bootstrap: { phase: "bootstrap", committedSeq: 17, storeId: "store-1" },
    // No archive identity, which the decoder keeps as an older cursor.
    "no-storeId": { phase: "incremental", committedSeq: 42 },
  },
};
/** Cursors of the versions between the first and the current one. */
const intermediate: Record<string, Record<number, unknown>> = {
  "notion-databases": { 2: { ...notionCursor, missingDatabaseIds: ["db-2"] } },
  "notion-pages": { 2: { snapshotMode: true, snapshotIds: ["page-1"], startCursor: "page-2" } },
};
const expectations: Record<string, (state: Record<string, unknown>) => void> = {
  "quo-messages": (state) => expect(state).toEqual({ v: 2 }),
  "granola-meetings": (state) =>
    expect(state).toEqual({
      ...(historical["granola-meetings"] as Record<string, unknown>),
      reconciliationVersion: 2,
    }),
  "google-calendar": (state) =>
    expect(state).toEqual({ ...calendarLegacy, occurrenceExpansion: false }),
  // Every row is read once more, now with what is written on its page.
  "notion-databases": (state) =>
    expect(state).toEqual({
      phase: "discover",
      databases: [],
      currentDbIndex: 0,
      previousDatabases: notionCursor.databases,
    }),
  // Every page is read once more, and the rows once stored as pages go.
  "notion-pages": (state) => expect(state).toEqual({ retireRowCopies: true }),
  "screen-time": (state) => expect(state).toEqual({ ...screenLegacy, lastPk: 0 }),
  github: (state) => expect(state).toMatchObject(githubCursor),
  "github-commits": (state) => expect(state).toMatchObject(githubCursor),
  "obsidian-notes": (state) =>
    expect(state).toMatchObject({ version: 2, fileMap: {}, pendingMigrationDeletes: ["note.md"] }),
  "outlook-calendar": (state) => {
    expect(state).toMatchObject({
      calendarLinks: outlookLegacy.calendarLinks,
      pendingCalendars: outlookLegacy.pendingCalendars,
      resumeLink: outlookLegacy.resumeLink,
      windowStart: outlookLegacy.windowStart,
    });
    expect(state.snapshotPresentIds).toBeUndefined();
    expect(state.windowRefreshAfter).toBe("1970-01-01T00:00:00.000Z");
  },
};

// Intentionally incompatible generations must restart/refuse, not silently
// resume a bookmark whose ordering or output identity no longer matches.
const incompatible: Record<string, unknown> = {
  "outlook-calendar": { phase: "incremental", link: "https://graph.microsoft.com/delta/legacy" },
  github: { ...githubCursor, renderVersion: 999 },
  "github-commits": { ...githubCursor, renderVersion: 999 },
  "screen-time": { ...screenLegacy, lastCreationDate: "invalid" },
  "claude-code": { ...agentCursor, version: 999 },
  codex: { ...agentCursor, version: 999 },
  pi: { ...agentCursor, version: 999 },
  antigravity: { ...agentCursor, version: 999 },
  // A sweep in progress without what it has listed would end by vouching for
  // an empty archive.
  "paperless-documents": { phase: "snapshot", watermark: timestamp, pending: [7, 3] },
  // A presence ledger without the sweep it belongs to would vouch for a stale listing.
  "plaud-recordings": { known: {}, snapshot: { ids: { recordings: ["rec-1"] } } },
  // A fingerprint that is not a string cannot be compared with a rendered group.
  "omatel-calls": { render: 1, groups: { "2026-01-02": 7 } },
  "omatel-messages": { render: 1, groups: { "+12025550141:2026-01-02": 7 } },
};

function options(id: string, version?: number): SourceConformanceOptions {
  if (version === undefined) return {};
  expect(current, `${id} needs a current cursor fixture`).toHaveProperty(id);
  const old = historical[id];
  if (version > 1) expect(old, `${id} needs a historical cursor fixture`).toBeDefined();
  return {
    stateFixtures: {
      ...(old === undefined ? {} : { 1: old }),
      ...intermediate[id],
      [version]: current[id],
    },
    legacyStateFixtures: old === undefined ? [current[id]] : [old, current[id]],
    refusedStateFixtures: [
      "unreadable-state",
      ...(incompatible[id] === undefined ? [] : [incompatible[id]]),
    ],
    expectMigrated: expectations[id] ? { 1: expectations[id] } : undefined,
  };
}

describe("registered provider contract conformance", () => {
  // Factory checks deliberately use explicit temporary roots. Discovery and
  // default local paths must never inspect the test operator's real stores.
  it.each([
    "local-files",
    "obsidian-notes",
    "chrome-bookmarks",
    "claude-code",
    "codex",
    "pi",
    "antigravity",
  ])("%s: declaration matches its actual isolated factory", async (id) => {
    const definition = allDefinitions.find(
      (candidate) => candidate.type === "source" && candidate.id === id,
    );
    if (!definition || definition.type !== "source" || !definition.create)
      throw new Error(`Missing factory for ${id}`);
    // Windows' OS temp directory is inside protected AppData. Use a fresh
    // home child, as the provider's security fixtures do, without reading any
    // existing operator directory or weakening the production boundary.
    const root = await mkdtemp(
      join(process.platform === "win32" ? homedir() : tmpdir(), "omnesis-conformance-"),
    );
    let instance: SourceInstance | undefined;
    try {
      const configs: Record<string, Record<string, unknown>> = {
        "local-files": { roots: [root], exclude: [] },
        "obsidian-notes": { vaultPath: root, exclude: [] },
        "chrome-bookmarks": { basePath: root, profileDir: "Default" },
        "claude-code": { sessionsPath: root },
        codex: { codexHome: root },
        pi: { sessionsPath: root },
        antigravity: { antigravityHome: root },
      };
      if (id === "obsidian-notes") await mkdir(join(root, ".obsidian"));
      const report = await runSourceConformance(definition, {
        ...options(id, definition.contract?.state?.version),
        instantiate: async () => {
          instance = await definition.create!({
            sourceId: SourceId(`${id}:fixture`),
            providerId: ProviderId(`${id}:fixture`),
            accountId: "fixture",
            config: configs[id],
          });
          return instance;
        },
      });
      expect(report.findings, formatConformanceReport(report)).toEqual([]);
    } finally {
      await instance?.dispose?.();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(
    Object.entries(installed).flatMap(([id, states]) =>
      Object.entries(states).flatMap(([label, state]) => [
        { id, label, form: "bare", state },
        { id, label, form: "enveloped", state },
      ]),
    ),
  )("$id: an installed $label cursor resumes as itself ($form)", ({ id, form, state }) => {
    const source = allDefinitions
      .flatMap<Pick<SourceDefinition, "id" | "contract">>((definition) =>
        "sources" in definition ? definition.sources : [definition],
      )
      .find((candidate) => candidate.id === id);
    const spec = source?.contract?.state;
    if (!spec) throw new Error(`${id} declares no state spec`);
    const stored = form === "bare" ? state : { e: 1, v: spec.version, s: id, state };
    const outcome = resolveSourceState(spec, stored, { sourceId: id });
    expect(outcome.kind).toBe("resume");
    expect(outcome.kind === "resume" ? outcome.state : undefined).toEqual(state);
  });

  it("keeps fixtures in exact correspondence with stateful registered sources", () => {
    const sources = allDefinitions.flatMap<Pick<SourceDefinition, "id" | "contract">>(
      (definition) => ("sources" in definition ? definition.sources : [definition]),
    );
    expect(
      sources
        .filter((source) => source.contract?.state)
        .map((source) => source.id)
        .sort(),
    ).toEqual(Object.keys(current).sort());
    expect(
      sources
        .filter((source) => (source.contract?.state?.version ?? 1) > 1)
        .map((source) => source.id)
        .sort(),
    ).toEqual(Object.keys(historical).sort());
  });

  it("every registered source declares the revision of its output", () => {
    // The revision is stored on every document a source writes and only ever
    // rises, so each source states its own rather than inheriting a default
    // nobody chose: a source that starts writing something new raises it in
    // the same change, and this is where a forgotten declaration surfaces.
    const undeclared = allDefinitions.flatMap((definition) =>
      "sources" in definition
        ? definition.sources
            .filter(
              (source) =>
                mergeContractDeclarations(definition.contract, source.contract)?.outputRevision ===
                undefined,
            )
            .map((source) => source.id)
        : definition.contract?.outputRevision === undefined
          ? [definition.id]
          : [],
    );
    expect(allDefinitions.length).toBeGreaterThan(10);
    expect(undeclared).toEqual([]);
  });

  for (const definition of allDefinitions) {
    const name = "sources" in definition ? definition.provider.id : definition.id;
    it(`${name}: real declarations, current/legacy state, migrations and downgrade refusal`, async () => {
      const reports =
        "sources" in definition
          ? await runProviderConformance(
              definition,
              Object.fromEntries(
                definition.sources.map((source) => [
                  source.id,
                  options(source.id, source.contract?.state?.version),
                ]),
              ),
            )
          : [
              await runSourceConformance(
                definition,
                options(definition.id, definition.contract?.state?.version),
              ),
            ];
      for (const report of reports)
        expect(report.findings, formatConformanceReport(report)).toEqual([]);
    });
  }
});
