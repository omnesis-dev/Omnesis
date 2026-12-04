// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import { assertPublishedTargetNode } from "./package-node.js";
import type { CommandRunner } from "../commands/update.js";

const engines = { node: ">=24.22.1 <25 || >=26.12.1" };
describe("published target Node requirements", () => {
  it.each([
    ["24.0.0", false],
    ["24.21.0", false],
    ["24.22.0", false],
    ["24.22.1", true],
    ["24.23.0", true],
    ["25.0.0", false],
    ["26.12.0", false],
    ["26.12.1", true],
    ["26.13.0", true],
    ["27.0.0", true],
    ["24.22.1-rc.1", false],
  ])("checks Node %s against immutable target engines", async (version, accepted) => {
    const run = vi
      .fn<CommandRunner>()
      .mockResolvedValueOnce({ code: 0, stdout: JSON.stringify(engines) })
      .mockResolvedValueOnce({ code: 0, stdout: `${version}\n` });
    const check = assertPublishedTargetNode(run, "0.9.0", "https://registry.example.org");
    if (accepted) await expect(check).resolves.toBeUndefined();
    else await expect(check).rejects.toThrow("Packages and services have not been changed");
    expect(run.mock.calls[0]).toEqual([
      {
        command: "npm",
        args: [
          "view",
          "omnesis@0.9.0",
          "engines",
          "--json",
          "--registry",
          "https://registry.example.org",
        ],
      },
      "capture",
    ]);
  });
  it.each(["", "invalid", "{}", '{"node": "invalid"}', '{"node":""}', '{"node":" "}'])(
    "fails closed on invalid registry engines %s",
    async (stdout) => {
      const run = vi.fn<CommandRunner>().mockResolvedValue({ code: 0, stdout });
      await expect(assertPublishedTargetNode(run, "0.9.0")).rejects.toThrow("Could not read");
      expect(run).toHaveBeenCalledTimes(1);
    },
  );
  it("reports inaccessible target metadata without probing Node", async () => {
    const run = vi.fn<CommandRunner>().mockResolvedValue({ code: 1, stdout: "" });
    await expect(assertPublishedTargetNode(run, "0.9.0")).rejects.toThrow(
      "Could not read the target package",
    );
    expect(run).toHaveBeenCalledTimes(1);
  });
  it("reports a failed registry command without host effects", async () => {
    const run = vi.fn<CommandRunner>().mockRejectedValue(new Error("npm unavailable"));
    await expect(assertPublishedTargetNode(run, "0.9.0")).rejects.toThrow(
      "Could not read the target package",
    );
  });
  it("honors older published targets' own requirements", async () => {
    const run = vi
      .fn<CommandRunner>()
      .mockResolvedValueOnce({ code: 0, stdout: '{"node":">=24.0.0"}' })
      .mockResolvedValueOnce({ code: 0, stdout: "24.15.0" });
    await expect(assertPublishedTargetNode(run, "0.8.1")).resolves.toBeUndefined();
  });
});
