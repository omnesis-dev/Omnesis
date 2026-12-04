// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import {
  SyncNowBadRequestError,
  SyncNowCoordinator,
  SyncNowUnknownSourceError,
  clampSyncNowTimeout,
  classifySyncNowStatus,
  type SyncNowDispatchResult,
  type SyncNowPorts,
  type SyncNowSource,
  type SyncNowStatus,
} from "./sync-now.js";
import type { DisplaySyncState } from "./sync-status.js";

const SCALE = 100;
const clock = {
  now: () => Date.now() * SCALE,
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(1, ms / SCALE))),
};

const STARTED: SyncNowDispatchResult = { ok: true, triggered: 1, skipped: 0, disabled: 0 };

interface Harness {
  ports: SyncNowPorts;
  dispatches: string[];
  status: Map<string, SyncNowStatus>;
  listCalls: number;
  pendingDeadlines: number;
  finish(id: string): void;
  begin(id: string): void;
}

function harness(
  sources: SyncNowSource[],
  opts: { autoCompleteMs?: number; dispatchError?: string } = {},
): Harness {
  const status = new Map<string, SyncNowStatus>();
  const dispatches: string[] = [];
  for (const s of sources) {
    status.set(s.id, {
      state: "synced",
      lastSyncAt: new Date(Date.now() * SCALE - 600_000).toISOString(),
    });
  }
  const h: Harness = {
    status,
    dispatches,
    listCalls: 0,
    pendingDeadlines: 0,
    begin: (id) => status.set(id, { ...status.get(id)!, state: "syncing" }),
    finish: (id) => {
      status.set(id, { state: "synced", lastSyncAt: new Date(Date.now() * SCALE).toISOString() });
    },
    ports: {
      ...clock,
      schedule: (ms, fn) => {
        h.pendingDeadlines++;
        let pending = true;
        const settle = (): void => {
          if (pending) h.pendingDeadlines--;
          pending = false;
        };
        const timer = setTimeout(
          () => {
            settle();
            fn();
          },
          Math.max(1, ms / SCALE),
        );
        return () => {
          clearTimeout(timer);
          settle();
        };
      },
      listSources: () => {
        h.listCalls++;
        return sources;
      },
      status: (id) => status.get(id) ?? null,
      dispatch: async (id) => {
        dispatches.push(id);
        if (opts.dispatchError) {
          return { ok: false, triggered: 0, skipped: 0, disabled: 0, error: opts.dispatchError };
        }
        h.begin(id);
        if (opts.autoCompleteMs !== undefined) {
          setTimeout(() => h.finish(id), opts.autoCompleteMs / SCALE);
        }
        return STARTED;
      },
    },
  };
  return h;
}

const GMAIL: SyncNowSource = { id: "gmail:a@example.com", type: "gmail", enabled: true };
const GMAIL2: SyncNowSource = { id: "gmail:b@example.com", type: "gmail", enabled: true };
const QUO: SyncNowSource = { id: "quo:ws1", type: "quo", enabled: true };
const SLACK: SyncNowSource = { id: "slack:t1", type: "slack", enabled: false };

describe("classifySyncNowStatus", () => {
  const baseline = { lastSyncAt: "2026-01-01T00:00:00Z", erroredAt: "2026-01-01T00:00:00Z" };
  const later = "2026-01-01T00:05:00Z";

  it.each<[DisplaySyncState, string]>([
    ["synced", "synced"],
    ["auth-expiring", "synced"],
    ["stale", "synced"],
    ["error", "error"],
    ["needs-auth", "needs-auth"],
    ["rate-limited", "rate-limited"],
    ["permission-degraded", "permission-degraded"],
    ["background-access-missing", "background-access-missing"],
    ["unavailable", "unavailable"],
    ["paused", "paused"],
  ])("%s after the run was seen syncing settles as %s", (state, outcome) => {
    const verdict = classifySyncNowStatus(
      { state, lastSyncAt: baseline.lastSyncAt, erroredAt: baseline.erroredAt },
      baseline,
      true,
    );
    expect(verdict).toMatchObject({ kind: "settled", outcome });
  });

  it("says the feed looks stalled for a stale source", () => {
    const verdict = classifySyncNowStatus({ state: "stale", lastSyncAt: later }, baseline, true);
    expect(verdict).toMatchObject({ kind: "settled", outcome: "synced" });
    expect(verdict.kind === "settled" && verdict.message).toMatch(/stalled/);
  });

  it("keeps waiting on idle and reports syncing", () => {
    expect(classifySyncNowStatus({ state: "idle", lastSyncAt: later }, baseline, true)).toEqual({
      kind: "pending",
    });
    expect(classifySyncNowStatus({ state: "syncing", lastSyncAt: null }, baseline, false)).toEqual({
      kind: "syncing",
    });
  });

  it("treats an unseen terminal state as the previous run's until its stamp moves", () => {
    const prior = { lastSyncAt: baseline.lastSyncAt, erroredAt: baseline.erroredAt };
    expect(classifySyncNowStatus({ state: "synced", ...prior }, baseline, false).kind).toBe(
      "pending",
    );
    expect(classifySyncNowStatus({ state: "unavailable", ...prior }, baseline, false).kind).toBe(
      "pending",
    );
    expect(
      classifySyncNowStatus({ state: "synced", lastSyncAt: later }, baseline, false),
    ).toMatchObject({ kind: "settled", outcome: "synced" });
    expect(
      classifySyncNowStatus(
        { state: "needs-auth", lastSyncAt: baseline.lastSyncAt, erroredAt: later },
        baseline,
        false,
      ),
    ).toMatchObject({ kind: "settled", outcome: "needs-auth" });
  });
});

describe("SyncNowCoordinator", () => {
  it("syncs a named source and reports structured metadata", async () => {
    const h = harness([GMAIL, QUO], { autoCompleteMs: 1_000 });
    const co = new SyncNowCoordinator(h.ports);
    const res = await co.syncNow({ sourceIds: [GMAIL.id] });
    expect(res.ok).toBe(true);
    expect(res.sourceIds).toEqual([GMAIL.id]);
    expect(res).not.toHaveProperty("newItems");
    expect(res.coalesced).toBe(false);
    expect(res.timedOut).toBe(false);
    expect(res.syncedAt).not.toBeNull();
    expect(res.lagMs).toBeGreaterThanOrEqual(0);
    expect(res.lagMs).toBeLessThan(60_000);
    expect(res.sources[0]).toMatchObject({ sourceId: GMAIL.id, outcome: "synced" });
    expect(res.sources[0]).not.toHaveProperty("newItems");
    expect(h.dispatches).toEqual([GMAIL.id]);
  });

  it("reads the source list once per request and clears its deadline", async () => {
    const h = harness([GMAIL, GMAIL2], { autoCompleteMs: 300 });
    const co = new SyncNowCoordinator(h.ports, { cooldownMs: 0 });
    await co.syncNow({ sourceType: "gmail" });
    expect(h.listCalls).toBe(1);
    expect(h.pendingDeadlines).toBe(0);
  });

  it("expands a source type to every account of that type only", async () => {
    const h = harness([GMAIL, GMAIL2, QUO], { autoCompleteMs: 500 });
    const co = new SyncNowCoordinator(h.ports);
    const res = await co.syncNow({ sourceType: "gmail" });
    expect(res.sourceIds).toEqual([GMAIL.id, GMAIL2.id]);
    expect(h.dispatches.sort()).toEqual([GMAIL.id, GMAIL2.id]);
  });

  it("merges ids and type without duplicates", async () => {
    const h = harness([GMAIL, GMAIL2, QUO], { autoCompleteMs: 500 });
    const co = new SyncNowCoordinator(h.ports);
    const res = await co.syncNow({ sourceIds: [GMAIL.id, QUO.id], sourceType: "gmail" });
    expect(res.sourceIds).toEqual([GMAIL.id, GMAIL2.id, QUO.id]);
    expect(h.dispatches).toHaveLength(3);
  });

  it("coalesces concurrent callers into one dispatch", async () => {
    const h = harness([GMAIL], { autoCompleteMs: 3_000 });
    const co = new SyncNowCoordinator(h.ports, { cooldownMs: 0 });
    const [a, b, c] = await Promise.all([
      co.syncNow({ sourceIds: [GMAIL.id] }),
      co.syncNow({ sourceIds: [GMAIL.id] }),
      co.syncNow({ sourceType: "gmail" }),
    ]);
    expect(h.dispatches).toHaveLength(1);
    expect(a.coalesced).toBe(false);
    expect(b.coalesced).toBe(true);
    expect(c.coalesced).toBe(true);
    expect(b.sources[0]!.cooledDown).toBe(false);
    expect(b.ok).toBe(true);
  });

  it("answers from the last run within the cooldown, then syncs again after it", async () => {
    const h = harness([GMAIL], { autoCompleteMs: 200 });
    const co = new SyncNowCoordinator(h.ports, { cooldownMs: 5_000 });
    await co.syncNow({ sourceIds: [GMAIL.id] });
    const again = await co.syncNow({ sourceIds: [GMAIL.id] });
    expect(h.dispatches).toHaveLength(1);
    expect(again.coalesced).toBe(true);
    expect(again.sources[0]!.cooledDown).toBe(true);
    expect(again.ok).toBe(true);

    await clock.sleep(6_000);
    await co.syncNow({ sourceIds: [GMAIL.id] });
    expect(h.dispatches).toHaveLength(2);
  });

  it("does not cool down when cooldownMs is 0", async () => {
    const h = harness([GMAIL], { autoCompleteMs: 200 });
    const co = new SyncNowCoordinator(h.ports, { cooldownMs: 0 });
    await co.syncNow({ sourceIds: [GMAIL.id] });
    await co.syncNow({ sourceIds: [GMAIL.id] });
    expect(h.dispatches).toHaveLength(2);
  });

  it("bounds the caller's wait with timeoutMs while the sync keeps running", async () => {
    vi.useFakeTimers();
    try {
      const h = harness([GMAIL], { autoCompleteMs: 8_000 });
      const co = new SyncNowCoordinator(h.ports, { cooldownMs: 0 });
      let answered = false;
      const pending = co.syncNow({ sourceIds: [GMAIL.id], timeoutMs: 1_000 });
      void pending.then(() => (answered = true));

      await vi.advanceTimersByTimeAsync(1_000 / SCALE - 1);
      expect(answered).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const res = await pending;
      expect(res.timedOut).toBe(true);
      expect(res.ok).toBe(false);
      expect(res.sources[0]!.outcome).toBe("timeout");
      expect(res.elapsedMs).toBe(1_000);
      expect(h.status.get(GMAIL.id)!.state).toBe("syncing");
      expect(h.pendingDeadlines).toBe(0);

      let joinedAnswered = false;
      const joining = co.syncNow({ sourceIds: [GMAIL.id], timeoutMs: 30_000 });
      void joining.then(() => (joinedAnswered = true));
      await vi.advanceTimersByTimeAsync(7_000 / SCALE - 1);
      expect(joinedAnswered).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const joined = await joining;
      expect(joined.coalesced).toBe(true);
      expect(joined.ok).toBe(true);
      expect(joined.elapsedMs).toBe(7_000);
      expect(h.dispatches).toHaveLength(1);
      expect(h.pendingDeadlines).toBe(0);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("clamps timeoutMs into the supported range", () => {
    expect(clampSyncNowTimeout(undefined)).toBe(20_000);
    expect(clampSyncNowTimeout(5)).toBe(1_000);
    expect(clampSyncNowTimeout(10_000_000)).toBe(60_000);
    expect(clampSyncNowTimeout(Number.NaN)).toBe(20_000);
    expect(clampSyncNowTimeout(7_500.9)).toBe(7_500);
  });

  it("gives up a never-completing sync at the flight cap", async () => {
    const h = harness([GMAIL]);
    const co = new SyncNowCoordinator(h.ports, { flightCapMs: 3_000 });
    const res = await co.syncNow({ sourceIds: [GMAIL.id], timeoutMs: 60_000 });
    expect(res.sources[0]!.outcome).toBe("error");
    expect(res.sources[0]!.message).toMatch(/no completion/);
  });

  it("reports unknown ids alongside known ones", async () => {
    const h = harness([GMAIL], { autoCompleteMs: 200 });
    const co = new SyncNowCoordinator(h.ports);
    const res = await co.syncNow({ sourceIds: [GMAIL.id, "nope:1"] });
    expect(res.unknown).toEqual(["nope:1"]);
    expect(res.sourceIds).toEqual([GMAIL.id]);
    expect(res.ok).toBe(true);
  });

  it("rejects when nothing resolves", async () => {
    const co = new SyncNowCoordinator(harness([GMAIL]).ports);
    await expect(co.syncNow({ sourceIds: ["nope:1"] })).rejects.toBeInstanceOf(
      SyncNowUnknownSourceError,
    );
    await expect(co.syncNow({ sourceType: "imessage" })).rejects.toBeInstanceOf(
      SyncNowUnknownSourceError,
    );
  });

  it("rejects an empty request", async () => {
    const co = new SyncNowCoordinator(harness([GMAIL]).ports);
    await expect(co.syncNow({})).rejects.toBeInstanceOf(SyncNowBadRequestError);
    await expect(co.syncNow({ sourceIds: [] })).rejects.toBeInstanceOf(SyncNowBadRequestError);
  });

  it("does not dispatch to a paused source", async () => {
    const h = harness([SLACK]);
    const co = new SyncNowCoordinator(h.ports);
    const res = await co.syncNow({ sourceIds: [SLACK.id] });
    expect(res.sources[0]!.outcome).toBe("paused");
    expect(res.ok).toBe(false);
    expect(h.dispatches).toEqual([]);
  });

  it("reports a dispatch failure and lets the next caller retry at once", async () => {
    const failing = harness([GMAIL], { dispatchError: "device offline" });
    const co = new SyncNowCoordinator(failing.ports);
    const res = await co.syncNow({ sourceIds: [GMAIL.id] });
    expect(res.sources[0]).toMatchObject({ outcome: "dispatch-failed", message: "device offline" });
    await co.syncNow({ sourceIds: [GMAIL.id] });
    expect(failing.dispatches).toHaveLength(2);
  });

  it("fails at once when no device started or was running a sync", async () => {
    const h = harness([GMAIL]);
    h.ports.dispatch = async (id) => {
      h.dispatches.push(id);
      return { ok: true, triggered: 0, skipped: 0, disabled: 0 };
    };
    const co = new SyncNowCoordinator(h.ports, { flightCapMs: 90_000 });
    const res = await co.syncNow({ sourceIds: [GMAIL.id], timeoutMs: 60_000 });
    expect(res.sources[0]!.outcome).toBe("dispatch-failed");
    expect(res.elapsedMs).toBeLessThan(5_000);
    await co.syncNow({ sourceIds: [GMAIL.id] });
    expect(h.dispatches).toHaveLength(2);
  });

  it("reports a source paused on its device as paused without waiting", async () => {
    const h = harness([GMAIL]);
    h.ports.dispatch = async () => ({ ok: true, triggered: 0, skipped: 0, disabled: 1 });
    const co = new SyncNowCoordinator(h.ports);
    const res = await co.syncNow({ sourceIds: [GMAIL.id], timeoutMs: 60_000 });
    expect(res.sources[0]).toMatchObject({ outcome: "paused" });
    expect(res.elapsedMs).toBeLessThan(5_000);
  });

  it("triggers once more after a sync that was already running, and reports that run", async () => {
    const h = harness([GMAIL]);
    const finishedAt: string[] = [];
    h.begin(GMAIL.id);
    h.ports.dispatch = async (id) => {
      h.dispatches.push(id);
      if (h.dispatches.length === 1) {
        // The running sync ends on its own, and the collector kept it.
        setTimeout(() => {
          h.finish(id);
          finishedAt.push(h.status.get(id)!.lastSyncAt!);
        }, 5);
        return { ok: true, triggered: 0, skipped: 1, disabled: 0 };
      }
      h.begin(id);
      setTimeout(() => {
        h.finish(id);
        finishedAt.push(h.status.get(id)!.lastSyncAt!);
      }, 10);
      return STARTED;
    };
    const co = new SyncNowCoordinator(h.ports);
    const res = await co.syncNow({ sourceIds: [GMAIL.id] });
    expect(h.dispatches).toHaveLength(2);
    expect(res.sources[0]).toMatchObject({ outcome: "synced", syncedAt: finishedAt[1] });
  });

  it("accepts the run a second trigger finds running, since it began after the first ended", async () => {
    const h = harness([GMAIL]);
    h.begin(GMAIL.id);
    h.ports.dispatch = async (id) => {
      h.dispatches.push(id);
      setTimeout(() => h.finish(id), 5);
      return { ok: true, triggered: 0, skipped: 1, disabled: 0 };
    };
    const co = new SyncNowCoordinator(h.ports);
    const res = await co.syncNow({ sourceIds: [GMAIL.id] });
    expect(h.dispatches).toHaveLength(2);
    expect(res.sources[0]!.outcome).toBe("synced");
  });

  it("surfaces a source error raised by the sync", async () => {
    const h = harness([GMAIL]);
    const co = new SyncNowCoordinator(h.ports);
    h.ports.dispatch = async (id) => {
      h.dispatches.push(id);
      h.begin(id);
      setTimeout(
        () =>
          h.status.set(id, {
            state: "needs-auth",
            lastSyncAt: h.status.get(id)!.lastSyncAt,
            erroredAt: new Date().toISOString(),
            errorMessage: "token revoked",
          }),
        5,
      );
      return STARTED;
    };
    const res = await co.syncNow({ sourceIds: [GMAIL.id] });
    expect(res.sources[0]).toMatchObject({ outcome: "needs-auth", message: "token revoked" });
    expect(res.ok).toBe(false);
  });

  it.each<DisplaySyncState>(["unavailable", "permission-degraded", "background-access-missing"])(
    "reports a sync that ends %s as that state, not as synced",
    async (state) => {
      const h = harness([GMAIL]);
      h.ports.dispatch = async (id) => {
        h.begin(id);
        setTimeout(
          () =>
            h.status.set(id, {
              state,
              lastSyncAt: new Date(Date.now() * SCALE).toISOString(),
              erroredAt: new Date(Date.now() * SCALE).toISOString(),
              errorMessage: "capability missing",
            }),
          5,
        );
        return STARTED;
      };
      const res = await new SyncNowCoordinator(h.ports).syncNow({ sourceIds: [GMAIL.id] });
      expect(res.sources[0]).toMatchObject({ outcome: state, message: "capability missing" });
      expect(res.ok).toBe(false);
    },
  );

  it("does not take the previous run's error for this one", async () => {
    const h = harness([GMAIL]);
    const old = new Date(Date.now() * SCALE - 60_000).toISOString();
    h.status.set(GMAIL.id, { state: "error", lastSyncAt: old, erroredAt: old, errorMessage: "x" });
    h.ports.dispatch = async (id) => {
      setTimeout(() => h.finish(id), 20);
      return STARTED;
    };
    const res = await new SyncNowCoordinator(h.ports).syncNow({ sourceIds: [GMAIL.id] });
    expect(res.sources[0]!.outcome).toBe("synced");
  });

  it("treats a source with no registered status as pending until it reports", async () => {
    const h = harness([GMAIL]);
    h.status.delete(GMAIL.id);
    h.ports.dispatch = async (id) => {
      setTimeout(() => h.finish(id), 20);
      return STARTED;
    };
    const co = new SyncNowCoordinator(h.ports);
    const res = await co.syncNow({ sourceIds: [GMAIL.id] });
    expect(res.ok).toBe(true);
  });
});
