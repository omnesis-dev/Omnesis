// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `devices pair --ttl` and `pair --code-file`: the two pieces an unattended
 * install needs — a code that lives long enough to be handed over, printed
 * (with `--json`) as something a script can read, and redeemed without ever
 * being on a command line.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  createWindowsPrivateFileSync,
  secureWindowsPrivatePathSync,
} from "@omnesis/platform/windows-private-file";

const directory = mkdtempSync(join(tmpdir(), "omnesis-pair-code-"));
process.env.OMNESIS_CONFIG_DIR = join(directory, "config");

const { execWindowsJob } = await import("@omnesis/core");

const { devicesCommand, MAX_PAIRING_TTL_MS, parsePairingTtl, readPairingCodeFile } =
  await import("./devices.js");

type Runnable = { run: (ctx: unknown) => Promise<void> };

const CODE = "35168AE493";
const DEVICE_ID = "3f6a1c2e-5b7d-4e8f-9a0b-1c2d3e4f5a6b";
const TOKEN_ID = "7c8d9e0f-1a2b-4c3d-8e9f-0a1b2c3d4e5f";

async function sub(name: string): Promise<Runnable & { cmd: unknown }> {
  const all = (await devicesCommand.subCommands!) as Record<string, Runnable>;
  return Object.assign(all[name]!, { cmd: all[name] });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("devices pair --ttl", () => {
  it("accepts a duration with a unit, up to two hours", () => {
    expect(parsePairingTtl("30m")).toBe(30 * 60 * 1000);
    expect(parsePairingTtl("2h")).toBe(MAX_PAIRING_TTL_MS);
    expect(parsePairingTtl("90s")).toBe(90 * 1000);
  });

  it("refuses longer than two hours, shorter than a minute, or no unit", () => {
    expect(() => parsePairingTtl("3h")).toThrow(/from 1m to 2h/);
    expect(() => parsePairingTtl("121m")).toThrow(/from 1m to 2h/);
    expect(() => parsePairingTtl("30s")).toThrow(/from 1m to 2h/);
    expect(() => parsePairingTtl("1800000")).toThrow(/not a duration/);
    expect(() => parsePairingTtl("soon")).toThrow(/not a duration/);
  });

  it("asks the gateway for that lifetime", async () => {
    const request = vi
      .fn()
      .mockResolvedValue(
        Response.json({ pairingCode: CODE, scopes: ["read"], expiresAt: Date.now() + 1_800_000 }),
      );
    vi.stubGlobal("fetch", request);
    vi.stubEnv("OMNESIS_TOKEN", `omn_${"a".repeat(32)}`);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const pair = await sub("pair");
    await pair.run({ args: { kind: "collector", ttl: "30m" }, rawArgs: [], cmd: pair.cmd });
    const body = JSON.parse((request.mock.calls[0]?.[1] as { body: string }).body) as unknown;
    expect(body).toEqual({ kind: "collector", ttlMs: 30 * 60 * 1000 });
  });

  it("refuses an over-long lifetime before asking the gateway", async () => {
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    const pair = await sub("pair");
    await expect(
      pair.run({ args: { kind: "collector", ttl: "1d" }, rawArgs: [], cmd: pair.cmd }),
    ).rejects.toThrow(/from 1m to 2h/);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("devices pair --ttl --json", () => {
  it("prints the gateway's pairing record with the code and its later expiry, and nothing else", async () => {
    const expiresAt = Date.UTC(2026, 10, 1, 15, 30, 0);
    const record = { pairingCode: CODE, kind: "collector", scopes: ["read"], expiresAt };
    const request = vi.fn().mockResolvedValue(Response.json(record));
    vi.stubGlobal("fetch", request);
    vi.stubEnv("OMNESIS_TOKEN", `omn_${"a".repeat(32)}`);
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    const pair = await sub("pair");
    await pair.run({
      args: { kind: "collector", ttl: "2h", json: true },
      rawArgs: [],
      cmd: pair.cmd,
    });
    const body = JSON.parse((request.mock.calls[0]?.[1] as { body: string }).body) as unknown;
    expect(body).toEqual({ kind: "collector", ttlMs: MAX_PAIRING_TTL_MS });
    expect(JSON.parse(lines.join("\n"))).toEqual(record);
  });
});

describe("pair --code-file", () => {
  function codeFile(name: string, mode: number, content = `${CODE}\n`): string {
    const path = join(directory, name);
    if (process.platform === "win32") {
      secureWindowsPrivatePathSync(directory, "directory");
      createWindowsPrivateFileSync(path, Buffer.from(content));
    } else {
      writeFileSync(path, content, { mode });
      chmodSync(path, mode);
    }
    return path;
  }

  it("reads an owner-only file, trimmed", () => {
    expect(readPairingCodeFile(codeFile("owner", 0o600))).toBe(CODE);
  });

  it("refuses a file other users can read", async () => {
    const shared = codeFile("shared", 0o644);
    const group = codeFile("group", 0o640);
    if (process.platform === "win32") {
      for (const path of [shared, group]) {
        await execWindowsJob(
          join(process.env.SystemRoot!, "System32", "icacls.exe"),
          [path, "/grant", "*S-1-1-0:(R)"],
          { timeout: 20_000 },
        );
      }
    }
    const refusal = process.platform === "win32" ? /EPRIVATE/ : /open to other users/;
    expect(() => readPairingCodeFile(shared)).toThrow(refusal);
    expect(() => readPairingCodeFile(group)).toThrow(refusal);
  }, 60_000);

  it("refuses a symlink, even to an owner-only file", () => {
    const target = codeFile("target", 0o600);
    const link = join(directory, "link");
    symlinkSync(target, link);
    expect(() => readPairingCodeFile(link)).toThrow(
      process.platform === "win32" ? /EPRIVATE/ : /ELOOP|EMLINK|not a regular file/,
    );
  });

  it.runIf(process.platform === "win32")("refuses a junction in the path to a private file", () => {
    const folder = join(directory, "private-folder");
    mkdirSync(folder);
    secureWindowsPrivatePathSync(folder, "directory");
    const target = join(folder, "pair-code");
    createWindowsPrivateFileSync(target, Buffer.from(CODE));
    expect(readPairingCodeFile(target)).toBe(CODE);
    const alias = join(directory, "folder-alias");
    symlinkSync(folder, alias, "junction");
    expect(() => readPairingCodeFile(join(alias, "pair-code"))).toThrow(/EPRIVATE/);
  });

  it.runIf(process.platform === "win32")(
    "refuses a private file larger than the native read bound",
    () => {
      const target = codeFile("too-large", 0o600, `${CODE}${" ".repeat(16_384)}`);
      expect(() => readPairingCodeFile(target)).toThrow(/EPRIVATE/);
    },
  );

  it("refuses something that isn't a regular file", () => {
    const dir = join(directory, "a-directory");
    mkdirSync(dir, { mode: 0o700 });
    expect(() => readPairingCodeFile(dir)).toThrow(/not a regular file|EISDIR|EPRIVATE/);
  });

  it("refuses a missing file without quoting anything from it", () => {
    expect(() => readPairingCodeFile(join(directory, "absent"))).toThrow(/ENOENT/);
  });

  it("redeems the code it read, which no argument carried", async () => {
    const request = vi.fn().mockResolvedValue(
      Response.json({
        device: { id: DEVICE_ID, name: "field-station", kind: "collector" },
        tokenId: TOKEN_ID,
        token: `omn_${"0123456789abcdef".repeat(2)}`,
        scopes: ["read"],
      }),
    );
    vi.stubGlobal("fetch", request);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const redeem = await sub("redeem");
    await redeem.run({
      args: { "code-file": codeFile("redeem", 0o600), "gateway-url": "http://127.0.0.1:17699" },
      rawArgs: [],
      cmd: redeem.cmd,
    });
    const [url, init] = request.mock.calls.at(-1) as [string, { body: string }];
    expect(url).toBe("http://127.0.0.1:17699/devices/pair");
    expect((JSON.parse(init.body) as { pairingCode: string }).pairingCode).toBe(CODE);
  });

  it("reads the code from standard input for -", () => {
    const module = new URL("./devices.ts", import.meta.url).href;
    const script =
      `const { readPairingCodeFile } = await import(${JSON.stringify(module)});` +
      `process.stdout.write(JSON.stringify(readPairingCodeFile("-")));`;
    const run = spawnSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "--eval", script],
      {
        input: `  ${CODE}\n`,
        encoding: "utf8",
        env: { ...process.env, OMNESIS_CONFIG_DIR: join(directory, "stdin-config") },
        timeout: 60_000,
      },
    );
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toBe(CODE);
  });

  it("refuses a code given both ways", async () => {
    const redeem = await sub("redeem");
    await expect(
      redeem.run({
        args: { code: CODE, "code-file": codeFile("both", 0o600) },
        rawArgs: [],
        cmd: redeem.cmd,
      }),
    ).rejects.toThrow(/not both/);
  });
});
