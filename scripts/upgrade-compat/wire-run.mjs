// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import assert from "node:assert/strict";
import { preparePhoneProbes, verifyPhoneProbes } from "./phone-probes.mjs";
import { isEntryScript } from "../lib/is-entry-script.mjs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, isAbsolute, resolve, relative, sep } from "node:path";
import {
  freePort,
  installWireSignalCleanup,
  launchProcess,
  requestJson,
  startGateway,
} from "./wire-process.mjs";

export function parseWireOptions(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    if (
      !["--baseline-checkout", "--candidate-checkout", "--output"].includes(key) ||
      !args[index + 1] ||
      options[key]
    )
      throw new Error("Expected --baseline-checkout, --candidate-checkout and --output, each once");
    options[key] = args[index + 1];
  }
  for (const key of ["--baseline-checkout", "--candidate-checkout", "--output"]) {
    if (!isAbsolute(options[key] ?? "")) throw new Error(`${key} must name an absolute directory`);
  }
  return {
    baselineCheckout: options["--baseline-checkout"],
    candidateCheckout: options["--candidate-checkout"],
    output: options["--output"],
  };
}

async function identity(checkout) {
  const require = createRequire(join(checkout, "package.json"));
  for (const name of ["core", "source-sdk", "gateway-client"]) {
    const location = await realpath(require.resolve(`@omnesis/${name}`));
    const own = relative(join(checkout, "packages", name), location);
    assert.ok(
      own !== ".." && !own.startsWith(`..${sep}`) && !isAbsolute(own),
      "Upgrade wire checkouts must resolve their own workspace code, not another checkout's packages",
    );
  }
  return {
    sha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" }).trim(),
    version: JSON.parse(await readFile(join(checkout, "packages/cli/package.json"), "utf8"))
      .version,
  };
}

async function runActor(checkout, input, directory) {
  await mkdir(directory, { recursive: true });
  const inputPath = join(directory, "input.json");
  const outputPath = join(directory, "result.json");
  await writeFile(inputPath, JSON.stringify(input), { mode: 0o600 });
  const actor = await launchProcess(
    checkout,
    join(import.meta.dirname, "wire-actor.mjs"),
    [checkout, inputPath, outputPath],
    directory,
  );
  let timeout;
  try {
    const result = await Promise.race([
      actor.closed,
      new Promise((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("Historical/current wire actor exceeded its 120-second budget")),
          120_000,
        );
      }),
    ]);
    assert.equal(
      result.code,
      0,
      "Historical/current wire actor failed; inspect its private process log",
    );
    return JSON.parse(await readFile(outputPath, "utf8"));
  } finally {
    clearTimeout(timeout);
    await actor.stop();
  }
}

async function collector(gateway, label = "primary") {
  const hostname = `upgrade-${label}-collector.example.org`;
  const paired = await requestJson(gateway.base, gateway.token, "/admin/devices", {
    name: `Upgrade compatibility ${label} collector`,
    kind: "collector",
    scopes: ["read", "write:*", "admin"],
    capabilities: {
      hostname,
      platform: "linux",
      hostableSourceTypes: ["upgrade-wire"],
    },
  });
  assert.ok(
    paired.device?.id && paired.token,
    "Gateway must issue a real isolated collector credential",
  );
  return { id: paired.device.id, token: paired.token, hostname };
}

async function persistentCollector(checkout, gateway, version, directory) {
  await mkdir(directory, { recursive: true });
  const peer = await collector(gateway, "persistent");
  const lifecyclePath = join(directory, "lifecycle");
  const inputPath = join(directory, "input.json");
  await writeFile(
    inputPath,
    JSON.stringify({
      mode: "sync",
      gatewayUrl: gateway.base,
      token: peer.token,
      deviceId: peer.id,
      hostname: peer.hostname,
      clientVersion: version,
      accountId: "persistent",
      externalIds: ["persistent-peer"],
      bookmark: 1,
      lifecyclePath,
    }),
    { mode: 0o600 },
  );
  const actor = await launchProcess(
    checkout,
    join(import.meta.dirname, "wire-actor.mjs"),
    [checkout, inputPath, join(directory, "result.json")],
    directory,
  );
  return {
    stop: () => actor.stop(),
    gatewayStopped: () => writeFile(`${lifecyclePath}.gateway-stopped`, "stopped", { mode: 0o600 }),
    async wait(phase) {
      const deadline = Date.now() + 120_000;
      while (Date.now() < deadline) {
        try {
          await readFile(`${lifecyclePath}.${phase}`);
          return;
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        if (actor.ended())
          throw new Error(
            `Persistent historical collector exited before ${phase}; inspect its private log`,
          );
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`Persistent historical collector exceeded ${phase} budget`);
    },
    async finish() {
      await writeFile(`${lifecyclePath}.finish`, "finish", { mode: 0o600 });
      let timeout;
      try {
        const result = await Promise.race([
          actor.closed,
          new Promise((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error("Persistent collector did not finish")),
              20_000,
            );
          }),
        ]);
        assert.equal(result.code, 0, "Persistent historical collector failed its lifecycle");
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}

async function document(gateway, externalId, sourceId) {
  const found = await requestJson(
    gateway.base,
    gateway.token,
    `/documents/search?q=${encodeURIComponent(externalId)}&sources=${encodeURIComponent(sourceId)}&limit=20`,
  );
  const row = found.results.find(
    (entry) =>
      entry.externalId === externalId ||
      entry.external_id === externalId ||
      entry.title === `Upgrade compatibility ${externalId}`,
  );
  assert.ok(row?.id, "Document ingested through the historical/current source must be readable");
  return row;
}

/**
 * Read a historical collector's source's settings on the candidate gateway and
 * save a change to one of Omnesis's own. While that release's collector is
 * connected, the view is built from the description it sends; once it has
 * gone, nothing describes the source's own settings, but Omnesis's own still
 * save. Either way the change is written where a collector of any version
 * receives it.
 */
async function changeSourceSettings(gateway, sourceId, { hostOnline }) {
  const path = `/admin/sources/${encodeURIComponent(sourceId)}/settings`;
  const before = await requestJson(gateway.base, gateway.token, path);
  if (hostOnline) {
    assert.ok(
      ["legacy", "declared"].includes(before.providerSettings),
      `The settings of ${sourceId} must be built from its connected collector's description`,
    );
  } else {
    assert.equal(
      before.providerSettings,
      "unavailable",
      `The settings of ${sourceId} must say nothing connected can describe them`,
    );
  }
  assert.equal(
    before.fields.find((field) => field.name === "syncInterval")?.change,
    "next-sync",
    "Omnesis's own settings must be listed with what changing them does",
  );
  const saved = await requestJson(
    gateway.base,
    gateway.token,
    path,
    { revision: before.revision, set: { syncInterval: "45m" } },
    "PATCH",
  );
  assert.deepEqual(saved.settings.shared.syncInterval, { value: "45m", origin: "source" });
  assert.notEqual(saved.settings.revision, before.revision);
  const after = await requestJson(gateway.base, gateway.token, path);
  assert.deepEqual(after.shared.syncInterval, { value: "45m", origin: "source" });
}

async function stopChildren(report, children) {
  const cleanup = await Promise.allSettled(children.map((child) => child?.stop()));
  const failures = cleanup.filter((result) => result.status === "rejected");
  if (failures.length) {
    report.status = "failed";
    throw new AggregateError(
      failures.map((result) => result.reason),
      "Upgrade child cleanup failed",
    );
  }
}

export async function runWireCompatibility(options) {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  const baselineCheckout = await realpath(options.baselineCheckout);
  const candidateCheckout = await realpath(options.candidateCheckout);
  const output = resolve(options.output);
  const baseline = await identity(baselineCheckout);
  const candidate = await identity(candidateCheckout);
  assert.notEqual(
    baseline.sha,
    candidate.sha,
    "Cross-version qualification requires distinct historical and candidate commits",
  );
  const scratch = await mkdtemp(join(tmpdir(), "omnesis-upgrade-wire-"));
  const report = { schemaVersion: 1, baseline, candidate, checks: [], status: "running" };
  await mkdir(output, { recursive: true });
  let gateway;
  let persistent;
  let currentStep = "boot-historical-gateway";
  const check = (name) => {
    report.checks.push(name);
    currentStep = name;
  };
  try {
    const port = await freePort();
    const state = join(scratch, "gateway");
    gateway = await startGateway(baselineCheckout, state, port);
    assert.equal(
      gateway.health.version,
      baseline.version,
      "Gateway must actually run the historical code's product version",
    );
    check("historical-gateway-boot");
    const peer = await collector(gateway);
    const sync = async (checkout, suffix, bookmark, expectedBookmark, externalIds, extra = {}) =>
      runActor(
        checkout,
        {
          mode: "sync",
          gatewayUrl: gateway.base,
          token: peer.token,
          hostname: peer.hostname,
          clientVersion: checkout === baselineCheckout ? baseline.version : candidate.version,
          externalIds,
          bookmark,
          ...(expectedBookmark === undefined ? {} : { expectedBookmark }),
          ...extra,
        },
        join(scratch, suffix),
      );
    await sync(candidateCheckout, "current-collector-old-gateway", 1, undefined, ["wire-seed"]);
    check("current-collector-historical-gateway-http-ws-source-sync");
    const seed = await document(gateway, "wire-seed", "upgrade-wire:fixture");
    await sync(baselineCheckout, "old-collector-old-gateway", 2, 1, [
      "wire-seed",
      "wire-before-upgrade",
    ]);
    check("historical-collector-source-cursor-resume");
    persistent = await persistentCollector(
      baselineCheckout,
      gateway,
      baseline.version,
      join(scratch, "persistent-collector"),
    );
    await persistent.wait("ready");
    const persistentDocument = await document(
      gateway,
      "persistent-peer",
      "upgrade-wire:persistent",
    );
    check("second-historical-collector-online-beside-current-peer");
    await sync(baselineCheckout, "denied-source", 1, undefined, ["wire-private"], {
      accountId: "denied",
      content: "Secret fixture excluded from direct grant",
    });
    const denied = await document(gateway, "wire-private", "upgrade-wire:denied");
    const credentialsFile = join(scratch, "mcp-credentials.json");
    const mcpInput = {
      gatewayUrl: gateway.base,
      adminToken: gateway.token,
      credentialsFile,
      allowedDocumentId: seed.id,
      deniedDocumentId: denied.id,
    };
    await runActor(
      baselineCheckout,
      { ...mcpInput, mode: "mcp-seed" },
      join(scratch, "mcp-before"),
    );
    check("historical-mcp-oauth-source-allowlist-and-notes-denial");
    const { clientProbes } = await import("./client-probes.mjs");
    const clientOutput = join(scratch, "clients");
    report.clientsBefore = await clientProbes({
      gateway,
      baselineCheckout,
      candidateCheckout,
      output: clientOutput,
      phase: "before-gateway-upgrade",
    });
    check("historical-gateway-browser-client-probes");
    const phones = await preparePhoneProbes(gateway);
    check("historical-gateway-phone-claims");
    await gateway.stop();
    gateway = null;
    await persistent.gatewayStopped();
    await persistent.wait("disconnected");
    gateway = await startGateway(candidateCheckout, state, port);
    await persistent.wait("reconnected");
    assert.equal(
      (await document(gateway, "persistent-peer", "upgrade-wire:persistent")).id,
      persistentDocument.id,
    );
    check("running-historical-collector-reconnects-after-gateway-upgrade");
    assert.equal(
      gateway.health.version,
      candidate.version,
      "Upgraded gateway must run the candidate's product version",
    );
    const who = await requestJson(gateway.base, peer.token, "/whoami");
    assert.ok(
      JSON.stringify(who).includes(peer.id),
      "Existing collector credential must retain its device identity",
    );
    assert.equal(
      (await document(gateway, "wire-seed", "upgrade-wire:fixture")).id,
      seed.id,
      "Document identity must survive actual gateway migration",
    );
    check("gateway-upgrade-retains-device-credential-source-document");
    // The persistent collector is connected; the one that added the fixture
    // source ran its sync and left.
    await changeSourceSettings(gateway, "upgrade-wire:persistent", { hostOnline: true });
    await changeSourceSettings(gateway, "upgrade-wire:fixture", { hostOnline: false });
    check("historical-collector-sources-show-and-save-settings-on-current-gateway");
    await sync(baselineCheckout, "old-collector-new-gateway", 3, 2, [
      "wire-seed",
      "wire-before-upgrade",
      "wire-after-upgrade",
    ]);
    check("historical-collector-current-gateway-post-upgrade-sync");
    await sync(candidateCheckout, "current-collector-new-gateway", 4, 3, [
      "wire-seed",
      "wire-before-upgrade",
      "wire-after-upgrade",
      "wire-current",
    ]);
    check("collector-upgrade-retains-source-cursor-and-documents");
    assert.equal(
      (await document(gateway, "wire-seed", "upgrade-wire:fixture")).id,
      seed.id,
      "Collector upgrade must not replace the existing document",
    );
    await runActor(
      baselineCheckout,
      { ...mcpInput, mode: "mcp-check", adminToken: gateway.token },
      join(scratch, "mcp-after-old-client"),
    );
    await runActor(
      candidateCheckout,
      { ...mcpInput, mode: "mcp-check", refresh: true, adminToken: gateway.token },
      join(scratch, "mcp-after-current-client"),
    );
    check("existing-mcp-oauth-grant-reads-and-denials-after-upgrade");
    report.clientsAfter = await clientProbes({
      gateway,
      baselineCheckout,
      candidateCheckout,
      output: clientOutput,
      phase: "after-gateway-upgrade",
    });
    check("upgraded-gateway-browser-client-probes");
    await verifyPhoneProbes(gateway, phones);
    check("upgraded-gateway-phone-claims");
    await persistent.finish();
    report.status = "passed";
    return report;
  } catch (error) {
    report.status = "failed";
    report.lastCompletedStep = currentStep;
    error.message = `${error.message}; private diagnostics retained at ${scratch}`;
    throw error;
  } finally {
    try {
      await stopChildren(report, [persistent, gateway]);
    } finally {
      await writeFile(join(output, "wire-results.json"), `${JSON.stringify(report, null, 2)}\n`);
      if (report.status === "passed") await rm(scratch, { recursive: true, force: true });
    }
  }
}

if (isEntryScript(import.meta.url)) {
  const removeSignalCleanup = installWireSignalCleanup();
  try {
    await runWireCompatibility(parseWireOptions(process.argv.slice(2)));
  } finally {
    removeSignalCleanup();
  }
}
