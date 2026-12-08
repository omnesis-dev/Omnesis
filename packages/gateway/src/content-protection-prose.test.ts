// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  clearSecretFileKeyCacheForTests,
  ensureInstallRootKey,
  isEncryptedSecretFile,
  markSecretFileEncryptionRequired,
  primeSecretFileKeyCache,
  writeSecretTextFile,
} from "@omnesis/core";
import {
  OperatorInstructionsConflictError,
  OperatorInstructionsStore,
  MAX_OPERATOR_INSTRUCTIONS_BYTES,
} from "./instructions/store.js";
import { SweepFileStore } from "./brain/sweeps/file-store.js";
import { ContentProtection } from "./content-protection.js";

async function protectManagedProse(
  configDir: string,
  secretOptions = { backend: "file" as const },
) {
  const protection = new ContentProtection(configDir, { secretOptions });
  await protection.start();
  return protection.status();
}

const dirs: string[] = [];
function directory(): string {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-prose-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  clearSecretFileKeyCacheForTests();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
async function encryptedDirectory(): Promise<string> {
  const dir = directory();
  await ensureInstallRootKey({ backend: "file", configDir: dir });
  await markSecretFileEncryptionRequired(dir);
  await primeSecretFileKeyCache({ backend: "file", configDir: dir });
  return dir;
}

test("encrypted instructions and sweeps are readable without durable plaintext and retain conflict checks", async () => {
  const dir = await encryptedDirectory();
  const instructions = new OperatorInstructionsStore(dir, { backend: "file" });
  const first = await instructions.write("Prefer clear explanations.", { expectedUpdatedAt: null });
  expect(isEncryptedSecretFile(readFileSync(instructions.path, "utf8"))).toBe(true);
  expect(readFileSync(instructions.path, "utf8")).not.toContain("Prefer clear explanations.");
  expect(instructions.promptText()).toBe("Prefer clear explanations.");
  await instructions.write("Use brief examples.", { expectedUpdatedAt: first.updatedAt });
  await expect(
    instructions.write("Stale edit", { expectedUpdatedAt: null }),
  ).rejects.toBeInstanceOf(OperatorInstructionsConflictError);
  expect(new OperatorInstructionsStore(dir, { backend: "file" }).read().content).toBe(
    "Use brief examples.",
  );
  const sweeps = new SweepFileStore(dir, { backend: "file" });
  sweeps.write("review-notes", {
    steeringPrompt: "Review unresolved questions.",
    cadenceHours: 168,
  });
  expect(isEncryptedSecretFile(readFileSync(sweeps.pathFor("review-notes"), "utf8"))).toBe(true);
  expect(readFileSync(sweeps.pathFor("review-notes"), "utf8")).not.toContain(
    "Review unresolved questions.",
  );
  expect(
    new SweepFileStore(dir, { backend: "file" }).get("review-notes")?.content?.steeringPrompt,
  ).toBe("Review unresolved questions.");
});

test("protection encrypts legacy prose and is idempotent", async () => {
  const dir = await encryptedDirectory();
  mkdirSync(join(dir, "sweeps"));
  writeFileSync(join(dir, "OMNESIS.md"), "Keep answers clear.", { mode: 0o600 });
  writeFileSync(join(dir, "sweeps", "review.md"), "Review pending questions.", { mode: 0o600 });
  await protectManagedProse(dir);
  const first = readFileSync(join(dir, "OMNESIS.md"), "utf8");
  expect(isEncryptedSecretFile(first)).toBe(true);
  expect(isEncryptedSecretFile(readFileSync(join(dir, "sweeps", "review.md"), "utf8"))).toBe(true);
  await protectManagedProse(dir);
  expect(readFileSync(join(dir, "OMNESIS.md"), "utf8")).toBe(first);
});

test("ordinary headless prose stays editable as plaintext", async () => {
  const dir = directory();
  const instructions = new OperatorInstructionsStore(dir, { backend: "file" });
  await instructions.write("Use clear wording.");
  const sweeps = new SweepFileStore(dir, { backend: "file" });
  sweeps.write("review", { steeringPrompt: "Review questions." });
  await protectManagedProse(dir);
  expect(readFileSync(instructions.path, "utf8")).toBe("Use clear wording.");
  expect(readFileSync(sweeps.pathFor("review"), "utf8")).toContain("Review questions.");
});

test("200 KiB legacy prose remains complete on disk and readable across repeated protection", async () => {
  const dir = await encryptedDirectory();
  const path = join(dir, "OMNESIS.md");
  const prose = "Invented legacy instructions. ".repeat(8000).slice(0, 200 * 1024);
  writeFileSync(path, prose, { mode: 0o600 });
  const before = new OperatorInstructionsStore(dir, { backend: "file" }).promptText();
  await protectManagedProse(dir);
  const sealed = readFileSync(path, "utf8");
  expect(Buffer.byteLength(sealed)).toBeGreaterThan(262_144);
  expect(sealed).not.toContain("Invented legacy instructions");
  await protectManagedProse(dir);
  expect(readFileSync(path, "utf8")).toBe(sealed);
  const store = new OperatorInstructionsStore(dir, { backend: "file" });
  expect(store.read().content).toBe(prose);
  expect(store.promptText()).toBe(before);
  await expect(store.write("x".repeat(MAX_OPERATOR_INSTRUCTIONS_BYTES + 1))).rejects.toThrow();
});

test("envelope headroom does not admit more than 256 KiB of decoded prose", async () => {
  const dir = await encryptedDirectory();
  const path = join(dir, "OMNESIS.md");
  await writeSecretTextFile(path, "x".repeat(262_145), { configDir: dir, backend: "file" });
  const sealed = readFileSync(path, "utf8");
  await protectManagedProse(dir);
  expect(readFileSync(path, "utf8")).toBe(sealed);
  expect(new OperatorInstructionsStore(dir, { backend: "file" }).read()).toMatchObject({
    content: "",
    problem: "too-large",
    truncated: true,
  });
});

test("a linked prose file is reported, still read, and its target never changes", async () => {
  const dir = await encryptedDirectory();
  const external = join(directory(), "outside.md");
  writeFileSync(external, "Original outside instructions.");
  symlinkSync(external, join(dir, "OMNESIS.md"));
  const status = await protectManagedProse(dir);
  expect(status.state).toBe("complete");
  expect(status.problems).toEqual([
    expect.objectContaining({ code: "linked-file", path: "OMNESIS.md" }),
  ]);
  expect(readFileSync(external, "utf8")).toBe("Original outside instructions.");
  expect(new OperatorInstructionsStore(dir, { backend: "file" }).promptText()).toBe(
    "Original outside instructions.",
  );
});

test("oversized prose is reported and left as it is", async () => {
  const dir = await encryptedDirectory();
  const path = join(dir, "OMNESIS.md");
  const huge = "y".repeat(400 * 1024);
  writeFileSync(path, huge, { mode: 0o600 });
  const status = await protectManagedProse(dir);
  expect(status.problems).toEqual([
    expect.objectContaining({ code: "too-large", path: "OMNESIS.md" }),
  ]);
  expect(readFileSync(path, "utf8")).toBe(huge);
});

test("a linked sweeps folder is reported and nothing outside the library is encrypted", async () => {
  const dir = await encryptedDirectory();
  const outside = directory();
  writeFileSync(join(outside, "review.md"), "Outside sweep.");
  symlinkSync(outside, join(dir, "sweeps"));
  writeFileSync(join(dir, "OMNESIS.md"), "Keep answers clear.", { mode: 0o600 });
  const status = await protectManagedProse(dir);
  expect(status.problems).toEqual([
    expect.objectContaining({ code: "linked-directory", path: "sweeps" }),
  ]);
  expect(readFileSync(join(outside, "review.md"), "utf8")).toBe("Outside sweep.");
  expect(isEncryptedSecretFile(readFileSync(join(dir, "OMNESIS.md"), "utf8"))).toBe(true);
});

test("more than 64 sweeps are all encrypted", async () => {
  const dir = await encryptedDirectory();
  mkdirSync(join(dir, "sweeps"));
  for (let i = 0; i < 70; i++)
    writeFileSync(join(dir, "sweeps", `sweep-${i}.md`), `Invented sweep ${i}.`, { mode: 0o600 });
  const status = await protectManagedProse(dir);
  expect(status).toMatchObject({ state: "complete", encrypted: 70, problems: [] });
  for (let i = 0; i < 70; i++)
    expect(isEncryptedSecretFile(readFileSync(join(dir, "sweeps", `sweep-${i}.md`), "utf8"))).toBe(
      true,
    );
});

test("a missing root key never downgrades strict prose writes", async () => {
  const dir = directory();
  await markSecretFileEncryptionRequired(dir);
  const instructions = new OperatorInstructionsStore(dir, { backend: "file" });
  await expect(instructions.write("Private instructions.")).rejects.toThrow();
  expect(() =>
    new SweepFileStore(dir, { backend: "file" }).write("review", {
      steeringPrompt: "Private sweep.",
    }),
  ).toThrow();
});
