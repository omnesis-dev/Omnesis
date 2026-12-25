// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseWireOptions } from "../upgrade-compat/wire-run.mjs";
import {
  isolatedEnvironment,
  loopbackUrl,
  launchProcess,
  checkoutLoader,
} from "../upgrade-compat/wire-process.mjs";

describe("cross-version wire probe admission", () => {
  test("requires separate explicitly named checkout and scratch paths", () => {
    expect(
      parseWireOptions([
        "--baseline-checkout",
        "/old",
        "--candidate-checkout",
        "/new",
        "--output",
        "/scratch",
      ]),
    ).toEqual({ baselineCheckout: "/old", candidateCheckout: "/new", output: "/scratch" });
    for (const args of [
      [],
      ["--baseline-checkout", "old"],
      ["--baseline-checkout", "/old", "--candidate-checkout", "/new"],
      [
        "--baseline-checkout",
        "/old",
        "--candidate-checkout",
        "/new",
        "--output",
        "/scratch",
        "--output",
        "/other",
      ],
    ]) {
      expect(() => parseWireOptions(args)).toThrow();
    }
  });

  test.each([
    "https://gateway.example.org:17601",
    "http://127.0.0.1:17601",
    "https://localhost:7600",
    "https://localhost",
    "https://127.0.0.1:443",
  ])("refuses an address outside an isolated HTTPS test gateway: %s", (url) => {
    expect(() => loopbackUrl(url)).toThrow("isolated HTTPS loopback gateway");
  });

  test("accepts only the test gateway origin", () => {
    expect(loopbackUrl("https://127.0.0.1:17601/path")).toBe("https://127.0.0.1:17601");
  });

  test("pins test runtime authority and removes inherited Omnesis secrets/configuration", () => {
    const original = {
      mode: process.env.OMNESIS_RUNTIME_MODE,
      config: process.env.OMNESIS_CONFIG_DIR,
      relay: process.env.OMNESIS_CLOUD_RELAY_URL,
    };
    try {
      process.env.OMNESIS_RUNTIME_MODE = "production";
      process.env.OMNESIS_CONFIG_DIR = "/fictional-live-config";
      process.env.OMNESIS_CLOUD_RELAY_URL = "https://relay.example.org";
      const env = isolatedEnvironment("/scratch");
      expect(env.OMNESIS_RUNTIME_MODE).toBe("test");
      expect(env.OMNESIS_TELEMETRY).toBe("off");
      expect(env.OMNESIS_E2E_DISABLE_DEFAULT_RELAY).toBe("1");
      expect(env.OMNESIS_CONFIG_DIR).toBeUndefined();
      expect(env.OMNESIS_CLOUD_RELAY_URL).toBeUndefined();
      expect(process.env.OMNESIS_CONFIG_DIR).toBe("/fictional-live-config");
    } finally {
      for (const [key, value] of Object.entries({
        OMNESIS_RUNTIME_MODE: original.mode,
        OMNESIS_CONFIG_DIR: original.config,
        OMNESIS_CLOUD_RELAY_URL: original.relay,
      })) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

test("the standalone entry validates arguments before starting any service", () => {
  const result = spawnSync(
    process.execPath,
    [resolve(import.meta.dirname, "../upgrade-compat/wire-run.mjs"), "--output", "/scratch"],
    { encoding: "utf8" },
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("--baseline-checkout");
  expect(result.stderr).not.toContain("ReferenceError");
});

test("owned actors are terminated and their exit is observed", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omnesis-wire-lifecycle-"));
  let actor;
  try {
    const ready = join(directory, "ready");
    const stopped = join(directory, "stopped");
    const entry = join(directory, "actor.mjs");
    // The handler is installed before the actor announces it is ready, so a
    // stop sent the moment `ready` appears always reaches it.
    await writeFile(
      entry,
      `import {writeFileSync} from "node:fs"; process.on("SIGTERM",()=>{writeFileSync(${JSON.stringify(stopped)}, "stopped"); process.exit(0);}); setInterval(()=>{}, 1000); writeFileSync(${JSON.stringify(ready)}, "ready");`,
    );
    actor = await launchProcess(resolve(import.meta.dirname, "../.."), entry, [], directory);
    await vi.waitFor(async () => expect(await readFile(ready, "utf8")).toBe("ready"), {
      timeout: 10_000,
    });
    await actor.stop();
    if (process.platform === "win32") {
      // Windows terminates directly rather than dispatching the POSIX signal handler.
      expect(await actor.closed).toEqual({ code: null, signal: "SIGTERM" });
      await expect(readFile(stopped, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    } else {
      expect(await actor.closed).toEqual({ code: 0, signal: null });
      expect(await readFile(stopped, "utf8")).toBe("stopped");
    }
    await actor.stop();
  } finally {
    await actor?.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);

test("the checkout-loaded actor executes its entry under tsx rather than exiting silently", () => {
  const checkout = resolve(import.meta.dirname, "../..");
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      checkoutLoader(checkout),
      resolve(import.meta.dirname, "../upgrade-compat/wire-actor.mjs"),
    ],
    { encoding: "utf8" },
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Wire actor requires absolute checkout, input and output paths");
});
