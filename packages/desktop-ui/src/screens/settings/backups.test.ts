// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addAbortSignal, Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LibraryApi, type LibraryRequest } from "../../library/api.js";
import { refusal } from "../../testing/library-stub.js";
import { joined, settingsTests } from "../../testing/settings.js";
import { pass, stopClock } from "../../testing/timers.js";
import type { IncomingMessage } from "node:http";

const tests = settingsTests();
/** An archive that holds nothing: the two empty blocks that end every tar. */
const archive = Buffer.alloc(1024);
const id = "a".repeat(64);
const sealed = {
  id,
  kind: "backup",
  createdAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  bytes: 5000,
  encrypted: true,
  protection: "encrypted-payloads",
};

let folder: string;
const opens: { method: string; path: string; options: LibraryRequest }[] = [];
const { open: originalOpen } = LibraryApi.prototype;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "omnesis-backups-"));
  opens.length = 0;
});
afterEach(() => {
  LibraryApi.prototype.open = originalOpen;
  rmSync(folder, { recursive: true, force: true });
});

/** Answers downloads, which the stub library leaves out. */
function downloads(body: (options: LibraryRequest) => Readable, headers: object = {}): void {
  LibraryApi.prototype.open = function (method, path, accept, options) {
    if (!path.startsWith("/admin/artifacts/")) {
      return originalOpen.call(this, method, path, accept, options);
    }
    opens.push({ method, path, options });
    return Promise.resolve(
      Object.assign(body(options), {
        headers: { "content-type": "application/x-tar", ...headers },
      }) as unknown as IncomingMessage,
    );
  };
}

function withBackups(items: object[] = [sealed], backup: object = { running: false }) {
  const now = { items, backup, exported: { running: false } as object };
  tests.library
    .on("GET", "/admin/artifacts", () => ({ items: now.items }))
    .on("GET", "/admin/backup/status", () => now.backup)
    .on("GET", "/admin/export/status", () => now.exported);
  return now;
}

describe("the backups section", () => {
  it("makes the first backup", async () => {
    const now = withBackups([]);
    tests.library.on("POST", "/admin/backup", () => {
      now.backup = { running: true };
    });
    const { ui } = await tests.open("backups");
    expect(ui.get("backup-status").props.title).toBe("No backup yet");
    await ui.act("backup-create");
    expect(ui.get("backup-status").props.kind).toBe("working");
    expect(ui.find("backup-create")).toBeUndefined();
  });

  it("says when the last backup was made, and when one failed", async () => {
    const now = withBackups();
    const first = await tests.open("backups");
    expect(first.ui.get("backup-status").props.title).toBe("Backed up 3 hours ago");
    now.backup = { running: false, lastResult: { ok: false } };
    const second = await tests.open("backups");
    expect(second.ui.get("backup-status").props.kind).toBe("failed");
  });

  it("does not call a backup that others could read safe", async () => {
    withBackups([{ ...sealed, protection: "partial" }]);
    const readable = await tests.open("backups");
    expect(readable.ui.get("backup-status").props).toMatchObject({
      kind: "attention",
      message: "5 kB · Not fully encrypted",
    });
    withBackups();
    const { ui } = await tests.open("backups");
    expect(ui.get("backup-status").props.kind).toBe("ready");
    expect(ui.get("backup-status").props.message).toBe("5 kB · Encrypted");
  });

  it("gives the date of a backup from a clock that is ahead, not an age", async () => {
    withBackups([{ ...sealed, createdAt: new Date(Date.now() + 86_400_000).toISOString() }]);
    const { ui } = await tests.open("backups");
    expect(ui.get("backup-status").props.title).toContain("Backup dated");
    expect(ui.get("backup-status").props.kind).toBe("attention");
  });

  it("says when the backup didn’t start", async () => {
    withBackups();
    tests.library.on("POST", "/admin/backup", () => {
      throw refusal(507);
    });
    const { ui } = await tests.open("backups");
    await ui.act("backup-create");
    expect(ui.find("settings-problem")).toBeUndefined();
    expect(ui.get("backup-status").props).toMatchObject({
      kind: "failed",
      title: "The backup didn’t start",
      message: expect.stringContaining("Your last backup is still there."),
    });
  });

  it("forgets a backup that didn’t start once a later one is there", async () => {
    stopClock();
    withBackups();
    tests.library.on("POST", "/admin/backup", () => {
      throw refusal(507);
    });
    const { ui } = await tests.open("backups");
    await ui.act("backup-create");
    expect(ui.get("backup-status").props.kind).toBe("failed");
    withBackups([{ ...sealed, id: "later" }]);
    await pass(ui, 60_000);
    expect(ui.get("backup-status").props.kind).not.toBe("failed");
  });

  it("explains how to move a library, only where it is kept", async () => {
    withBackups();
    const { ui } = await tests.open("backups");
    await ui.act("backup-move");
    expect(ui.page.props.title).toBe("Move a library to another computer");
    expect(ui.text()).toContain("On the new computer");
    const elsewhere = await tests.open("backups", joined);
    expect(elsewhere.ui.find("backup-move")).toBeUndefined();
  });

  it("names the computer that keeps the backups", async () => {
    withBackups();
    const { ui } = await tests.open("backups", joined);
    expect(ui.text()).toContain("These are kept on Studio");
  });
});

describe("saving a copy", () => {
  const save = async (choice = "copy", state = joined) => {
    const harness = await tests.open("backups", state);
    harness.ui.results.set("saveFile", [join(folder, "copy.tar")]);
    // The copy writes to disk, which takes as long as the disk does, so the checks wait for the
    // work the owner started rather than for a while.
    const started = vi.spyOn(harness.app, "run");
    const name = `backup-actions-${id}`;
    await (harness.ui.get(name).kind === "button"
      ? harness.ui.act(name)
      : harness.ui.act(name, "choose", choice));
    /** Waits until every piece of work the owner started since has finished, then for the window. */
    const finished = async (): Promise<void> => {
      await Promise.allSettled(started.mock.calls.map(([work]) => work));
      await harness.ui.settle();
    };
    return { ...harness, finished };
  };

  it("writes the whole file where the owner chose, readable by nobody else", async () => {
    withBackups();
    downloads(() => Readable.from([archive.subarray(0, 700), archive.subarray(700)]), {
      "content-length": "1024",
    });
    const { ui, finished } = await save();
    await finished();
    expect(ui.find("backup-copy-saved")).toBeDefined();
    expect(opens.map(({ method, path }) => [method, path])).toEqual([
      ["GET", `/admin/artifacts/${id}/download`],
    ]);
    expect(readFileSync(join(folder, "copy.tar"))).toEqual(archive);
    if (process.platform !== "win32") {
      expect(statSync(join(folder, "copy.tar")).mode & 0o077).toBe(0);
    }
    await ui.act("backup-copy-show");
    expect(ui.calls).toContainEqual({
      method: "openPath",
      params: { path: join(folder, "copy.tar") },
    });
  });

  it("leaves nothing behind when the copy breaks off, and keeps what was there", async () => {
    withBackups();
    writeFileSync(join(folder, "copy.tar"), "older");
    downloads(() => Readable.from([archive]), { "content-length": "2048" });
    const { ui, finished } = await save();
    await finished();
    expect(ui.find("settings-problem")).toBeDefined();
    expect(readdirSync(folder)).toEqual(["copy.tar"]);
    expect(readFileSync(join(folder, "copy.tar"), "utf8")).toBe("older");
    expect(ui.find("backup-copy-saved")).toBeUndefined();
  });

  it.each([
    ["ENOSPC", "The copy wasn’t saved. There isn’t enough free space there."],
    ["EACCES", "The copy wasn’t saved. Omnesis isn’t allowed to write to that place."],
    ["ENOENT", "The copy wasn’t saved. That place isn’t there any more."],
    ["ECONNRESET", "The copy wasn’t saved. Try again."],
  ])("says why a copy failed with %s", async (code, title) => {
    withBackups();
    downloads(
      () =>
        new Readable({
          read() {
            this.destroy(Object.assign(new Error("fictional"), { code }));
          },
        }),
    );
    const { ui, finished } = await save();
    await finished();
    expect(ui.get("settings-problem").props.title).toContain(title);
  });

  it("stops when the owner cancels, without calling it a failure", async () => {
    withBackups();
    downloads(({ signal }) => {
      const endless = new Readable({ read() {} });
      endless.push("abc");
      return addAbortSignal(signal!, endless);
    });
    const { ui, finished } = await save();
    await ui.act("backup-copy-cancel");
    await finished();
    expect(ui.find("backup-copying")).toBeUndefined();
    expect(readdirSync(folder)).toEqual([]);
    expect(ui.find("settings-problem")).toBeUndefined();
  });

  it("warns before saving a file others could read", async () => {
    withBackups([{ ...sealed, protection: "none" }]);
    downloads(() => Readable.from([archive]));
    const { ui } = await save();
    expect(ui.get("backup-readable-confirm").props.title).toContain("isn’t fully encrypted");
    await ui.act("backup-readable-confirm", "choose", "cancel");
    expect(opens).toEqual([]);
  });

  it("saves a readable export only with the owner’s agreement", async () => {
    withBackups([{ ...sealed, kind: "export", format: "json" }]);
    downloads(() => Readable.from([archive]));
    const { ui, finished } = await save("readable");
    await ui.act("backup-readable-confirm", "choose", "confirm");
    await finished();
    expect(ui.find("backup-copy-saved")).toBeDefined();
    expect(opens[0]).toMatchObject({
      method: "POST",
      path: `/admin/artifacts/${id}/readable-download`,
      options: { body: { acknowledgeUnencryptedCopy: true } },
    });
  });

  it("offers no copy of a file whose details are damaged", async () => {
    withBackups([{ ...sealed, id: "../elsewhere" }]);
    const { ui } = await tests.open("backups");
    expect(ui.find("backup-actions-../elsewhere")).toBeUndefined();
    expect(ui.get("backup-status").props.kind).toBe("attention");
  });
});

describe("exporting", () => {
  it("creates the chosen format and says when it is ready", async () => {
    const now = withBackups([]);
    tests.library.on("POST", "/admin/export", () => {
      now.exported = { running: false, lastResult: { ok: true, exportId: "export-1" } };
      return { exportId: "export-1" };
    });
    const { ui } = await tests.open("backups");
    await ui.act("backup-export");
    await ui.act("export-format", "change", "csv");
    await ui.act("export-create");
    expect(tests.library.to("POST", "/admin/export")[0]!.body).toEqual({ format: "csv" });
    expect(ui.get("export-status").props.title).toBe("Your export is ready");
    await ui.act("export-show");
    expect(ui.get("settings-tabs")).toBeDefined();
  });
});

describe("recovery copies", () => {
  const first = "5b0d8c1e-6f0a-4f43-9a51-0f7c1c1f2a10";
  const second = "6c1e9d2f-7a1b-4a54-8b62-1a8d2d2a3b21";
  const operation = "7d2fae30-8b2c-4b65-9c73-2b9e3e3b4c32";
  const copy = (copyId: string, more: object = {}) => ({
    id: copyId,
    purpose: "update",
    oldVersion: "1.2.0",
    registeredAt: "2026-05-01T10:00:00.000Z",
    bytes: 1_000_000,
    pinned: false,
    order: 1,
    disposition: "redundant-snapshot",
    canReview: true,
    ...more,
  });
  const list = (items: object[], more: object = {}) => ({
    kind: "desktopRecoveryCopies",
    limit: 8,
    items,
    partialCopies: [],
    pending: null,
    unregisteredCopies: 0,
    ...more,
  });
  const openCopies = async (answer: () => unknown) => {
    withBackups();
    const harness = await tests.open("backups");
    harness.lifecycle.answers.set("recoveryCopies", answer);
    await harness.ui.act("backup-recovery-copies");
    return harness;
  };

  it("removes a copy only after it was checked and the owner agreed", async () => {
    let items = [copy(first), copy(second, { disposition: "latest", canReview: false })];
    const { ui, lifecycle } = await openCopies(() => list(items));
    expect(ui.find(`review-recovery-${second}`)).toBeUndefined();
    lifecycle.answers.set("recoveryCopyPreview", () => ({
      kind: "desktopRecoveryCleanup",
      phase: "preview",
      id: first,
      confirmationId: "b".repeat(64),
      bytes: 1_000_000,
      mode: "redundant-snapshot",
      message: "",
      selected: copy(first),
      keeper: copy(second),
    }));
    lifecycle.answers.set("recoveryCopyRemove", () => {
      items = items.slice(1);
      return {
        kind: "desktopRecoveryCleanup",
        phase: "removed",
        id: first,
        operationId: operation,
        bytes: 1_000_000,
      };
    });
    await ui.act(`review-recovery-${first}`);
    expect(lifecycle.requests.map(({ command }) => command)).not.toContain("recoveryCopyRemove");
    expect(ui.get("confirm-remove-recovery-copy").props.disabled).toBe(true);
    await ui.act("recovery-copy-understood", "change", true);
    await ui.act("confirm-remove-recovery-copy");
    expect(ui.page.props.title).toBe("Recovery copies");
    expect(lifecycle.requests).toContainEqual({
      command: "recoveryCopyRemove",
      params: { id: first, confirmationId: "b".repeat(64), incompleteStaging: false },
    });
    expect(ui.get("recovery-copy-notice")).toBeDefined();
    expect(ui.find(`recovery-copy-${first}`)).toBeUndefined();
  });

  it("says that a copy is being checked", async () => {
    const { ui, lifecycle } = await openCopies(() => list([copy(first)]));
    lifecycle.answers.set("recoveryCopyPreview", () => new Promise(() => {}));
    await ui.act(`review-recovery-${first}`);
    expect(ui.get("recovery-copy-working").props.label).toBe("Checking the copy");
    expect(ui.find("confirm-remove-recovery-copy")).toBeUndefined();
  });

  it("removes nothing when a different copy was checked", async () => {
    const { ui, lifecycle } = await openCopies(() => list([copy(first)]));
    lifecycle.answers.set("recoveryCopyPreview", () => ({
      kind: "desktopRecoveryCleanup",
      phase: "preview",
      id: second,
      confirmationId: "b".repeat(64),
      mode: "redundant-snapshot",
      message: "",
    }));
    await ui.act(`review-recovery-${first}`);
    expect(ui.find("confirm-remove-recovery-copy")).toBeUndefined();
    expect(ui.get("recovery-copy-error")).toBeDefined();
  });

  it("keeps a copy the owner chose to keep", async () => {
    const { ui, lifecycle } = await openCopies(() => list([copy(first)]));
    lifecycle.answers.set("recoveryCopyPin", () =>
      list([copy(first, { pinned: true, disposition: "pinned" })]),
    );
    await ui.act(`keep-recovery-${first}`, "change", true);
    expect(ui.find(`review-recovery-${first}`)).toBeUndefined();
  });

  it("finishes or cancels a removal that was interrupted", async () => {
    let pending: object | null = {
      id: operation,
      phase: "planned",
      canCancel: true,
      snapshotId: first,
      staging: false,
      mode: "last-copy-old-epoch",
      keeperId: null,
    };
    const { ui, lifecycle } = await openCopies(() => list([copy(first)], { pending }));
    expect(ui.get(`review-recovery-${first}`).props.disabled).toBe(true);
    expect(ui.get("retry-recovery-cleanup")).toBeDefined();
    lifecycle.answers.set("recoveryCopyCancel", () => {
      pending = null;
      return list([copy(first)]);
    });
    await ui.act("cancel-pending-recovery-cleanup");
    expect(lifecycle.requests).toContainEqual({
      command: "recoveryCopyCancel",
      params: { operationId: operation },
    });
    expect(ui.find("recovery-pending")).toBeUndefined();
    expect(ui.get("recovery-copy-notice").props.title).toBe("The recovery copy was kept.");
  });

  it("keeps an interrupted removal in view when finishing it fails", async () => {
    const pending = {
      id: operation,
      phase: "deleting",
      canCancel: false,
      snapshotId: first,
      staging: false,
      mode: "redundant-snapshot",
    };
    const { ui, lifecycle } = await openCopies(() => list([copy(first)], { pending }));
    expect(ui.get("recovery-copies-count").props.text).toBe("Recorded copies: 1 of 8");
    lifecycle.answers.set("recoveryCopyRetry", () => {
      throw new Error("busy");
    });
    await ui.act("retry-recovery-cleanup");
    await ui.act("recovery-pending-confirm", "choose", "confirm");
    expect(ui.get("recovery-copy-error").props.title).toBe("The copy wasn’t completely removed.");
    expect(ui.get("recovery-pending").props.title).toBe("A removal needs to finish");
  });

  it("offers nothing from a list it can’t read", async () => {
    const { ui } = await openCopies(() => ({ kind: "something-else" }));
    expect(ui.get("recovery-copies-stale")).toBeDefined();
  });
});
