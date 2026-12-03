// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createGmailSource, createMockGmail, makeGmailMessage } from "./testing/mock-google.js";
import type { GmailSyncCursor } from "./gmail.js";
import googleProvider from "./index.js";

const paths: string[] = [];
beforeEach(() => {
  vi.stubEnv("OMNESIS_SECRET_STORE", "file");
  vi.stubEnv("OMNESIS_KEYRING_PASSPHRASE_FILE", undefined);
  vi.stubEnv("CREDENTIALS_DIRECTORY", undefined);
});
afterEach(async () => {
  await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  vi.unstubAllEnvs();
});

function mailbox() {
  const gmail = createMockGmail();
  let messageId = "message-original";
  let listed = true;
  gmail.users.drafts.list.mockImplementation(async () => ({
    data: {
      drafts: listed ? [{ id: "draft-stable", message: { id: messageId } }] : [],
    },
  }));
  gmail.users.drafts.get.mockImplementation(async () => ({
    data: {
      message: { ...makeGmailMessage(messageId), labelIds: ["DRAFT"] },
    },
  }));
  gmail.users.messages.get.mockRejectedValue(Object.assign(new Error("missing"), { code: 404 }));
  return {
    gmail,
    edit: () => {
      messageId = "message-edited";
    },
    remove: () => {
      listed = false;
    },
  };
}

const releasedCursor = (): GmailSyncCursor => ({
  phase: "incremental",
  historyId: "released-settled",
});

test("released drafts keep their raw document identity through edits, restart and history tombstones", async () => {
  const box = mailbox();
  const first = await createGmailSource(box.gmail).sync(releasedCursor());
  expect(first.documents.map((doc) => doc.externalId)).toEqual(["message-original"]);
  expect(first.deletedExternalIds).not.toContain("message-original");
  box.edit();
  box.gmail.users.history.list.mockResolvedValue({
    data: {
      historyId: "next",
      history: [{ messagesDeleted: [{ message: { id: "message-original" } }] }],
    },
  });
  const updated = await createGmailSource(box.gmail).sync(first.cursor);
  expect(updated.documents.map((doc) => doc.externalId)).toEqual(["message-original"]);
  expect(updated.deletedExternalIds).not.toContain("message-original");
  const continued = await createGmailSource(box.gmail).sync(updated.cursor);
  expect(continued.documents).toEqual([]);
  expect(continued.deletedExternalIds).not.toContain("message-original");
});

test("an existing canonical cursor never switches its permanently suppressed identity", async () => {
  const box = mailbox();
  box.edit();
  const result = await createGmailSource(box.gmail).sync({
    ...releasedCursor(),
    drafts: {
      "draft-stable": "message-original",
    },
  });
  expect(result.documents.map((doc) => doc.externalId)).toEqual(["gmail-draft:draft-stable"]);
});

test("an in-place cursor reset preserves an edited draft's original identity using durable source state", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omnesis-draft-identity-"));
  paths.push(dir);
  const opts = { draftIdentityPath: join(dir, "identities.json"), configDir: dir };
  const box = mailbox();
  await createGmailSource(box.gmail, opts).sync(releasedCursor());
  if (process.platform !== "win32") {
    expect((await stat(opts.draftIdentityPath)).mode & 0o777).toBe(0o600);
  }
  box.edit();
  const reset = await createGmailSource(box.gmail, opts).sync(null);
  expect(reset.documents.map((doc) => doc.externalId)).toEqual(["message-original"]);
});

test("failed durable admission returns no page and retries the same identity after restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omnesis-draft-write-"));
  paths.push(dir);
  const blocked = join(dir, "identities.json");
  const box = mailbox();
  const read = box.gmail.users.drafts.get.getMockImplementation()!;
  box.gmail.users.drafts.get.mockImplementationOnce(async (...args: unknown[]) => {
    const value = await read(...args);
    // The read succeeded, but replacing the durable file now fails at rename.
    await mkdir(blocked);
    return value;
  });
  await expect(
    createGmailSource(box.gmail, {
      draftIdentityPath: blocked,
      configDir: dir,
    }).sync(releasedCursor()),
  ).rejects.toThrow();
  expect(box.gmail.users.drafts.get).toHaveBeenCalledOnce();
  await rm(blocked, { recursive: true });
  const retried = await createGmailSource(box.gmail, {
    draftIdentityPath: blocked,
    configDir: dir,
  }).sync(releasedCursor());
  expect(retried.documents[0]?.externalId).toBe("message-original");
});

test.each([true, false])(
  "a sent raw anchor is never overwritten or retired (draft indexing=%s)",
  async (enabled) => {
    const box = mailbox();
    const first = await createGmailSource(box.gmail).sync(releasedCursor());
    box.gmail.users.messages.get.mockResolvedValue({
      data: { id: "message-original", labelIds: ["SENT"] },
    });
    box.edit();
    const changed = await createGmailSource(box.gmail, { indexDrafts: enabled }).sync(first.cursor);
    expect(changed.documents).toEqual([]);
    expect(changed.deletedExternalIds).not.toContain("message-original");
    box.remove();
    const gone = await createGmailSource(box.gmail).sync(changed.cursor);
    expect(gone.deletedExternalIds).not.toContain("message-original");
  },
);

test("conflicting handoff identities fail closed before any page can rekey the document", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omnesis-draft-conflict-"));
  paths.push(dir);
  const opts = { draftIdentityPath: join(dir, "identities.json"), configDir: dir };
  const box = mailbox();
  await createGmailSource(box.gmail, opts).sync(releasedCursor());
  await expect(
    createGmailSource(box.gmail, opts).sync({
      ...releasedCursor(),
      draftExternalIds: {
        "draft-stable": "different-anchor",
      },
    }),
  ).rejects.toThrow("conflict");
});

test("a draft404 keeps its raw anchor while still listed, so a later revision cannot bypass suppression", async () => {
  const box = mailbox();
  const first = await createGmailSource(box.gmail).sync(releasedCursor());
  box.edit();
  box.gmail.users.drafts.get.mockRejectedValueOnce(
    Object.assign(new Error("missing"), { code: 404 }),
  );
  const vanished = await createGmailSource(box.gmail).sync(first.cursor);
  expect(vanished.deletedExternalIds).toEqual(["message-original"]);
  expect((vanished.cursor as GmailSyncCursor).drafts).toBeUndefined();
  expect((vanished.cursor as GmailSyncCursor).draftExternalIds).toEqual({
    "draft-stable": "message-original",
  });
  const returned = await createGmailSource(box.gmail).sync(vanished.cursor);
  expect(returned.documents.map((doc) => doc.externalId)).toEqual(["message-original"]);
});

test("a transient raw-anchor retirement failure retains reconciliation until it can prove deletion", async () => {
  const box = mailbox();
  const first = await createGmailSource(box.gmail).sync(releasedCursor());
  box.remove();
  box.gmail.users.messages.get.mockRejectedValueOnce(
    Object.assign(new Error("unavailable"), { code: 503 }),
  );
  const failed = await createGmailSource(box.gmail).sync(first.cursor);
  expect(failed.deletedExternalIds).toEqual([]);
  expect((failed.cursor as GmailSyncCursor).drafts).toEqual({ "draft-stable": "message-original" });
  const retried = await createGmailSource(box.gmail).sync(failed.cursor);
  expect(retried.deletedExternalIds).toEqual(["message-original"]);
  expect((retried.cursor as GmailSyncCursor).drafts).toBeUndefined();
});

test.each([
  {
    version: 2,
    providerId: "google:test@example.com",
    sourceId: "gmail:test@example.com",
    anchors: {},
  },
  {
    version: 1,
    providerId: "google:other@example.com",
    sourceId: "gmail:other@example.com",
    anchors: {},
  },
  {
    version: 1,
    providerId: "google:test@example.com",
    sourceId: "gmail:test@example.com",
    anchors: { "draft-stable": 42 },
  },
])(
  "unreadable or foreign source identity state never falls back to a new identity: %j",
  async (stored) => {
    const dir = await mkdtemp(join(tmpdir(), "omnesis-draft-unreadable-"));
    paths.push(dir);
    const path = join(dir, "identities.json");
    await writeFile(path, JSON.stringify(stored), { mode: 0o600 });
    const box = mailbox();
    await expect(
      createGmailSource(box.gmail, { draftIdentityPath: path, configDir: dir }).sync(
        releasedCursor(),
      ),
    ).rejects.toThrow("unreadable");
  },
);

test("cancellation after reading a draft cannot commit an identity or return its page", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omnesis-draft-aborted-"));
  paths.push(dir);
  const path = join(dir, "identities.json");
  const box = mailbox();
  const controller = new AbortController();
  const read = box.gmail.users.drafts.get.getMockImplementation()!;
  box.gmail.users.drafts.get.mockImplementation(async (...args: unknown[]) => {
    const reply = await read(...args);
    controller.abort(new Error("fixture cancellation"));
    return reply;
  });
  await expect(
    createGmailSource(box.gmail, { draftIdentityPath: path, configDir: dir }).sync(
      releasedCursor(),
      { signal: controller.signal },
    ),
  ).rejects.toThrow("fixture cancellation");
  await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
});

test("final account cleanup removes identity-only state even without credentials and is repeatable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omnesis-draft-forget-"));
  paths.push(dir);
  const account = "test@example.com";
  const accountDir = join(dir, "google", account);
  const path = join(accountDir, "gmail-draft-identities.json");
  await createGmailSource(mailbox().gmail, { draftIdentityPath: path, configDir: dir }).sync(
    releasedCursor(),
  );
  await googleProvider.cleanupCredentials!(account, { configDir: dir });
  await expect(stat(accountDir)).rejects.toMatchObject({ code: "ENOENT" });
  await googleProvider.cleanupCredentials!(account, { configDir: dir });
});

test("an abort after durable admission cannot make the same source forget the uncommitted anchor", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omnesis-draft-admitted-abort-"));
  paths.push(dir);
  const path = join(dir, "identities.json");
  const box = mailbox();
  const controller = new AbortController();
  const check = controller.signal.throwIfAborted.bind(controller.signal);
  let checks = 0;
  const fence = vi.spyOn(controller.signal, "throwIfAborted").mockImplementation(() => {
    if (++checks === 2) controller.abort(new Error("cancel after durable admission"));
    check();
  });
  const source = createGmailSource(box.gmail, { draftIdentityPath: path, configDir: dir });
  await expect(source.sync(releasedCursor(), { signal: controller.signal })).rejects.toThrow(
    "cancel after durable admission",
  );
  fence.mockRestore();
  box.edit();
  const retried = await source.sync(releasedCursor());
  expect(retried.documents.map((doc) => doc.externalId)).toEqual(["message-original"]);
});

test("malformed durable JSON is held rather than treating the account as a new import", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omnesis-draft-invalid-json-"));
  paths.push(dir);
  const path = join(dir, "identities.json");
  await writeFile(path, "{broken", { mode: 0o600 });
  await expect(
    createGmailSource(mailbox().gmail, { draftIdentityPath: path, configDir: dir }).sync(
      releasedCursor(),
    ),
  ).rejects.toThrow();
});
