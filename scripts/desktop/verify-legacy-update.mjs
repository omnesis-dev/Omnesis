// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir, readlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gt, lt } from "semver";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = async (file) => JSON.parse(await readFile(file, "utf8"));

// Read the default library in a disposable Mac account. Never launch the app,
// mutate its state, follow a Codex command link, or record credentials.
export async function observe(support, app, method, before) {
  assert(["manual", "in-app"].includes(method));
  const config = join(support, "Omnesis Desktop");
  const active = await json(config + ".bootstrap/active-runtime.json");
  const journal = await json(config + ".bootstrap/update.json");
  const manifest = await readFile(join(app, "Contents/Resources/runtime/desktop-runtime.json"));
  const { productVersion, architecture } = JSON.parse(manifest);
  const epoch = hash(manifest);
  assert.equal(active.epoch, epoch);
  assert.equal(active.productVersion, productVersion);
  assert(active.instance && active.secretService);
  assert.equal(active.owner, "omnesis-desktop");
  assert.equal(journal.owner, active.owner);
  assert.equal(journal.instance, active.instance);
  assert.equal(journal.secretService, active.secretService);
  assert.equal(journal.phase, "complete");
  assert.equal(journal.candidateEpoch, epoch);
  assert.equal(journal.candidateVersion, productVersion);
  assert.match(journal.operationId, /^[a-f0-9-]{36}$/u);
  const backups = join(config, "backups");
  const entries = await readdir(backups);
  assert(
    !entries.some((name) => name.startsWith(".pending-")),
    "Snapshot creation has not settled",
  );
  const snapshots = entries.filter((name) => name.startsWith("desktop-update-")).sort();
  assert(["arm64", "x64"].includes(architecture));
  const snapshot = "desktop-update-" + journal.operationId;
  if (before || method === "in-app") {
    assert.equal(journal.handoffVersion, undefined);
    assert(snapshots.includes(snapshot));
    assert.equal(
      hash(await readFile(join(backups, snapshot, "snapshot.json"))),
      journal.backup.manifestSha256,
    );
  }
  if (before) {
    assert(["0.10.3", "0.10.4"].includes(productVersion));
    if (method === "in-app") assert.equal(productVersion, "0.10.4");
    if (method === "manual") {
      const dir = join(config, "codex-home/tmp/arg0-macos/codex-arg0ABC123");
      const triple = architecture === "arm64" ? "aarch64" : "x86_64";
      const target = join(
        support,
        "Omnesis Desktop Runtime/runtime",
        epoch,
        "node_modules/@openai/codex-darwin-" + architecture,
        "vendor",
        triple + "-apple-darwin/bin/codex",
      );
      for (const name of ["apply_patch", "applypatch"])
        assert(
          (await readlink(join(dir, name))) === target,
          "Expected both previous-runtime command links",
        );
    }
  }
  return {
    method,
    epoch,
    productVersion,
    architecture,
    snapshots,
    operationId: journal.operationId,
    library: hash(
      JSON.stringify([
        active.instance,
        active.secretService,
        journal.root.device,
        journal.root.inode,
      ]),
    ),
    oldEpoch: journal.oldEpoch,
    oldVersion: journal.oldVersion,
    source: journal.source,
    handoffVersion: journal.handoffVersion,
    backup: journal.backup,
    artifact: journal.artifactSha256,
  };
}

export function verifyTransition(previous, current) {
  for (const key of ["library", "architecture", "method"])
    assert.equal(current[key], previous[key]);
  assert.notEqual(current.operationId, previous.operationId);
  assert.notEqual(current.epoch, previous.epoch);
  assert.equal(current.oldEpoch, previous.epoch);
  assert.equal(current.oldVersion, previous.productVersion);
  if (current.method === "manual") {
    assert(!lt(current.productVersion, previous.productVersion));
    assert.equal(current.source, "current-application");
    assert.equal(current.artifact, current.epoch);
    assert.equal(current.handoffVersion, 2);
    assert.equal(current.backup, null);
    assert.deepEqual(current.snapshots, previous.snapshots);
  } else {
    assert.equal(current.handoffVersion, undefined);
    assert(current.backup);
    assert.equal(current.source, "official-release");
    assert(gt(current.productVersion, previous.productVersion));
    assert.deepEqual(
      current.snapshots,
      [...previous.snapshots, "desktop-update-" + current.operationId].sort(),
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [stage, method, receipt] = process.argv.slice(2);
  assert(process.platform === "darwin" && ["before", "after"].includes(stage) && receipt);
  const team = process.env.OMNESIS_DESKTOP_TEAM_ID;
  assert.match(team, /^[A-Z0-9]{10}$/u);
  const app = "/Applications/Omnesis.app";
  execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--deep", app]);
  execFileSync("/usr/bin/codesign", [
    "--verify",
    "-R",
    'anchor apple generic and identifier "dev.omnesis.desktop" and certificate leaf[subject.OU] = "' +
      team +
      '"',
    app,
  ]);
  execFileSync("/usr/sbin/spctl", ["--assess", "--type", "execute", app]);
  const observation = await observe(
    join(process.env.HOME, "Library/Application Support"),
    app,
    method,
    stage === "before",
  );
  if (stage === "before")
    await writeFile(receipt, JSON.stringify(observation), { flag: "wx", mode: 0o600 });
  else {
    const expected = process.env.OMNESIS_EXPECTED_RUNTIME_SHA256;
    assert.match(expected, /^[a-f0-9]{64}$/u);
    assert.equal(observation.epoch, expected, "Installed runtime must match the selected DMG");
    verifyTransition(await json(receipt), observation);
  }
  process.stdout.write(
    stage + " verified for " + observation.productVersion + " " + observation.architecture + "\\n",
  );
}
