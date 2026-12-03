// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn } from "node:child_process";
import { afterEach, describe, expect, test, vi } from "vitest";
import { bridge, runBridge } from "./session.js";

// Substitute only the interpreter command. Real owned subprocess pipes,
// environment filtering, output bounds, cancellation and parsing stay live.
vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: vi.fn((file: string, args: string[], options: Parameters<typeof actual.spawn>[2]) => {
      if (!file.startsWith("fixture-slack-transport:")) return actual.spawn(file, args, options);
      const mode = file.split(":")[1];
      const script = `
        let input = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", chunk => input += chunk);
        process.stdin.on("end", () => {
          const mode = process.argv[1];
          if (mode === "hold") { setTimeout(() => process.exit(0), 30000); return; }
          if (mode === "large") { process.stdout.write(JSON.stringify({padding: "x".repeat(1024 * 1024 + 1)})); return; }
          if (mode === "invalid") { process.stdout.write("not JSON"); return; }
          process.stdout.write(JSON.stringify({ request: JSON.parse(input), env: Object.keys(process.env) }));
        });
      `;
      return actual.spawn(process.execPath, ["--input-type=module", "-e", script, mode!], options);
    }),
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

const config = (mode = "success") => ({
  root: "fictional-helper-root",
  python: `fixture-slack-transport:${mode}`,
  sources: ["slack:fictional"],
  userAgents: { slack: "fictional-agent" },
});

describe("portable private helper transport", () => {
  test("sends the exact request through real pipes without inherited secrets", async () => {
    vi.stubEnv("OMNESIS_KEYRING_PASSPHRASE", "fictional-private-value");
    vi.stubEnv("PYTHONPATH", "fictional-injected-path");
    const value = (await runBridge(config(), "list")) as { request: unknown; env: string[] };
    expect(value.request).toEqual({
      root: "fictional-helper-root",
      operation: "list",
      sources: ["slack:fictional"],
      userAgents: { slack: "fictional-agent" },
    });
    expect(value.env).toContain("PYTHONDONTWRITEBYTECODE");
    expect(value.env).not.toContain("OMNESIS_KEYRING_PASSPHRASE");
    expect(value.env).not.toContain("PYTHONPATH");
  });

  test.each(["large", "invalid"])("refuses %s output from a real subprocess", async (mode) => {
    await expect(runBridge(config(mode), "collect")).rejects.toMatchObject({ kind: "transient" });
  });

  test("retains cancellation instead of converting it to a source failure", async () => {
    const controller = new AbortController();
    const pending = runBridge(config("hold"), "collect", controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  test.skipIf(process.platform === "darwin")(
    "rejects source collection outside macOS before starting a helper",
    async () => {
      await expect(bridge(config(), "list")).rejects.toMatchObject({ kind: "permission" });
      expect(spawn).not.toHaveBeenCalled();
    },
  );
});
