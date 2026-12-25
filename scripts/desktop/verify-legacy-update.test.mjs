// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { observe, verifyTransition } from "./verify-legacy-update.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
test.skipIf(process.platform === "win32")(
  "manual replacement requires both links and preserves the v1 snapshot",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "upgrade-receipt-"));
    try {
      const config = join(root, "Omnesis Desktop");
      const runtime = join(root, "Contents/Resources/runtime");
      const bootstrap = config + ".bootstrap";
      const oldId = randomUUID();
      const snapshot = join(config, "backups", "desktop-update-" + oldId);
      const dir = join(config, "codex-home/tmp/arg0-macos/codex-arg0ABC123");
      for (const path of [runtime, bootstrap, snapshot, dir])
        await mkdir(path, { recursive: true });
      const manifest = JSON.stringify({ productVersion: "0.10.3", architecture: "arm64" });
      const epoch = hash(manifest);
      const active = {
        owner: "omnesis-desktop",
        instance: "example",
        secretService: "example",
        epoch,
        productVersion: "0.10.3",
      };
      const journal = {
        ...active,
        phase: "complete",
        candidateEpoch: epoch,
        candidateVersion: "0.10.3",
        root: { device: "1", inode: "2" },
        operationId: oldId,
        backup: { manifestSha256: hash("snapshot") },
      };
      await writeFile(join(runtime, "desktop-runtime.json"), manifest);
      await writeFile(join(bootstrap, "active-runtime.json"), JSON.stringify(active));
      await writeFile(join(bootstrap, "update.json"), JSON.stringify(journal));
      await writeFile(join(snapshot, "snapshot.json"), "snapshot");
      const target = join(
        config + " Runtime/runtime",
        epoch,
        "node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex",
      );
      await symlink(target, join(dir, "apply_patch"));
      await expect(observe(root, root, "manual", true)).rejects.toThrow();
      await symlink(target, join(dir, "applypatch"));
      const before = await observe(root, root, "manual", true);
      const next = JSON.stringify({ architecture: "arm64", productVersion: "0.10.5" });
      const digest = hash(next);
      await writeFile(join(runtime, "desktop-runtime.json"), next);
      await writeFile(
        join(bootstrap, "active-runtime.json"),
        JSON.stringify({ ...active, epoch: digest, productVersion: "0.10.5" }),
      );
      await writeFile(
        join(bootstrap, "update.json"),
        JSON.stringify({
          ...journal,
          operationId: randomUUID(),
          candidateEpoch: digest,
          candidateVersion: "0.10.5",
          artifactSha256: digest,
          oldEpoch: epoch,
          oldVersion: "0.10.3",
          handoffVersion: 2,
          backup: null,
          source: "current-application",
        }),
      );
      const after = await observe(root, root, "manual", false);
      verifyTransition(before, after);
      for (const change of [
        { oldEpoch: digest },
        { library: "other" },
        { backup: before.backup },
        { snapshots: [] },
        { snapshots: [...before.snapshots, "extra"] },
        { handoffVersion: undefined },
        { productVersion: "0.10.1" },
      ])
        expect(() => verifyTransition(before, { ...after, ...change })).toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("a legacy sender hands off its own snapshot once", () => {
  const previous = {
    library: "example",
    method: "in-app",
    architecture: "x64",
    operationId: randomUUID(),
    epoch: "old",
    productVersion: "0.10.4",
    snapshots: ["desktop-update-a"],
  };
  const operationId = randomUUID();
  const current = {
    ...previous,
    operationId,
    source: "official-release",
    oldEpoch: "old",
    oldVersion: "0.10.4",
    productVersion: "0.10.5",
    epoch: "new",
    backup: { manifestSha256: hash("snapshot") },
    snapshots: [...previous.snapshots, "desktop-update-" + operationId].sort(),
  };
  verifyTransition(previous, current);
  for (const change of [
    { backup: null },
    { handoffVersion: 2 },
    { snapshots: previous.snapshots },
    { productVersion: "0.10.4" },
  ])
    expect(() => verifyTransition(previous, { ...current, ...change })).toThrow();
});
