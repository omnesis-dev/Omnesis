#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Standalone: the clean VM only needs this file and the installed runtimes.
// All client traffic goes through the installed commands or pinned HTTPS.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID, X509Certificate } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { get } from "node:https";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    cli: { type: "string" },
    "npm-role": { type: "string" },
    "collector-cli": { type: "string" },
    "desktop-runtime": { type: "string" },
    version: { type: "string" },
  },
});
assert(
  values.cli,
  "Supply --cli /path/to/omnesis [--collector-cli /path/to/omnesis] [--npm-role gateway|collector] [--desktop-runtime /path/to/runtime] [--version X.Y.Z]",
);
const npmRole = values["npm-role"];
if (npmRole !== undefined) {
  assert(npmRole === "gateway" || npmRole === "collector", "Unknown npm role");
  assert(
    values.version && process.env.OMNESIS_RUNTIME_ARCHIVE,
    "Supply the npm version and archive",
  );
}
assert(process.getuid() !== 0, "Run the topology check as an unprivileged user");
const listener = createServer();
listener.listen(0, "127.0.0.1");
await once(listener, "listening");
const { port } = listener.address();
listener.close();
await once(listener, "close");
assert(port >= 17601);
const url = `https://127.0.0.1:${port}`;
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-topology-")));
const children = new Set();
function kill(child, signal) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, signal);
  } catch (e) {
    if (e.code !== "ESRCH") throw e;
  }
}
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    for (const child of children) kill(child, "SIGKILL");
    rmSync(scratch, { recursive: true, force: true });
    process.exit(1);
  });

// Keep only fixed diagnostic markers. Even a truncated daemon log can contain
// pairing material, database paths or a recovery key.
const daemonMarkers = [
  "Startup page listening",
  "memory budget:",
  "Index reconciled",
  "Cannot start:",
  "GatewayLockHeldError",
  "EADDRINUSE",
  "EACCES",
  "ENOENT",
  "ENOSPC",
  "EMFILE",
  "ERR_DLOPEN_FAILED",
  "SQLITE_BUSY",
  "SQLITE_CANTOPEN",
  "SQLITE_CORRUPT",
  "SQLITE_NOTADB",
  "SQLITE_IOERR",
  "out of memory",
  "passphrase",
];
const markerOverlap = Math.max(...daemonMarkers.map((marker) => marker.length)) - 1;

function host(role, executable) {
  const home = join(scratch, role);
  const config = join(home, ".config/omnesis");
  mkdirSync(home, { mode: 0o700 });
  const passphrase = join(home, "passphrase");
  writeFileSync(passphrase, randomUUID() + "\n", { mode: 0o600 });
  const cli = resolve(executable);
  const env = {
    HOME: home,
    PATH: [
      scratch,
      dirname(cli),
      dirname(process.execPath),
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    ].join(":"),
    OMNESIS_CONFIG_DIR: config,
    OMNESIS_RUNTIME_ARCHIVE:
      !npmRole || role === npmRole ? process.env.OMNESIS_RUNTIME_ARCHIVE : undefined,
    OMNESIS_TEST_HOST_ROOT: scratch,
    OMNESIS_GATEWAY_URL: url,
    OMNESIS_GATEWAY_PORT: String(port),
    OMNESIS_BIND: "127.0.0.1",
    OMNESIS_SECRET_STORE: "passphrase",
    OMNESIS_KEYRING_PASSPHRASE_FILE: passphrase,
    OMNESIS_SECRET_SERVICE: `dev.omnesis.smoke.${randomUUID()}`,
    OMNESIS_RUNTIME_MODE: "test",
    OMNESIS_TEST_INSTANCE: "1",
    OMNESIS_TELEMETRY: "off",
    OMNESIS_E2E_DISABLE_RELEASE_CHECK: "1",
    OMNESIS_E2E_DISABLE_ICON_FETCH: "1",
    OMNESIS_E2E_DISABLE_DEFAULT_RELAY: "1",
    OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED: "0",
    OMNESIS_LOCAL_MCP_PORT: "0",
    OMNESIS_IO_CONCURRENCY: "2",
    OMNESIS_CPU_CONCURRENCY: "2",
    OMNESIS_SEARCH_WORKER_CONCURRENCY: "1",
    OMNESIS_USEARCH_BACKFILL_THREADS: "1",
  };
  // Never copy setup output (recovery material) or pairing JSON into CI logs.
  function start(args, capture, command = cli) {
    const child = spawn(command, args, {
      cwd: home,
      env,
      detached: true,
      stdio: ["ignore", capture ? "pipe" : "ignore", "pipe"],
    });
    children.add(child);
    child.once("close", () => children.delete(child));
    return child;
  }
  async function invoke(command, args, mode = "command") {
    const expectConflict = mode === "conflict";
    const installing = mode === "install";
    const started = performance.now();
    const child = start(args, true, command);
    // A cold npm invocation verifies and extracts the entire native archive.
    // Time that separately and keep the command deadline for the installed CLI.
    const timeout = setTimeout(() => kill(child, "SIGKILL"), installing ? 180_000 : 90_000);
    let out = "";
    let errorOutput = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      if (expectConflict) errorOutput += chunk;
    });
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      out += chunk;
    });
    try {
      const [status, signal] = await once(child, "close");
      if (expectConflict) {
        assert(
          status > 0 && (out + errorOutput).includes("another role or installation method"),
          "The installed CLI did not refuse a conflicting setup",
        );
        return;
      }
      if (status !== 0) throw new Error(`${role}: ${args[0]} exited with ${signal ?? status}`);
      return out.trim();
    } finally {
      clearTimeout(timeout);
      if (args[0] === "--version")
        process.stderr.write(
          `${role} ${installing ? "npm install" : "--version"}: ${Math.round(performance.now() - started)}ms\n`,
        );
    }
  }
  const run = (...args) => invoke(cli, args);
  let daemon;
  let launch = 0;
  function check() {
    if (!daemon || (!daemon.failed && children.has(daemon))) return;
    const reason = daemon.failed
      ? "spawn failed"
      : (daemon.signalCode ?? `exit ${daemon.exitCode}`);
    const facts = [`launch ${launch}`, reason, ...daemon.markers];
    throw new Error(`${role} daemon stopped unexpectedly (${facts.join(", ")})`);
  }
  return {
    config,
    home,
    run,
    async installNpm() {
      assert.equal(await invoke(cli, ["--version"], "install"), values.version);
      delete env.OMNESIS_RUNTIME_ARCHIVE;
    },
    conflict: (command, newRole) =>
      invoke(
        resolve(command),
        [
          "setup",
          "--role",
          newRole,
          "--port",
          String(port),
          "--no-prompt",
          "--no-model",
          "--no-service",
        ],
        "conflict",
      ),
    json: async (...args) => {
      const output = await run(...args, "--json");
      try {
        return JSON.parse(output);
      } catch {
        throw new Error(`${role}: ${args[0]} returned invalid JSON`);
      }
    },
    setup: (...args) =>
      run(
        "setup",
        "--role",
        role,
        "--no-prompt",
        "--no-service",
        "--no-model",
        "--keyring-passphrase-file",
        passphrase,
        ...args,
      ),
    launch() {
      launch++;
      const child = start([role, role === "gateway" ? "serve" : "run"], false);
      daemon = child;
      child.markers = new Set();
      // Recognize markers split across pipe reads without buffering entire lines.
      let carry = "";
      child.stderr.setEncoding("utf8").on("data", (chunk) => {
        const text = carry + chunk;
        for (const marker of daemonMarkers) if (text.includes(marker)) child.markers.add(marker);
        carry = text.slice(-markerOverlap);
      });
      child.once("error", () => {
        child.failed = true;
      });
    },
    check,
    async stop() {
      if (!daemon) return;
      check();
      const timeout = setTimeout(() => kill(daemon, "SIGKILL"), 20_000);
      try {
        kill(daemon, "SIGTERM");
        const [status, signal] = await once(daemon, "close");
        assert(status === 0 || signal === "SIGTERM", `${role} failed to stop gracefully`);
      } finally {
        clearTimeout(timeout);
        daemon = undefined;
      }
    },
  };
}

async function exercise() {
  writeFileSync(join(scratch, "tailscale"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const gateway = host("gateway", values.cli);
  const collector = host("collector", values["collector-cli"] ?? values.cli);
  async function until(description, fn) {
    process.stdout.write(`Checking ${description}\n`);
    const deadline = Date.now() + 90_000;
    do {
      gateway.check();
      collector.check();
      const result = await fn();
      if (result) return result;
      await delay(750);
    } while (Date.now() < deadline);
    throw new Error(`Timed out waiting for ${description}`);
  }
  if (npmRole) await (npmRole === "gateway" ? gateway : collector).installNpm();
  const version = values.version ?? (await gateway.run("--version"));
  assert.equal(await gateway.run("--version"), version);
  assert.equal(await collector.run("--version"), version);
  await gateway.setup("--port", String(port));
  await gateway.setup("--port", String(port));
  const ownership = join(gateway.config, "headless-setup.json");
  const before = readFileSync(ownership, "utf8");
  const record = JSON.parse(before);
  assert.equal(record.phase, "configured");
  assert.equal(record.role, "gateway");
  if (record.method === "brew") {
    // Read the installed tap through the compiled CLI before any services start.
    assert.match(await gateway.run("update", "--dry-run"), /No newer version in brew/);
  }
  await gateway.conflict(values.cli, "both");
  // In mixed-package CI the archive also tries to configure a library
  // already assigned to npm or Homebrew. Neither attempt can change its owner.
  if (
    values["collector-cli"] &&
    record.method !== "archive" &&
    realpathSync(values["collector-cli"]) !== realpathSync(values.cli)
  )
    await gateway.conflict(values["collector-cli"], "gateway");
  assert.equal(
    readFileSync(ownership, "utf8"),
    before,
    "A conflicting setup replaced gateway ownership",
  );
  const certificate = (machine) => readFileSync(join(machine.config, "tls/cert.pem"));
  async function startGateway() {
    gateway.launch();
    await until("HTTPS health and product version", async () => {
      if (!existsSync(join(gateway.config, "tls/cert.pem"))) return false;
      return new Promise((resolve, reject) => {
        const req = get(
          url + "/health",
          { ca: certificate(gateway), signal: AbortSignal.timeout(3000) },
          async (res) => {
            try {
              let body = "";
              for await (const chunk of res) body += chunk;
              if (res.statusCode !== 200) return resolve(false);
              assert.equal(JSON.parse(body).version, version);
              resolve(true);
            } catch (error) {
              reject(error);
            }
          },
        );
        req.on("error", (error) =>
          ["ECONNREFUSED", "ECONNRESET", "ABORT_ERR"].includes(error.code)
            ? resolve(false)
            : reject(error),
        );
      });
    });
  }
  await startGateway();
  if (values["desktop-runtime"]) {
    const { checkDesktopPeer } = await import("./desktop-peer.mjs");
    await checkDesktopPeer(resolve(values["desktop-runtime"]), gateway, url, version);
    assert.equal(
      readFileSync(ownership, "utf8"),
      before,
      "Desktop changed the running gateway's owner",
    );
  }
  const { pairingCode } = await gateway.json("devices", "pair", "--kind", "collector");
  assert(pairingCode);
  const codeFile = join(collector.home, "code");
  writeFileSync(codeFile, pairingCode + "\n", { mode: 0o600 });
  const fingerprint = new X509Certificate(certificate(gateway)).fingerprint256
    .replaceAll(":", "")
    .toLowerCase();
  const pair = (pin) =>
    collector.setup(
      "--gateway-url",
      url,
      "--code-file",
      codeFile,
      "--trust-fingerprint",
      "sha256:" + pin,
    );
  await assert.rejects(pair("0".repeat(64)), /setup exited with [1-9]/u);
  assert(!existsSync(join(collector.config, "collector-token")));
  await pair(fingerprint);
  rmSync(codeFile, { force: true });
  assert.deepEqual(certificate(collector), certificate(gateway));
  async function startCollector() {
    collector.launch();
    return until("exactly one paired collector online", async () => {
      const { items } = await gateway.json("devices", "list");
      const devices = items.filter((d) => d.kind === "collector");
      assert.equal(devices.length, 1);
      return devices[0].online && devices[0].id;
    });
  }
  const id = await startCollector();
  await gateway.run("update", "--fleet", "--yes");
  const vault = join(collector.home, "Vault");
  mkdirSync(join(vault, ".obsidian"), { recursive: true });
  const title = "Orchid" + randomUUID();
  writeFileSync(join(vault, title + ".md"), "Local greenhouse notebook.\n");
  await gateway.run("sources", "add", "obsidian", "--set", `vaultPath=${vault}`);
  const source = await until(
    "local vault registration",
    async () => (await gateway.run("sources", "list")).match(/obsidian-notes:[\w.-]+/u)?.[0],
  );
  const synced = async () => {
    const { documents } = await gateway.json("recent", source);
    return documents.length === 1 && documents[0].title === title;
  };
  await until("collector notebook on the gateway", synced);
  await collector.stop();
  await gateway.stop();
  await startGateway();
  assert(await synced(), "Document did not survive restart");
  assert.equal(await startCollector(), id);
  await collector.stop();
  await gateway.stop();
  assert(!existsSync(join(collector.config, "omnesis.db")));
  process.stdout.write(`Topology passed (${version})\n`);
}

try {
  await exercise();
} finally {
  await Promise.all(
    [...children].map(async (child) => {
      kill(child, "SIGKILL");
      await once(child, "close");
    }),
  );
  rmSync(scratch, { recursive: true, force: true });
}
