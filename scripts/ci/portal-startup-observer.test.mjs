// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { observePortalStartup, phaseProjection } from "../lib/portal-startup-observer.mjs";

const observer = fileURLToPath(new URL("../lib/portal-startup-observer.mjs", import.meta.url));
let directory;
let credentials;
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "omnesis-portal-observer-"));
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-keyout",
      join(directory, "key.pem"),
      "-out",
      join(directory, "cert.pem"),
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore", timeout: 10000 },
  );
  credentials = {
    key: readFileSync(join(directory, "key.pem")),
    cert: readFileSync(join(directory, "cert.pem")),
  };
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

async function fixtureServer(handler, operation) {
  const server = createServer(credentials, handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await operation(server.address().port, server);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

function failingChild(
  port,
  preload,
  {
    phase = "failed workers:failed",
    evidence = Promise.resolve(),
    cert = join(directory, "cert.pem"),
  } = {},
) {
  const args = [
    ...(preload ? ["--import", pathToFileURL(observer).href] : []),
    "--input-type=module",
    "--eval",
    'process.send({ready:true,pid:process.pid});process.once("message",()=>{process.stderr.write("fixture startup failed\\n");process.disconnect();process.exitCode=7})',
  ];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      env: {
        ...process.env,
        OMNESIS_PORTAL_TEST_STARTUP_CERT: cert,
        OMNESIS_GATEWAY_PORT: String(port),
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    let stdout = "",
      stderr = "",
      ready = false,
      evidenceReady = false,
      sent = false,
      killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill();
    }, 8000);
    const release = () => {
      if (!sent && ready && evidenceReady && (!preload || stdout.includes(phase))) {
        sent = true;
        child.send("exit");
      }
    };
    evidence.then(() => {
      evidenceReady = true;
      release();
    });
    child.on("message", (message) => {
      ready = message.ready && message.pid === child.pid;
      release();
    });
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > 65536) {
        killed = true;
        child.kill();
      }
      release();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.once("error", () => {
      killed = true;
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ error: { code, killed }, stdout, stderr, pid: child.pid });
    });
  });
}

describe("bounded portal startup diagnostics", () => {
  test("projects only fixed phase vocabulary, excluding labels, paths and error bodies", () => {
    expect(
      phaseProjection({
        state: "starting",
        secret: "fictional-secret",
        steps: [
          {
            id: "storage",
            state: "running",
            label: "fictional-private-path",
            error: "fictional-secret",
          },
        ],
      }),
    ).toEqual({ state: "starting", phases: "storage:running" });
    for (const value of [
      null,
      { state: "foreign", steps: [] },
      { state: "starting", steps: [{ id: "foreign", state: "running" }] },
      { state: "starting", steps: [{ id: "storage", state: "foreign" }] },
      {
        state: "starting",
        steps: [
          { id: "storage", state: "running" },
          { id: "storage", state: "running" },
        ],
      },
    ]) {
      expect(phaseProjection(value)).toBeNull();
    }
  });

  test("refuses ports outside the configured high-port loopback fixture range", () => {
    for (const port of [0, 80, 7600, 17599, 17600, 65536, NaN, 17800.5])
      expect(() => observePortalStartup(port)).toThrow("Invalid portal test port");
  });

  test("a failing startup retains its last phase from the SAME child and exits without an observer hang", async () => {
    const paths = [];
    await fixtureServer(
      (request, response) => {
        paths.push(request.url);
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            state: "failed",
            private: "fictional-secret",
            steps: [{ id: "workers", state: "failed", label: "fictional-private-path" }],
          }),
        );
      },
      async (port) => {
        const baseline = await failingChild(port, false);
        expect(baseline.error.code).toBe(7);
        expect(baseline.stdout).toBe("");
        const observed = await failingChild(port, true);
        expect(observed.error.code).toBe(7);
        expect(observed.error.killed).toBe(false);
        expect(observed.stderr).toContain("fixture startup failed");
        expect(observed.stdout).toContain(`observer pid=${observed.pid}`);
        expect(observed.stdout).toContain("failed workers:failed");
        expect(observed.stdout).not.toMatch(/fictional-secret|fictional-private-path/);
      },
    );
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.every((path) => path === "/.well-known/omnesis-startup")).toBe(true);
  });

  test("a module prewarm worker inheriting the preload starts no second observer", async () => {
    let probes = 0;
    await fixtureServer(
      (_request, response) => {
        probes++;
        response.end();
      },
      async (port) => {
        const worker = new Worker(new URL("data:text/javascript,process.stdout.write('ready')"), {
          execArgv: ["--import", pathToFileURL(observer).href],
          env: {
            ...process.env,
            OMNESIS_PORTAL_TEST_STARTUP_CERT: join(directory, "cert.pem"),
            OMNESIS_GATEWAY_PORT: String(port),
          },
          stdout: true,
        });
        const [[code], output] = await Promise.all([once(worker, "exit"), text(worker.stdout)]);
        expect(code).toBe(0);
        expect(output).toBe("ready");
      },
    );
    expect(probes).toBe(0);
  });

  test("waits for the isolated gateway certificate before sending HTTP", async () => {
    const cert = join(directory, "starting.pem");
    writeFileSync(cert, "");
    let verified = false;
    const requests = [];
    await fixtureServer(
      (_request, response) => {
        requests.push(verified);
        response.end(
          JSON.stringify({ state: "failed", steps: [{ id: "workers", state: "failed" }] }),
        );
      },
      async (port, server) => {
        server.once("tlsClientError", () => {
          writeFileSync(cert, credentials.cert);
          verified = true;
        });
        const result = await failingChild(port, true, { cert });
        expect(result.error.code).toBe(7);
        expect(requests.length).toBeGreaterThan(0);
        expect(requests.every(Boolean)).toBe(true);
      },
    );
  });

  test("an unavailable listener cannot keep the child alive", async () => {
    let received;
    const evidence = new Promise((resolve) => {
      received = resolve;
    });
    await fixtureServer(
      (_request, response) => {
        response.destroy();
        received();
      },
      async (port) => {
        const result = await failingChild(port, true, { phase: "waiting for listener", evidence });
        expect(result.error.code).toBe(7);
        expect(result.error.killed).toBe(false);
        expect(result.stdout).toContain("waiting for listener");
      },
    );
  });

  test("does not follow redirects or log their destination", async () => {
    const paths = [];
    await fixtureServer(
      (request, response) => {
        paths.push(request.url);
        if (paths.length === 1) {
          response.writeHead(302, {
            location: `https://127.0.0.1:${request.socket.localPort}/private`,
          });
          response.end();
        } else
          response.end(
            JSON.stringify({ state: "failed", steps: [{ id: "workers", state: "failed" }] }),
          );
      },
      async (port) => {
        const result = await failingChild(port, true);
        expect(result.error.code).toBe(7);
        expect(result.stdout).not.toContain("/private");
      },
    );
    expect(paths.length).toBeGreaterThan(1);
    expect(paths.every((path) => path === "/.well-known/omnesis-startup")).toBe(true);
  });

  test("drops oversized and malformed responses without printing their bodies", async () => {
    for (const body of ["fictional-secret".repeat(3000), "fictional-secret"]) {
      let requests = 0;
      await fixtureServer(
        (_request, response) =>
          response.end(
            ++requests === 1
              ? body
              : JSON.stringify({ state: "failed", steps: [{ id: "workers", state: "failed" }] }),
          ),
        async (port) => {
          const result = await failingChild(port, true);
          expect(result.error.code).toBe(7);
          expect(result.error.killed).toBe(false);
          expect(result.stdout).not.toContain("fictional-secret");
        },
      );
    }
  });

  test("the total request deadline closes a continuously active response", async () => {
    let closed = false;
    let receivedClose;
    const evidence = new Promise((resolve) => {
      receivedClose = resolve;
    });
    await fixtureServer(
      (_request, response) => {
        const timer = setInterval(() => response.write(" "), 50);
        response.once("close", () => {
          closed = true;
          clearInterval(timer);
          receivedClose();
        });
      },
      async (port) => {
        const result = await failingChild(port, true, { phase: "waiting for listener", evidence });
        expect(result.error.code).toBe(7);
        expect(result.error.killed).toBe(false);
        // The first request is closed before the application exits, despite active traffic.
        expect(closed).toBe(true);
      },
    );
  });
});
