// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MANAGED_INSTALLATION_FILE, type ManagedInstallation } from "@omnesis/core";
import { telemetryInstallMethod } from "./install-method.js";
import type { DetectFs } from "@omnesis/core/release-check";

/** A POSIX filesystem holding only these files. */
function files(entries: Record<string, string>): DetectFs {
  return {
    realpath: (path) => path,
    exists: (path) => path in entries,
    readFile: (path) => {
      const value = entries[path];
      if (value === undefined) throw new Error("ENOENT");
      return value;
    },
  };
}

function runtime(root: string, receipt: Record<string, unknown>): Record<string, string> {
  return {
    [join(root, "bin", "node")]: "",
    [join(root, "bin", "omnesis")]: "",
    [join(root, "runtime.json")]: JSON.stringify({ format: 1, productVersion: "1.2.3" }),
    [join(root, "omnesis-distribution.json")]: JSON.stringify({ format: 1, ...receipt }),
  };
}

describe.skipIf(process.platform === "win32")("telemetry install method", () => {
  let configDir: string;
  beforeEach(() => {
    configDir = mkdtempSync(join(tmpdir(), "omnesis-telemetry-method-"));
  });
  afterEach(() => rmSync(configDir, { recursive: true, force: true }));

  const detect = (argv1: string, entries: Record<string, string>, env: NodeJS.ProcessEnv = {}) =>
    telemetryInstallMethod({ configDir, argv1, env, fs: files(entries) });

  const root = "/opt/omnesis";
  const entry = `${root}/packages/cli/dist/index.js`;

  it.each([
    [{ method: "brew" }, "brew-formula"],
    [{ method: "apt" }, "apt"],
    [{ method: "archive" }, "archive"],
    [
      {
        method: "npm-platform",
        launcher: "/usr/lib/node_modules/@omnesis/omnesis/bin/omnesis.cjs",
        node: "/usr/bin/node",
      },
      "npm",
    ],
    [{ method: "private-channel" }, "unknown"],
  ])("maps the packaged runtime receipt %j to %s", (receipt, expected) => {
    expect(detect(entry, runtime(root, receipt))).toBe(expected);
  });

  it("recognises a global npm package and a source checkout", () => {
    expect(detect("/usr/lib/node_modules/omnesis/dist/index.js", {})).toBe("npm");
    expect(
      detect("/src/omnesis/packages/cli/src/index.ts", {
        "/src/omnesis/package.json": JSON.stringify({ name: "omnesis" }),
        "/src/omnesis/.git": "",
      }),
    ).toBe("source");
  });

  it("reports docker only when the running program is an Omnesis image", () => {
    const image = "/app/packages/gateway/dist/index.js";
    expect(detect(image, {}, { OMNESIS_IMAGE_RUNTIME: "1" })).toBe("docker");
    expect(detect(image, {})).toBe("unknown");
    // A marker left in the configuration directory says nothing about this process.
    writeFileSync(join(configDir, "install-method"), "docker\n");
    writeFileSync(join(configDir, "docker-compose.yml"), "services: {}\n");
    expect(detect(entry, runtime(root, { method: "apt" }))).toBe("apt");
  });

  it("the published images declare the runtime this detection reads", () => {
    const dockerfile = readFileSync(new URL("../../../../Dockerfile", import.meta.url), "utf8");
    const base = dockerfile.split(" AS runtime-base")[1]?.split("\nFROM ")[0];
    expect(base).toContain("OMNESIS_IMAGE_RUNTIME=1");
  });

  it("separates the desktop app from its Homebrew cask, and needs the app's declaration", () => {
    const env = { OMNESIS_DESKTOP_MANAGED: "1", OMNESIS_CONFIG_DIR: configDir };
    const app = "/Applications/Omnesis.app/runtime/node_modules/omnesis/dist/index.js";
    expect(detect(app, {}, env)).toBe("npm");
    const declaration: ManagedInstallation = {
      version: 1,
      by: "the example app",
      owns: [{ kind: "runtime" }],
    };
    writeFileSync(join(configDir, MANAGED_INSTALLATION_FILE), JSON.stringify(declaration));
    expect(detect(app, {}, env)).toBe("desktop");
    expect(detect(app, { "/opt/homebrew/Caskroom/omnesis": "" }, env)).toBe("brew-cask");
    expect(detect(app, { "/usr/local/Caskroom/omnesis": "" }, env)).toBe("brew-cask");
    // A cask on the same Mac does not describe a gateway the app did not start.
    expect(detect(app, { "/opt/homebrew/Caskroom/omnesis": "" })).toBe("npm");
  });
});
