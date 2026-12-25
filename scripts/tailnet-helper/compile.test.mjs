// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { compileHelper } from "./compile.mjs";

let cwd;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "omnesis-go-compile-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const moduleUrl = "https://proxy.example.org/example.org/wire/@v/v1.0.0";
const timeout = `main.go:2:8: example.org/wire@v1.0.0: Get "${moduleUrl}.zip": dial tcp: i/o timeout`;
const readTimeout = `main.go:3:8: example.org/wire@v1.0.0: Get "${moduleUrl}.mod": read tcp: read: operation timed out`;

// Use a real child process so the last diagnostic can arrive just before exit.
function fixture(errors) {
  const partial = join(cwd, "helper.partial");
  const sleep = vi.fn(async () => {
    expect(existsSync(partial)).toBe(false);
  });
  const stderr = { write: vi.fn() };
  const script = `
    const fs = require("node:fs");
    const attempt = fs.existsSync("attempts") ? fs.statSync("attempts").size : 0;
    fs.appendFileSync("attempts", ".");
    const message = JSON.parse(process.argv[1])[attempt];
    fs.writeFileSync("helper.partial", message ? "incomplete" : "built");
    if (message) {
      process.stderr.write("go: downloading example.org/wire v1.0.0\\n" + message);
      process.exitCode = 1;
    }
  `;
  return {
    partial,
    sleep,
    stderr,
    attempts: () => readFileSync(join(cwd, "attempts"), "utf8").length,
    build: () =>
      compileHelper(process.execPath, ["-e", script, JSON.stringify(errors)], {
        cwd,
        env: process.env,
        partial,
        sleep,
        stderr,
      }),
  };
}

test("retries module timeouts together and a temporary proxy error, keeping Go diagnostics", async () => {
  const f = fixture([
    `${timeout}\r\n${readTimeout}`,
    `reading ${moduleUrl}.zip: 503 Service Unavailable`,
  ]);
  await f.build();
  expect(f.sleep.mock.calls).toEqual([[1000], [4000]]);
  expect(f.stderr.write).toHaveBeenCalledWith(timeout + "\n");
  expect(f.stderr.write).toHaveBeenCalledWith(readTimeout + "\n");
  expect(f.attempts()).toBe(3);
  expect(readFileSync(f.partial, "utf8")).toBe("built");
});

test("retries a stalled read of a module archive and an unreachable proxy address", async () => {
  // Go reports a body read that stalls as `read "<url>"`, not `Get "<url>"`.
  const stalledRead = `main.go:4:8: example.org/wire@v1.0.0: read "${moduleUrl}.zip": read tcp 192.0.2.10:49169->198.51.100.20:443: read: operation timed out`;
  const noRoute = `main.go:5:8: example.org/wire@v1.0.0: Get "${moduleUrl}.zip": dial tcp [2001:db8::20]:443: connect: no route to host`;
  const unreachable = `main.go:6:8: example.org/wire@v1.0.0: Get "${moduleUrl}.zip": dial tcp 198.51.100.20:443: connect: network is unreachable`;
  const f = fixture([`${stalledRead}\n${noRoute}\n${timeout}`, unreachable]);
  await f.build();
  expect(f.attempts()).toBe(3);
  expect(f.sleep.mock.calls).toEqual([[1000], [4000]]);
  expect(readFileSync(f.partial, "utf8")).toBe("built");
});

test("a persistent download outage fails after three attempts and leaves no partial binary", async () => {
  const f = fixture([timeout, timeout, timeout]);
  await expect(f.build()).rejects.toThrow("go build exited 1");
  expect(f.attempts()).toBe(3);
  expect(f.sleep).toHaveBeenCalledTimes(2);
  expect(existsSync(f.partial)).toBe(false);
});

test.each([
  "main.go:2:1: undefined: wire",
  "go: missing go.sum entry for module providing package example.org/wire",
  `reading ${moduleUrl}.zip: 404 Not Found`,
  `Get "${moduleUrl}.mod": tls: failed to verify certificate`,
  'Get "https://api.example.org/": i/o timeout',
  `${timeout}\nverifying example.org/wire@v1.0.0: checksum mismatch`,
])("does not retry a permanent or unrelated failure (%s)", async (message) => {
  const f = fixture([message]);
  await expect(f.build()).rejects.toThrow("go build exited 1");
  expect(f.attempts()).toBe(1);
  expect(f.sleep).not.toHaveBeenCalled();
  expect(existsSync(f.partial)).toBe(false);
});
