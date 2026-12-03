// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { open, mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gatewayBootBudgetMs } from "../lib/boot-budget.mjs";

const activeChildren = new Set();

/** The admission runner owns the process group; every probe child stays in it. */
export function installWireSignalCleanup() {
  let stopping = false;
  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    void Promise.allSettled([...activeChildren].map((child) => child.stop())).then((outcomes) => {
      const failed = outcomes.some((outcome) => outcome.status === "rejected");
      process.exit(failed ? 1 : signal === "SIGINT" ? 130 : 143);
    });
  };
  const terminate = () => stop("SIGTERM");
  const interrupt = () => stop("SIGINT");
  process.once("SIGTERM", terminate);
  process.once("SIGINT", interrupt);
  return () => {
    process.removeListener("SIGTERM", terminate);
    process.removeListener("SIGINT", interrupt);
  };
}

async function waitClosed(closed, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      closed.then(() => true),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function isolatedEnvironment(directory, extra = {}) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("OMNESIS_")),
  );
  return {
    ...env,
    HOME: directory,
    XDG_CONFIG_HOME: join(directory, "xdg-config"),
    XDG_CACHE_HOME: join(directory, "xdg-cache"),
    NODE_TLS_REJECT_UNAUTHORIZED: "0",
    OMNESIS_RUNTIME_MODE: "test",
    OMNESIS_TELEMETRY: "off",
    OMNESIS_E2E_DISABLE_RELEASE_CHECK: "1",
    OMNESIS_E2E_DISABLE_ICON_FETCH: "1",
    OMNESIS_E2E_DISABLE_DEFAULT_RELAY: "1",
    OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED: "0",
    OMNESIS_IO_CONCURRENCY: "2",
    OMNESIS_CPU_CONCURRENCY: "2",
    OMNESIS_SEARCH_WORKER_CONCURRENCY: "1",
    OMNESIS_USEARCH_BACKFILL_THREADS: "1",
    OMNESIS_LOCAL_MCP_PORT: "0",
    OMNESIS_PARENT_PID: String(process.pid),
    ...extra,
  };
}

export function checkoutLoader(checkout) {
  const require = createRequire(join(checkout, "package.json"));
  return pathToFileURL(require.resolve("tsx")).href;
}

export async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  if (port < 17601) return freePort();
  return port;
}

export function loopbackUrl(value) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    !["127.0.0.1", "localhost"].includes(url.hostname) ||
    !url.port ||
    Number(url.port) < 17601
  ) {
    throw new Error(
      "Upgrade wire probes require an isolated HTTPS loopback gateway on a test port",
    );
  }
  return url.origin;
}

export async function requestJson(
  base,
  token,
  path,
  body,
  method = body === undefined ? "GET" : "POST",
) {
  const response = await fetch(`${loopbackUrl(base)}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok)
    throw new Error(`Upgrade wire request ${method} ${path} returned ${response.status}`);
  return response.json();
}

export async function launchProcess(checkout, entry, args, directory, extraEnv = {}) {
  await mkdir(directory, { recursive: true });
  const log = await open(join(directory, "process.log"), "a", 0o600);
  let child;
  try {
    child = spawn(process.execPath, ["--import", checkoutLoader(checkout), entry, ...args], {
      cwd: checkout,
      env: isolatedEnvironment(directory, extraEnv),
      stdio: ["ignore", log.fd, log.fd],
      detached: false,
    });
  } finally {
    await log.close();
  }
  const closed = new Promise((resolve) => {
    child.once("error", (error) => resolve({ code: null, signal: null, error }));
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  let ended;
  void closed.then((result) => {
    ended = result;
  });
  let stopping;
  const handle = {
    child,
    closed,
    ended: () => ended,
    stop() {
      stopping ??= (async () => {
        if (ended) return;
        child.kill("SIGTERM");
        if (!(await waitClosed(closed, 15_000))) {
          child.kill("SIGKILL");
          if (!(await waitClosed(closed, 5_000)))
            throw new Error("Upgrade wire child cleanup was not confirmed");
        }
      })();
      return stopping;
    },
  };
  activeChildren.add(handle);
  void closed.then(() => activeChildren.delete(handle));
  return handle;
}

export async function startGateway(checkout, directory, port) {
  const config = join(directory, "config");
  await mkdir(config, { recursive: true });
  const processHandle = await launchProcess(
    checkout,
    join(checkout, "packages/gateway/src/index.ts"),
    [],
    directory,
    {
      OMNESIS_CONFIG_DIR: config,
      OMNESIS_DB_PATH: join(directory, "omnesis.db"),
      OMNESIS_GATEWAY_PORT: String(port),
      OMNESIS_LOG_LEVEL: "warn",
    },
  );
  // Browser pairing requires a hostname even on this isolated loopback server.
  const base = `https://localhost:${port}`;
  const deadline = Date.now() + gatewayBootBudgetMs();
  try {
    while (Date.now() < deadline) {
      if (processHandle.ended())
        throw new Error(
          "Historical/current gateway exited before becoming ready; see private process.log",
        );
      try {
        const health = await requestJson(base, null, "/health");
        if (health.status === "ok") {
          const token = (await readFile(join(config, "token"), "utf8")).trim();
          if (token) return { ...processHandle, base, token, health };
        }
      } catch {
        /* The isolated process may still be booting. */
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error("Gateway did not become healthy within the upgrade probe startup budget");
  } catch (error) {
    await processHandle.stop();
    throw error;
  }
}
