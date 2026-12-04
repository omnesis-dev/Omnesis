// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import {
  bashEnvironment,
  bashExecutable,
  bashFixturePath,
  prependPath,
} from "../lib/test-shell.mjs";
import { afterEach, expect, test } from "vitest";

const script = new URL("./image-smoke.sh", import.meta.url);
const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test.each([false, true])(
  "failed image smoke captures context/logs before cleanup and preserves exit37 (diagnosticFailure=%s)",
  (diagnosticFailure) => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-image-smoke-diagnostics-"));
    dirs.push(dir);
    const trace = join(dir, "trace");
    const docker = join(dir, "docker");
    writeFileSync(
      docker,
      `#!/usr/bin/env node
const fs=require('node:fs');const args=process.argv.slice(2);
fs.appendFileSync(process.env.SMOKE_TRACE,JSON.stringify(args)+'\\n');
if(args[0]==='image')process.stdout.write('10001:10001');
else if(args[0]==='exec'&&!args.includes('curl'))process.exit(37);
else if(args[0]==='inspect'){
 if(process.env.SMOKE_DIAGNOSTIC_FAILURE==='1')process.exit(61);
 process.stdout.write('running exit=0 oom=false');
}else if(args[0]==='logs'){
 process.stdout.write('Fictional '+(args.at(-1).endsWith('-collector')?'collector':'gateway')+' diagnosis\\n');
 process.stderr.write('Fictional stderr detail\\n');
}else if(args[0]==='rm')process.exit(73);
`,
    );
    chmodSync(docker, 0o755);
    const result = spawnSync(
      bashExecutable(),
      [bashFixturePath(fileURLToPath(script)), "fixture-image", "gateway"],
      {
        encoding: "utf8",
        timeout: 10_000,
        env: bashEnvironment(
          {
            ...process.env,
            PATH: prependPath(dir),
            SMOKE_TRACE: trace,
            SMOKE_DIAGNOSTIC_FAILURE: diagnosticFailure ? "1" : "0",
          },
          { pathKeys: ["SMOKE_TRACE"] },
        ),
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(37);
    expect(result.stderr).toContain("role=gateway phase=encryption-boot-1 exit=37");
    const calls = readFileSync(trace, "utf8").trim().split("\n").map(JSON.parse);
    const removal = calls.findIndex((args) => args[0] === "rm");
    const diagnostics = calls
      .map((args, index) => ({ args, index }))
      .filter(({ args }) => args[0] === "inspect" || args[0] === "logs");
    expect(removal).toBeGreaterThan(0);
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics.every(({ index }) => index < removal)).toBe(true);
    if (!diagnosticFailure) {
      expect(result.stderr).toContain("Fictional gateway diagnosis");
      expect(result.stderr).toContain("Fictional collector diagnosis");
      expect(result.stderr).toContain("Fictional stderr detail");
    }
  },
);

/** Execute the actual inline request helper against loopback, without Docker or credentials. */
function requestFixture(base, onDeadline) {
  const source = readFileSync(script, "utf8");
  const start = source.indexOf("const call=async ");
  const end = source.indexOf("\nif(process.argv[2]", start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return runInNewContext(`${source.slice(start, end)}\ncall;`, {
    assert: (condition) => {
      if (!condition) throw new Error("HTTP refusal");
    },
    token: "fictional-private-credential",
    process: { argv: ["node", "fixture", "check"] },
    // Trigger a deadline when loopback receives the request, without wall-clock timing.
    AbortSignal: {
      timeout: () => {
        const controller = new AbortController();
        onDeadline(controller);
        return controller.signal;
      },
    },
    fetch: (_url, options) => fetch(`${base}/fixture`, options),
  });
}

test("inline fixture request reports mode/path/budget for timeout, HTTP and JSON failures without bodies or credentials", async () => {
  let behavior = "timeout";
  let deadline;
  const server = createServer((_request, response) => {
    if (behavior === "timeout") {
      deadline.abort(new DOMException("Fixture deadline", "TimeoutError"));
      return;
    }
    response.statusCode = behavior === "http" ? 503 : 200;
    response.end("fictional-private-response-body");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const call = requestFixture(`http://127.0.0.1:${server.address().port}`, (controller) => {
      deadline = controller;
    });
    for (behavior of ["timeout", "http", "json"]) {
      const error = await call(
        "/search?secret=fictional-query",
        { private: "fictional-request-body" },
        10_000,
      ).catch((failure) => failure);
      expect(error.message).toContain("fixture=check POST /search budget=10000ms");
      if (behavior === "timeout") expect(error.message).toContain("TimeoutError");
      if (behavior === "http") expect(error.message).toContain("HTTP 503");
      for (const secret of [
        "fictional-private-credential",
        "fictional-private-response-body",
        "fictional-request-body",
        "fictional-query",
      ])
        expect(String(error.stack)).not.toContain(secret);
    }
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
