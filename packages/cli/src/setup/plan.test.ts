// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, test } from "vitest";
import { planServices, withSetupLease } from "./plan.js";
import { readSetupJournal, SETUP_RECORD } from "./journal.js";

describe("one setup plan", () => {
  test.each(["gateway", "collector", "both"] as const)(
    "native and container roles agree for %s",
    (role) => {
      const expected = role === "both" ? ["gateway", "collector"] : [role];
      const native = planServices({ kind: "native", role });
      expect(native.services).toEqual(expected);
      expect(native.needsPairing).toBe(role === "collector");
      expect(
        planServices({
          kind: "docker",
          gateway: expected.includes("gateway"),
          collector: expected.includes("collector"),
        }),
      ).toEqual(native);
    },
  );
  test("desktop Home always collects and a joined computer can browse only", () => {
    expect(planServices({ kind: "desktop", mode: "home", collect: false }).services).toEqual([
      "gateway",
      "collector",
    ]);
    expect(planServices({ kind: "desktop", mode: "joined", collect: false }).services).toEqual([]);
    expect(planServices({ kind: "desktop", mode: "joined" }).needsPairing).toBe(true);
  });
  test("a second installer cannot change a claimed profile, but a failed owner can retry", async () => {
    const root = await mkdtemp(join(tmpdir(), "setup-lease-"));
    const ensure = async (p: string) => {
      await mkdir(p, { recursive: true });
    };
    try {
      const profile = join(root, "profile");
      await expect(
        withSetupLease(profile, ensure, async () => {
          let entered = false;
          await expect(
            withSetupLease(profile, ensure, async () => {
              entered = true;
            }),
          ).rejects.toThrow();
          expect(entered).toBe(false);
          throw new Error("interrupted");
        }),
      ).rejects.toThrow("interrupted");
      await expect(withSetupLease(profile, ensure, async () => true)).resolves.toBe(true);
      expect(await readSetupJournal(root)).toBeNull();
      await writeFile(join(root, SETUP_RECORD), '{"phase":"started"}');
      await expect(readSetupJournal(root)).rejects.toThrow("Cannot verify");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
