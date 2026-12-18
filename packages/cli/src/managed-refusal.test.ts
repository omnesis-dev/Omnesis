// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { MANAGED_INSTALLATION_FILE } from "@omnesis/core";
import { managedRuntimeRefusal } from "./managed-refusal.js";
import { runWithUpdateLock } from "./commands/update.js";

const dirs: string[] = [];
function configDir(owns?: unknown[]): string {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-cli-managed-"));
  dirs.push(dir);
  if (owns)
    writeFileSync(
      join(dir, MANAGED_INSTALLATION_FILE),
      JSON.stringify({ version: 1, by: "the example app", owns }),
    );
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ACTIONS = ["runtime.update", "runtime.service", "runtime.uninstall"] as const;

test.each(ACTIONS)(
  "%s is refused with the shared sentence when a program owns the runtime",
  (action) => {
    const refusal = managedRuntimeRefusal(configDir([{ kind: "runtime" }]), action);
    expect(refusal?.message).toBe("Managed by the example app — change it there.");
  },
);

test.each(ACTIONS)("%s cannot take a Desktop profile during interrupted setup", (action) => {
  const dir = configDir();
  writeFileSync(join(dir, "desktop-install.json"), "{");
  expect(managedRuntimeRefusal(dir, action)?.message).toContain("Desktop");
});

test.skipIf(process.platform === "win32")(
  "a dangling Desktop journal cannot authorize setup",
  () => {
    const dir = configDir([{ kind: "account-link" }]);
    symlinkSync("missing", join(dir, "desktop-install.json"));
    expect(managedRuntimeRefusal(dir, "runtime.service")?.message).toContain("Desktop");
  },
);

test.each(ACTIONS)("%s goes ahead on an installation nobody manages", (action) => {
  expect(managedRuntimeRefusal(configDir(), action)).toBeNull();
});

test.each(ACTIONS)("%s goes ahead when the manager owns only other items", (action) => {
  expect(managedRuntimeRefusal(configDir([{ kind: "account-link" }]), action)).toBeNull();
});

test("an update of a managed installation stops before it takes the lock or does anything", async () => {
  let ran = false;
  await expect(
    runWithUpdateLock(configDir([{ kind: "runtime" }]), false, async () => {
      ran = true;
    }),
  ).rejects.toThrow("Managed by the example app — change it there.");
  expect(ran).toBe(false);
});

test("a dry run of a managed installation says that no preview is available", async () => {
  let ran = false;
  await expect(
    runWithUpdateLock(configDir([{ kind: "runtime" }]), true, async () => {
      ran = true;
    }),
  ).rejects.toThrow(
    "Managed by the example app — change it there. A preview is unavailable on a managed installation.",
  );
  expect(ran).toBe(false);
});
