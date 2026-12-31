// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { refusal } from "../../testing/library-stub.js";
import { pass, stopClock } from "../../testing/timers.js";
import { joined, settingsTests } from "../../testing/settings.js";
import {
  gibibytes,
  quotaBytes,
  retentionBars,
  retentionPreview,
  sourceBytes,
  storageSnapshot,
} from "./storage-model.js";

const tests = settingsTests();

const monthsAgo = (months: number): string => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 15))
    .toISOString()
    .slice(0, 7);
};

const answer = (more: Record<string, unknown> = {}) => ({
  physical: { totalBytes: 10_000 },
  logical: {
    sources: [
      {
        sourceId: "maildir:post",
        payloadBytes: 4000,
        months: [
          { month: monthsAgo(8), payloadBytes: 3000, trimmableDocuments: 3 },
          { month: monthsAgo(0), payloadBytes: 1000, trimmableDocuments: 1 },
        ],
      },
    ],
  },
  index: { lexicalBytes: 0, sources: [] },
  pressure: {
    state: "normal",
    reasons: [],
    usageBytes: 10_000,
    volumes: [{ totalBytes: 4_000_000_000_000, availableBytes: 1_000_000_000_000 }],
    policy: { maxDiskUsedPercent: 95, minFreeBytes: 500_000_000 },
  },
  policy: { maxBytes: null },
  retention: [],
  trimJobs: [],
  cleanupJobs: [],
  ...more,
});

const source = {
  id: "maildir:post",
  type: "maildir",
  accountId: "post",
  enabled: true,
  deviceId: "device-1",
};

function withStorage(first = answer()) {
  const now = { value: first };
  tests.library
    .on("GET", "/admin/storage", () => now.value)
    .on("GET", "/admin/sources", { items: [source] });
  return now;
}

describe("what a history rule removes", () => {
  const now = new Date("2026-06-20T12:00:00Z");
  const snapshot = (months: unknown[], index: unknown = { lexicalBytes: 0, sources: [] }) => {
    const payloadBytes = (months as { payloadBytes: number }[]).reduce(
      (sum, month) => sum + month.payloadBytes,
      0,
    );
    return storageSnapshot.parse(
      answer({ logical: { sources: [{ sourceId: "a:1", payloadBytes, months }] }, index }),
    );
  };

  it("separates what stays, what goes, and the month where the limit falls", () => {
    const preview = retentionPreview(
      snapshot([
        { month: "2026-02", payloadBytes: 10, trimmableDocuments: 1 },
        { month: "2026-05", payloadBytes: 20, trimmableDocuments: 1 },
        { month: "2026-06", payloadBytes: 30, trimmableDocuments: 1 },
        { month: null, payloadBytes: 5, trimmableDocuments: 1 },
      ]),
      "a:1",
      30,
      now,
    )!;
    expect(preview).toMatchObject({ removable: 10, uncertain: 25, kept: 30, partial: false });
    expect(preview.months.map(({ outcome }) => outcome)).toEqual([
      "removable",
      "uncertain",
      "kept",
    ]);
  });

  it("keeps a month in which nothing may be removed", () => {
    const months = [{ month: "2026-01", payloadBytes: 10, trimmableDocuments: 0 }];
    expect(retentionPreview(snapshot(months), "a:1", 30, now)).toMatchObject({
      kept: 10,
      removable: 0,
    });
  });

  it("adds the source’s part of the shared search index", () => {
    const index = {
      lexicalBytes: 100,
      sources: [
        { sourceId: "a:1", month: "2026-01", textBytes: 10, embeddingBytes: 5 },
        { sourceId: "b:1", month: "2026-01", textBytes: 30, embeddingBytes: 0 },
      ],
    };
    const months = [{ month: "2026-01", payloadBytes: 10, trimmableDocuments: 1 }];
    expect(retentionPreview(snapshot(months, index), "a:1", 30, now)!.removable).toBe(50);
    expect(sourceBytes(snapshot(months, index))!.get("a:1")).toBe(50);
  });

  it("gives no estimate from sizes that don’t add up", () => {
    const wrong = snapshot([{ month: "2026-01", payloadBytes: 10 }]);
    wrong.logical!.sources[0]!.payloadBytes = 11;
    expect(retentionPreview(wrong, "a:1", 30, now)).toBeUndefined();
    expect(retentionPreview(wrong, "missing:1", 30, now)).toBeUndefined();
  });

  it("draws empty months, and years when the history is long", () => {
    const month = (key: string) => ({ month: key, bytes: 1, outcome: "removable" as const });
    expect(retentionBars([month("2025-11"), month("2026-02")])).toEqual([
      { period: "2025-11", bytes: 1, removed: 1 },
      { period: "2025-12", bytes: 0, removed: 0 },
      { period: "2026-01", bytes: 0, removed: 0 },
      { period: "2026-02", bytes: 1, removed: 1 },
    ]);
    const long = retentionBars([month("2012-03"), month("2012-09"), month("2026-02")]);
    expect(long).toHaveLength(15);
    expect(long[0]).toEqual({ period: "2012", bytes: 2, removed: 2 });
  });

  it("reads a size as the owner types it", () => {
    expect(quotaBytes("1.5")).toBe(1.5 * 1024 ** 3);
    expect(quotaBytes("1,5")).toBe(1.5 * 1024 ** 3);
    expect(gibibytes(1.5 * 1024 ** 3)).toBe("1.5");
    expect(gibibytes(8000)).not.toBe("0");
    for (const text of ["", "0", "-1", "lots"]) expect(quotaBytes(text)).toBeUndefined();
  });
});

describe("the storage section", () => {
  it("draws what uses space, and says that there is room", async () => {
    withStorage();
    const { ui } = await tests.open("storage");
    const segments = ui.get("storage-picture").props.segments as { id: string; value: number }[];
    expect(segments.map(({ id, value }) => [id, value])).toEqual([
      ["maildir:post", 4000],
      ["everything-else", 6000],
    ]);
    expect(ui.get("storage-status").props).toMatchObject({
      kind: "ready",
      message: "Using 9.8 KiB. 931.3 GiB free on the disk of this computer.",
    });
    expect(ui.find("storage-elsewhere")).toBeUndefined();
  });

  it("names the largest sources and puts the rest in one part", async () => {
    const accounts = ["post", "archive", "studio", "club", "school", "travel", "old", "spare"];
    const largest = accounts.map((id, index) => ({
      sourceId: `maildir:${id}`,
      payloadBytes: 1000 - index * 100,
      months: [],
    }));
    withStorage(answer({ logical: { sources: largest } }));
    tests.library.on("GET", "/admin/sources", {
      items: accounts.map((id) => ({ ...source, id: `maildir:${id}`, accountId: id })),
    });
    const { ui } = await tests.open("storage");
    const segments = ui.get("storage-picture").props.segments as { id: string; value: number }[];
    expect(segments.map(({ id, value }) => [id, value])).toEqual([
      ...largest.slice(0, 6).map(({ sourceId, payloadBytes }) => [sourceId, payloadBytes]),
      ["other-sources", 700],
      ["everything-else", 4800],
    ]);
  });

  it("says clearly that the disk is another computer’s", async () => {
    withStorage();
    const { ui } = await tests.open("storage", joined);
    expect(ui.get("storage-elsewhere").props.text).toContain("not the one in this computer");
    expect(ui.get("storage-disk-1").props.text).toBe("Disk of Studio: 931.3 GiB free of 3.6 TiB");
  });

  it("says why collection is paused and what to do", async () => {
    withStorage(
      answer({
        pressure: { state: "blocked", reasons: ["quota"], usageBytes: 10_000 },
        policy: { maxBytes: 8000 },
      }),
    );
    const { ui } = await tests.open("storage");
    expect(ui.get("storage-status").props).toMatchObject({
      kind: "failed",
      message:
        "Search still works. Using 9.8 KiB of your 7.8 KiB limit. Raise the size limit or remove older history below.",
    });
  });

  it("warns while space runs low, and claims nothing it can’t tell", async () => {
    const now = withStorage(
      answer({
        pressure: { state: "warning", reasons: ["quota"], usageBytes: 18 * 1024 ** 3 },
        policy: { maxBytes: 20 * 1024 ** 3 },
      }),
    );
    const low = await tests.open("storage");
    expect(low.ui.get("storage-status").props).toMatchObject({
      kind: "attention",
      title: "Storage is running low",
    });
    expect(low.ui.get("storage-status").props.message).toContain(
      "Using 18 GiB of your 20 GiB limit",
    );
    now.value = answer({ pressure: { state: "unknown", reasons: [] } });
    const unknown = await tests.open("storage");
    expect(unknown.ui.get("storage-status").props).toMatchObject({
      kind: "working",
      title: "Measuring storage…",
    });
  });

  it("saves a size limit, and takes it away at once", async () => {
    const now = withStorage();
    tests.library.on("PATCH", "/admin/storage/policy", ({ body }: { body: unknown }) => {
      now.value = answer({ policy: body });
      return now.value;
    });
    const { ui } = await tests.open("storage");
    await ui.act("storage-limit", "select", "limit");
    await ui.act("storage-limit-size", "change", "nothing");
    expect(ui.get("storage-limit-size").props.error).toBeDefined();
    expect(ui.get("storage-save-limit").props.disabled).toBe(true);
    await ui.act("storage-limit-size", "change", "20");
    await ui.act("storage-save-limit");
    await ui.act("storage-limit", "select", "none");
    expect(tests.library.to("PATCH", "/admin/storage/policy").map(({ body }) => body)).toEqual([
      { maxBytes: 20 * 1024 ** 3 },
      { maxBytes: null },
    ]);
  });

  it("keeps the last choice about the limit made while the previous one is being saved", async () => {
    const now = withStorage();
    const answers: (() => void)[] = [];
    tests.library.on(
      "PATCH",
      "/admin/storage/policy",
      ({ body }: { body: unknown }) =>
        new Promise((resolve) =>
          answers.push(() => {
            now.value = answer({ policy: body });
            resolve(now.value);
          }),
        ),
    );
    const saved = () =>
      tests.library.to("PATCH", "/admin/storage/policy").map(({ body }) => body as unknown);
    const { ui } = await tests.open("storage");
    await ui.act("storage-limit", "select", "limit");
    await ui.act("storage-limit-size", "change", "20");
    await ui.act("storage-save-limit");
    await ui.act("storage-limit", "select", "none");
    expect(ui.get("storage-limit").props.selected).toBe("none");
    expect(saved()).toEqual([{ maxBytes: 20 * 1024 ** 3 }]);
    answers.shift()!();
    await ui.settle();
    expect(ui.get("storage-limit").props.selected).toBe("none");
    expect(saved()).toEqual([{ maxBytes: 20 * 1024 ** 3 }, { maxBytes: null }]);

    await ui.act("storage-limit", "select", "limit");
    answers.shift()!();
    await ui.settle();
    expect(ui.get("storage-limit").props.selected).toBe("limit");
    expect(ui.get("storage-limit-size").props.value).toBe("20");
    expect(ui.get("storage-save-limit").props.disabled).toBe(false);
    expect(saved()).toHaveLength(2);
  });

  it("shows what a rule removes before it is saved, then asks", async () => {
    const now = withStorage();
    tests.library.on("PATCH", "/admin/storage/retention", ({ body }: { body: unknown }) => {
      now.value = answer({ retention: [body] });
      return now.value;
    });
    const { ui } = await tests.open("storage");
    await ui.act("storage-retention-maildir:post", "change", "90");
    expect(ui.get("storage-retention-summary").props.text).toContain("2.9 KiB");
    const bars = ui.get("storage-retention-months").props.bars as { removed: number }[];
    expect(bars[0]!.removed).toBe(3000);
    expect(bars.at(-1)!.removed).toBe(0);
    expect(tests.library.to("PATCH", "/admin/storage/retention")).toEqual([]);
    await ui.act("storage-review-retention");
    await ui.act("storage-confirm-retention", "choose", "confirm");
    expect(tests.library.to("PATCH", "/admin/storage/retention")[0]!.body).toEqual({
      sourceId: "maildir:post",
      maxAgeDays: 90,
    });
    expect(ui.find("storage-retention-preview")).toBeUndefined();
    await ui.act("storage-retention-maildir:post", "change", "null");
    expect(ui.get("storage-review-retention").props.title).toMatch(/^Keep/);
  });

  it("says so when a rule has nothing to remove yet", async () => {
    const months = [{ month: monthsAgo(0), payloadBytes: 1000, trimmableDocuments: 1 }];
    withStorage(
      answer({ logical: { sources: [{ sourceId: "maildir:post", payloadBytes: 1000, months }] } }),
    );
    const { ui } = await tests.open("storage");
    await ui.act("storage-retention-maildir:post", "change", "90");
    expect(ui.get("storage-retention-summary").props.text).toMatch(/^Nothing here is known/);
  });

  it("shows the limit off while that is saved, and on again when it could not be", async () => {
    const now = withStorage();
    now.value = answer({ policy: { maxBytes: 20 * 1024 ** 3 } });
    let refuse: () => void = () => {};
    tests.library.on(
      "PATCH",
      "/admin/storage/policy",
      () => new Promise((_, reject) => (refuse = () => reject(refusal(500)))),
    );
    const { ui } = await tests.open("storage");
    expect(ui.get("storage-limit").props.selected).toBe("limit");
    await ui.act("storage-limit", "select", "none");
    expect(ui.get("storage-limit").props.selected).toBe("none");
    refuse();
    await ui.settle();
    expect(ui.get("storage-limit").props.selected).toBe("limit");
    expect(ui.get("settings-problem").props.title).toContain("couldn’t save the limit");
  });

  it("does not save over a rule that changed on another device", async () => {
    const now = withStorage();
    tests.library
      .on("PATCH", "/admin/storage/policy", () => now.value)
      .on("PATCH", "/admin/storage/retention", {});
    const { ui } = await tests.open("storage");
    await ui.act("storage-retention-maildir:post", "change", "90");
    now.value = answer({ retention: [{ sourceId: "maildir:post", maxAgeDays: 30 }] });
    await ui.act("storage-limit", "select", "limit");
    await ui.act("storage-limit-size", "change", "20");
    await ui.act("storage-save-limit");
    expect(ui.get("storage-retention-changed")).toBeDefined();
    expect(ui.get("storage-review-retention").props.disabled).toBe(true);
  });

  it("removes older history from the chosen day, keeping the newest backup, and can stop", async () => {
    const now = withStorage();
    tests.library
      .on("POST", "/admin/storage/cleanup/jobs", () => {
        now.value = answer({
          cleanupJobs: [{ id: "job-1", target: "backups", state: "running", removed: 1 }],
        });
      })
      .on("POST", "/admin/storage/cleanup/jobs/job-1/cancel", () => {
        now.value = answer({
          cleanupJobs: [{ id: "job-1", target: "backups", state: "cancelled", removed: 1 }],
        });
      });
    const { ui } = await tests.open("storage");
    await ui.act("storage-cleanup-before", "change", "2999-01-01");
    expect(ui.get("storage-review-cleanup").props.disabled).toBe(true);
    await ui.act("storage-cleanup-before", "change", "2026-01-02");
    await ui.act("storage-review-cleanup");
    await ui.act("storage-confirm-cleanup", "choose", "confirm");
    expect(tests.library.to("POST", "/admin/storage/cleanup/jobs")[0]!.body).toEqual({
      target: "backups",
      before: new Date(2026, 0, 2).toISOString(),
      keepNewest: true,
    });
    await ui.act("storage-stop-job-1");
    expect(ui.get("storage-job-job-1").props).toMatchObject({
      title: "Backups",
      status: { label: "Stopped" },
    });
  });

  it("says when sizes can’t be read", async () => {
    tests.library.on("GET", "/admin/storage", () => {
      throw refusal(503);
    });
    const { ui } = await tests.open("storage");
    expect(ui.get("storage-status").props.kind).toBe("attention");
  });
});

describe("recordings from a backup", () => {
  const review = "/admin/recordings/restore-review";

  it("are said to be paused until the owner chose in the portal", async () => {
    stopClock();
    withStorage();
    tests.library.on("GET", review, { reviewRequired: true });
    const { ui, commands } = await tests.open("storage");
    expect(ui.get("recording-review-notice").props.title).toContain("are paused");
    await ui.act("recording-review-portal");
    expect(commands()).toContain("openPortal");
    tests.library.on("GET", review, { reviewRequired: false });
    await pass(ui, 5000);
    expect(ui.find("recording-review-notice")).toBeUndefined();
  });

  it("are not mentioned by a library that does not know of them", async () => {
    withStorage();
    tests.library.on("GET", review, () => {
      throw refusal(404);
    });
    const { ui } = await tests.open("storage");
    expect(ui.find("recording-review-notice")).toBeUndefined();
  });

  it("stay said to be paused while a later check fails", async () => {
    stopClock();
    withStorage();
    tests.library.on("GET", review, { reviewRequired: true });
    const { ui } = await tests.open("storage");
    tests.library.on("GET", review, () => {
      throw refusal(500);
    });
    await pass(ui, 5000);
    expect(ui.get("recording-review-notice").props.title).toContain("are paused");
  });
});
