// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  clearSecretFileKeyCacheForTests,
  ensureInstallRootKey,
  isEncryptedSecretFile,
  markSecretFileEncryptionRequired,
  primeSecretFileKeyCache,
} from "@omnesis/core";
import { FsConversationStore, type ConversationRecord } from "./agent/conversation-store.js";
import { readConversationCleanupCandidates } from "./agent/conversation-retention.js";
import { FsCognitionTranscriptStore, type CognitionRunTranscript } from "./brain/transcripts.js";
import { ContentProtection, CONTENT_PROTECTION_STATE_FILE } from "./content-protection.js";

async function protectManagedHistory(
  configDir: string,
  options: ConstructorParameters<typeof ContentProtection>[1] = {},
) {
  const protection = new ContentProtection(configDir, options);
  await protection.start();
  return protection.status();
}

const directories: string[] = [];
const stores: FsCognitionTranscriptStore[] = [];
function directory(): string {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-history-crypto-"));
  directories.push(dir);
  return dir;
}
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  clearSecretFileKeyCacheForTests();
  vi.unstubAllEnvs();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});
async function protectedDirectory(): Promise<string> {
  vi.stubEnv("OMNESIS_SECRET_STORE", "file");
  const dir = directory();
  await ensureInstallRootKey({ configDir: dir, backend: "file" });
  await markSecretFileEncryptionRequired(dir);
  await primeSecretFileKeyCache({ configDir: dir, backend: "file" });
  return dir;
}
function conversation(): ConversationRecord {
  return {
    id: "s_fixture",
    callerId: "fictional-caller",
    title: "Invented planning question",
    model: "fixture",
    backend: "fixture",
    createdAt: "2026-01-02T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    pinned: false,
    messages: [
      {
        role: "user",
        parts: [{ kind: "text", text: "Review an invented mountain observatory plan." }],
      },
    ],
  };
}
function transcript(): CognitionRunTranscript {
  return {
    runId: "fixture-run",
    attempt: 1,
    kind: "data",
    startedAt: 1,
    finishedAt: 2,
    prompt: "Invented observatory background context",
    events: [{ type: "agent.text.delta", payload: { delta: "Invented review" } }],
    finalText: "Invented result",
    outcome: "completed",
    usage: null,
  };
}

test("chat content and summaries stay encrypted across restart, history listing and cleanup inspection", async () => {
  const configDir = await protectedDirectory();
  const dir = join(configDir, "conversations");
  const store = new FsConversationStore(dir);
  await store.save(conversation());
  for (const name of ["s_fixture.json", ".summary-index.v4"]) {
    const raw = readFileSync(join(dir, name), "utf8");
    expect(isEncryptedSecretFile(raw)).toBe(true);
    expect(raw).not.toContain("Invented planning question");
    expect(raw).not.toContain("observatory");
    if (process.platform !== "win32") expect(statSync(join(dir, name)).mode & 0o077).toBe(0);
  }
  const restarted = new FsConversationStore(dir);
  expect(await restarted.load("s_fixture")).toMatchObject(conversation());
  expect(await restarted.list()).toEqual([
    expect.objectContaining({ title: "Invented planning question" }),
  ]);
  const candidates = await readConversationCleanupCandidates(
    [{ id: "s_fixture", path: join(dir, "s_fixture.json") }],
    Date.parse("2026-02-01T00:00:00Z"),
  );
  expect(candidates).toEqual([
    expect.objectContaining({ candidate: expect.objectContaining({ id: "s_fixture" }) }),
  ]);
  writeFileSync(join(dir, "s_other.json"), readFileSync(join(dir, "s_fixture.json")), {
    mode: 0o600,
  });
  expect(await restarted.load("s_other")).toBeNull();
});

test("background debug transcripts are encrypted from first publication and both readers authenticate the logical final path", async () => {
  const configDir = await protectedDirectory();
  const dir = join(configDir, "briefs", "transcripts");
  const store = new FsCognitionTranscriptStore(dir);
  stores.push(store);
  store.save(transcript());
  const ref = store.list()[0]!;
  const raw = readFileSync(join(dir, ref.fileName), "utf8");
  expect(isEncryptedSecretFile(raw)).toBe(true);
  expect(raw).not.toContain("observatory");
  expect(store.load(ref.fileName)).toEqual(transcript());
  expect(await store.loadAsync(ref.fileName)).toEqual(transcript());
  expect(readdirSync(dir).some((name) => name.endsWith(".pending"))).toBe(false);
});

test("protection encrypts legacy chat, summary and background history without changing their content", async () => {
  const configDir = await protectedDirectory();
  const dir = join(configDir, "conversations"),
    brain = join(configDir, "briefs/transcripts");
  mkdirSync(dir, { recursive: true });
  mkdirSync(brain, { recursive: true });
  writeFileSync(join(dir, "s_fixture.json"), JSON.stringify(conversation()));
  writeFileSync(join(dir, ".summary-index.v4"), JSON.stringify({ version: 4, conversations: [] }));
  writeFileSync(join(brain, "2-fixture-run-a1.json"), JSON.stringify(transcript()));
  await protectManagedHistory(configDir);
  for (const path of [
    join(dir, "s_fixture.json"),
    join(dir, ".summary-index.v4"),
    join(brain, "2-fixture-run-a1.json"),
  ])
    expect(isEncryptedSecretFile(readFileSync(path, "utf8"))).toBe(true);
  expect(await new FsConversationStore(dir).load("s_fixture")).toEqual(conversation());
});

test("missing keys refuse personal content publication rather than leave a plaintext fallback", async () => {
  vi.stubEnv("OMNESIS_SECRET_STORE", "file");
  const configDir = directory();
  await markSecretFileEncryptionRequired(configDir);
  const dir = join(configDir, "conversations");
  await expect(new FsConversationStore(dir).save(conversation())).rejects.toThrow();
  expect(existsSync(join(dir, "s_fixture.json"))).toBe(false);
  const brain = new FsCognitionTranscriptStore(join(configDir, "briefs/transcripts"));
  stores.push(brain);
  expect(() => brain.save(transcript())).toThrow();
  await expect(brain.saveAsync(transcript())).rejects.toThrow();
  expect(await brain.listForRun("fixture-run")).toEqual([]);
  expect(
    readdirSync(join(configDir, "briefs/transcripts")).some((name) => name.endsWith(".json")),
  ).toBe(false);
});

test("linked history is reported without modifying an outside original", async () => {
  const configDir = await protectedDirectory();
  const outside = join(directory(), "original.json");
  writeFileSync(outside, JSON.stringify(conversation()));
  mkdirSync(join(configDir, "conversations"));
  symlinkSync(outside, join(configDir, "conversations/s_fixture.json"));
  writeFileSync(join(configDir, "conversations/s_other.json"), JSON.stringify(conversation()));
  const status = await protectManagedHistory(configDir);
  expect(status.state).toBe("complete");
  expect(status.problems).toEqual([
    expect.objectContaining({ code: "linked-file", path: "conversations/s_fixture.json" }),
  ]);
  expect(JSON.parse(readFileSync(outside, "utf8"))).toEqual(conversation());
  expect(
    isEncryptedSecretFile(readFileSync(join(configDir, "conversations/s_other.json"), "utf8")),
  ).toBe(true);
});

test("a hard-linked history file is reported and left readable", async () => {
  const configDir = await protectedDirectory();
  mkdirSync(join(configDir, "conversations"));
  const path = join(configDir, "conversations/s_fixture.json");
  writeFileSync(path, JSON.stringify(conversation()));
  linkSync(path, join(directory(), "second-name.json"));
  const status = await protectManagedHistory(configDir);
  expect(status.problems).toEqual([
    expect.objectContaining({ code: "hard-linked-file", path: "conversations/s_fixture.json" }),
  ]);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(conversation());
});

test("a hard-linked file reported by a finished pass is encrypted once its other name is gone", async () => {
  const configDir = await protectedDirectory();
  mkdirSync(join(configDir, "conversations"));
  const path = join(configDir, "conversations/s_fixture.json");
  writeFileSync(path, JSON.stringify(conversation()));
  const other = join(directory(), "second-name.json");
  linkSync(path, other);
  utimesSync(path, new Date("2026-01-01T00:00:00Z"), new Date("2026-01-01T00:00:00Z"));
  expect((await protectManagedHistory(configDir)).problems).toHaveLength(1);
  rmSync(other);
  const second = await protectManagedHistory(configDir);
  expect(second).toMatchObject({ state: "complete", encrypted: 1, problems: [] });
  expect(isEncryptedSecretFile(readFileSync(path, "utf8"))).toBe(true);
});

test("a linked parent directory is reported without encrypting outside originals", async () => {
  const configDir = await protectedDirectory();
  const outside = directory();
  mkdirSync(join(outside, "transcripts"));
  const original = join(outside, "transcripts/2-fixture-run-a1.json");
  writeFileSync(original, JSON.stringify(transcript()));
  symlinkSync(outside, join(configDir, "briefs"));
  const status = await protectManagedHistory(configDir);
  expect(status.problems).toEqual([
    expect.objectContaining({ code: "linked-directory", path: join("briefs", "transcripts") }),
  ]);
  expect(JSON.parse(readFileSync(original, "utf8"))).toEqual(transcript());
});

test("a locked keyring pauses protection with a visible problem instead of failing", async () => {
  vi.stubEnv("OMNESIS_SECRET_STORE", "file");
  const configDir = directory();
  await markSecretFileEncryptionRequired(configDir);
  mkdirSync(join(configDir, "conversations"));
  const path = join(configDir, "conversations/s_fixture.json");
  writeFileSync(path, JSON.stringify(conversation()));
  const status = await protectManagedHistory(configDir, { secretOptions: { backend: "file" } });
  expect(status.state).toBe("blocked");
  expect(status.problems).toEqual([expect.objectContaining({ code: "key-unavailable" })]);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(conversation());
  expect(existsSync(join(configDir, CONTENT_PROTECTION_STATE_FILE))).toBe(false);
});

test("an envelope is recognised by its first bytes, even when the rest is damaged", async () => {
  const configDir = await protectedDirectory();
  const dir = join(configDir, "conversations");
  const store = new FsConversationStore(dir);
  await store.save(conversation());
  const path = join(dir, "s_fixture.json");
  const damaged = readFileSync(path, "utf8").slice(0, -40);
  writeFileSync(path, damaged);
  const status = await protectManagedHistory(configDir);
  expect(status).toMatchObject({ state: "complete", encrypted: 0, problems: [] });
  expect(readFileSync(path, "utf8")).toBe(damaged);
});

test("a finished pass is recorded, and a later start opens only files changed since", async () => {
  const configDir = await protectedDirectory();
  const dir = join(configDir, "conversations");
  mkdirSync(dir);
  writeFileSync(join(dir, "s_first.json"), JSON.stringify(conversation()));
  expect(await protectManagedHistory(configDir)).toMatchObject({ state: "complete", encrypted: 1 });
  expect(existsSync(join(configDir, CONTENT_PROTECTION_STATE_FILE))).toBe(true);

  // A file changed after the recorded pass is opened and encrypted.
  const fresh = join(dir, "s_fresh.json");
  writeFileSync(fresh, JSON.stringify(conversation()));
  const second = await protectManagedHistory(configDir);
  expect(second).toMatchObject({ state: "complete", encrypted: 1, total: 2 });
  expect(isEncryptedSecretFile(readFileSync(fresh, "utf8"))).toBe(true);

  // One whose modification and change times both predate the recorded pass is
  // not opened at all (the record is moved past it here, as a file's change
  // time cannot be set back).
  const old = join(dir, "s_old.json");
  writeFileSync(old, JSON.stringify(conversation()));
  writeFileSync(
    join(configDir, CONTENT_PROTECTION_STATE_FILE),
    JSON.stringify({ version: 1, completedAt: Date.now() + 60_000 }),
  );
  expect(await protectManagedHistory(configDir)).toMatchObject({ encrypted: 0, total: 3 });
  expect(isEncryptedSecretFile(readFileSync(old, "utf8"))).toBe(false);
});

test("chat files are converted under the conversation store's lock and a staging leftover is removed", async () => {
  const configDir = await protectedDirectory();
  const dir = join(configDir, "conversations");
  mkdirSync(dir);
  writeFileSync(join(dir, "s_fixture.json"), JSON.stringify(conversation()));
  writeFileSync(join(dir, "s_fixture.json.protecting"), "leftover from a crash");
  const store = new FsConversationStore(dir);
  let held = 0;
  const status = await protectManagedHistory(configDir, {
    conversationsExclusive: (fn) =>
      store.runExclusive(async () => {
        held += 1;
        return fn();
      }),
  });
  expect(status).toMatchObject({ state: "complete", encrypted: 1 });
  expect(held).toBe(1);
  expect(existsSync(join(dir, "s_fixture.json.protecting"))).toBe(false);
  expect(await store.load("s_fixture")).toEqual(conversation());
});

test("an installation without the encryption requirement is left alone", async () => {
  const configDir = directory();
  mkdirSync(join(configDir, "conversations"));
  const path = join(configDir, "conversations/s_fixture.json");
  writeFileSync(path, JSON.stringify(conversation()));
  expect(await protectManagedHistory(configDir)).toMatchObject({ state: "not-required" });
  expect(readFileSync(path, "utf8")).toBe(JSON.stringify(conversation()));
  expect(existsSync(join(configDir, CONTENT_PROTECTION_STATE_FILE))).toBe(false);
});

test("a reported file is retried on later passes and large encrypted histories are left intact", async () => {
  const configDir = await protectedDirectory();
  const dir = join(configDir, "briefs", "transcripts");
  const store = new FsCognitionTranscriptStore(dir);
  stores.push(store);
  const large = { ...transcript(), finalText: "x".repeat(9 * 1024 * 1024) };
  store.save(large);
  const path = join(dir, "2-fixture-run-a1.json");
  const encrypted = readFileSync(path, "utf8");
  expect(await protectManagedHistory(configDir)).toMatchObject({ encrypted: 0, problems: [] });
  expect(readFileSync(path, "utf8")).toBe(encrypted);
  expect(store.load("2-fixture-run-a1.json")).toEqual(large);

  // A plaintext history too large for conversion remains visible on every
  // restart, rather than being forgotten behind the completed-pass watermark.
  const plain = join(dir, "3-too-large-a1.json");
  writeFileSync(plain, JSON.stringify(large));
  const first = await protectManagedHistory(configDir);
  expect(first.problems).toEqual([expect.objectContaining({ code: "too-large" })]);
  const second = await protectManagedHistory(configDir);
  expect(second.problems).toEqual(first.problems);
});
