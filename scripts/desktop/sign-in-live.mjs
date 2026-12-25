// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Runs the Mac app's live sign-in test: the real app and real browsers on a
 * Mac, a real gateway, and a source collected by another computer.
 *
 *   node scripts/desktop/sign-in-live.mjs <command that runs DesktopSignInLiveTests>
 *
 * Starts an isolated gateway with the native live fixture on this computer,
 * writes what the test needs to the file it reads, runs the command, and takes
 * everything down again. With OMNESIS_EPIC_MACOS_HOST set, the command is
 * expected to run the test on that Mac: the file is written there and the
 * gateway reaches it through an ssh tunnel.
 *
 * Nobody is there to press Approve, so the provider's page reaches the browser
 * through a loopback proxy that adds a script pressing the link its path names.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const TEST_CONFIG = "/tmp/omnesis-macos-signin-live.json";

/** `/<approve|decline|none>/<provider origin>/<path>` answers with that provider page, pressed. */
function handsServer() {
  const own = new Set(
    Object.values(networkInterfaces()).flatMap((all) => (all ?? []).map(({ address }) => address)),
  );
  return createServer(async (request, response) => {
    const [, press, origin, rest] =
      /^\/(approve|decline|none)\/([^/]+)(\/.*)$/.exec(request.url ?? "") ?? [];
    const target = origin && URL.parse(decodeURIComponent(origin) + rest);
    if (!target || !own.has(target.hostname)) return void response.writeHead(404).end();
    const page = await fetch(target);
    const script =
      press === "none" ? "" : `<script>document.getElementById("${press}").click()</script>`;
    response.writeHead(page.status, { "Content-Type": "text/html; charset=utf-8" });
    response.end((await page.text()) + script);
  });
}

const listen = (server) =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });

async function main(command) {
  if (command.length === 0) {
    throw new Error("usage: sign-in-live.mjs <command that runs DesktopSignInLiveTests>");
  }
  const mac = process.env.OMNESIS_EPIC_MACOS_HOST;
  const port = process.env.OMNESIS_GATEWAY_PORT ?? "17681";
  if (port === "7600") throw new Error("Port 7600 belongs to an installed gateway.");
  const base = mkdtempSync(join(tmpdir(), "omnesis-signin-live-"));
  const configDir = join(base, "gateway");
  const env = {
    ...process.env,
    OMNESIS_RUNTIME_MODE: "test",
    OMNESIS_TELEMETRY: "off",
    OMNESIS_EXPERIMENTAL: "1",
    OMNESIS_E2E_DISABLE_ICON_FETCH: "1",
    OMNESIS_E2E_DISABLE_RELEASE_CHECK: "1",
    OMNESIS_CONFIG_DIR: configDir,
    OMNESIS_GATEWAY_PORT: port,
    OMNESIS_SYNTH_UNIVERSE: "e2e-minimal",
  };
  delete env.OMNESIS_SECRET_STORE;
  delete env.OMNESIS_KEYRING_PASSPHRASE_FILE;
  const run = (file, ...args) =>
    execFileSync(join(ROOT, file), args, { env, stdio: ["ignore", "pipe", "inherit"] }).toString();
  const hands = handsServer();
  let tunnel;
  try {
    const fixtureDir = run("scripts/ci/native-live-fixture.sh", "start").trim();
    const trusted = /^export (\w+)=(.*)$/m.exec(
      readFileSync(join(fixtureDir, "fixture.env"), "utf8"),
    );
    env[trusted[1]] = trusted[2];
    run("scripts/synth-gateway.sh", "start");
    const url = `https://localhost:${port}`;
    const config = join(base, "config.json");
    const certificate = join(configDir, "tls/cert.pem");
    const pair = join(ROOT, "scripts/ci/native-e2e-pair.mjs");
    const token = join(configDir, "token");
    execFileSync(process.execPath, [pair, url, token, certificate, "ios", config], {
      env,
      stdio: "inherit",
    });
    run("scripts/ci/native-live-fixture.sh", "seed", url, config);
    const handsPort = await listen(hands);
    const paired = JSON.parse(readFileSync(config, "utf8"));
    const written = JSON.stringify({
      connection: {
        url,
        token: paired.apiToken,
        certificatePEM: readFileSync(certificate, "utf8"),
      },
      studyDeviceId: paired.fixture.studyDeviceId,
      hands: `http://127.0.0.1:${handsPort}`,
    });
    const write = `umask 077; cat > ${TEST_CONFIG}`;
    execFileSync(...(mac ? ["ssh", [mac, write]] : ["sh", ["-c", write]]), { input: written });
    if (mac) {
      const forwards = [port, handsPort].flatMap((each) => ["-R", `${each}:127.0.0.1:${each}`]);
      // A connection of its own: a shared one would keep the forwards after this ends.
      const own = ["ControlMaster=no", "ControlPath=none", "ExitOnForwardFailure=yes"];
      tunnel = spawn("ssh", ["-N", ...own.flatMap((each) => ["-o", each]), ...forwards, mac], {
        stdio: ["ignore", "ignore", "inherit"],
      });
      tunnel.once("exit", () => process.stderr.write("The tunnel to the Mac ended early.\n"));
    }
    // Not spawnSync: the proxy above has to keep answering.
    const child = spawn(command[0], command.slice(1), { cwd: ROOT, stdio: "inherit" });
    return await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 1));
      // The command ends first, so that everything it used is still taken down.
      for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => child.kill(signal));
    });
  } finally {
    tunnel?.removeAllListeners("exit").kill();
    hands.close();
    hands.closeAllConnections();
    if (mac) spawnSync("ssh", [mac, `rm -f ${TEST_CONFIG}`]);
    else rmSync(TEST_CONFIG, { force: true });
    if (existsSync(configDir)) {
      spawnSync(join(ROOT, "scripts/synth-gateway.sh"), ["stop"], { env, stdio: "ignore" });
      spawnSync(join(ROOT, "scripts/ci/native-live-fixture.sh"), ["stop"], { env });
      // The collector logs its last lines after the script that stopped it has returned.
      await setTimeout(2_000);
    }
    rmSync(base, { recursive: true, force: true });
  }
}

process.exitCode = await main(process.argv.slice(2));
