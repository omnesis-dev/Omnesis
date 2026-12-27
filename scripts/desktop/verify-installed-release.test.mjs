// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { afterEach, expect, test, vi } from "vitest";
import { desktopArtifactName, writeDesktopArtifact } from "../release/desktop-artifacts.mjs";
import { verifyInstalledRelease } from "./verify-installed-release.mjs";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(architecture = "arm64") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "installer-test-")));
  roots.push(root);
  const binding = { version: "1.2.3", sha: "b".repeat(40), architecture, team: "DEMO123456", root };
  const directory = join(root, "desktop-artifacts");
  mkdirSync(directory);
  const image = join(directory, desktopArtifactName(binding.version, architecture));
  writeFileSync(image, "invented installer");
  writeDesktopArtifact(directory, { ...binding, notarized: true });
  const events = [];
  const run = vi.fn((tool, args) => {
    if (args[0] === "attach") {
      events.push("attach");
      mkdirSync(join(args[args.indexOf("-mountpoint") + 1], "Omnesis.app"), { recursive: true });
    } else if (tool === "/usr/bin/ditto") {
      events.push("copy");
      const content = join(args[1], "Contents");
      const runtime = join(content, "Resources/runtime");
      mkdirSync(runtime, { recursive: true });
      writeFileSync(
        join(runtime, "desktop-runtime.json"),
        JSON.stringify({ productVersion: "1.2.3", architecture }),
      );
      for (const base of [
        content,
        join(content, "Library/LoginItems/OmnesisBackground.app/Contents"),
      ]) {
        mkdirSync(base, { recursive: true });
        writeFileSync(join(base, "Info.plist"), "test");
      }
    } else if (args[0] === "detach") events.push("detach");
    else if (tool === "/usr/sbin/spctl") events.push(args[2]);
    else if (args[0] === "-extract") return "1.2.3\n";
    else if (args[0] === "-convert")
      return JSON.stringify({
        CFBundleIdentifier: args.at(-1).includes("LoginItems")
          ? "dev.omnesis.desktop.background"
          : "dev.omnesis.desktop",
        OmnesisBuildConfiguration: "Release",
      });
  });
  const smoke = vi.fn(async () => {
    events.push("welcome");
  });
  return { binding, run, smoke, events, image };
}

test.each(["arm64", "x64"])(
  "checks the installed %s copy after detaching the image",
  async (architecture) => {
    const f = fixture(architecture);
    await verifyInstalledRelease(f.binding, f.run, f.smoke);
    expect(f.events).toEqual(["open", "attach", "copy", "detach", "execute", "welcome"]);
    expect(f.run).toHaveBeenCalledWith(
      "/usr/bin/hdiutil",
      expect.arrayContaining(["attach", "-readonly", f.image]),
    );
    const app = f.run.mock.calls.find(([tool]) => tool === "/usr/bin/ditto")[1][1];
    expect(f.run).toHaveBeenCalledWith("/usr/bin/lipo", [
      join(app, "Contents/MacOS/Omnesis"),
      "-verify_arch",
      architecture === "x64" ? "x86_64" : "arm64",
    ]);
    expect(f.smoke).toHaveBeenCalledWith(join(app, "Contents/Resources/runtime"));
    for (const target of [f.image, app]) {
      expect(f.run).toHaveBeenCalledWith("/usr/bin/xcrun", ["stapler", "validate", target]);
      expect(f.run).toHaveBeenCalledWith("/usr/bin/codesign", [
        "--verify",
        ...(target === app ? [] : ["--strict"]),
        expect.stringContaining(f.binding.team),
        target,
      ]);
    }
  },
);

test("rejects changed bytes before mounting", async () => {
  const f = fixture();
  writeFileSync(f.image, "changed");
  await expect(verifyInstalledRelease(f.binding, f.run, f.smoke)).rejects.toThrow(/checksum/);
  expect(f.run).not.toHaveBeenCalled();
});

test.each(["copy", "detach", "Gatekeeper", "version"])(
  "a %s failure blocks execution",
  async (failure) => {
    const f = fixture();
    const run = (tool, args) => {
      if (
        (failure === "copy" && tool === "/usr/bin/ditto") ||
        (failure === "detach" && args[0] === "detach") ||
        (failure === "Gatekeeper" && args[2] === "execute")
      )
        throw new Error(failure);
      if (failure === "version" && args[0] === "-extract") return "1.2.2";
      return f.run(tool, args);
    };
    await expect(verifyInstalledRelease(f.binding, run, f.smoke)).rejects.toThrow(failure);
    if (failure === "copy") expect(f.events).toContain("detach");
    expect(f.smoke).not.toHaveBeenCalled();
  },
);

test("release verification runs after cleanup and before either upload, without credentials", () => {
  const { steps } = parse(
    readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8"),
  ).jobs.desktop;
  const index = steps.findIndex(
    (step) => step.run === "node scripts/desktop/verify-installed-release.mjs",
  );
  expect(steps[index - 1].run).toContain("--mode cleanup");
  expect(steps[index].if).toBeUndefined();
  expect(steps[index]["continue-on-error"]).toBeUndefined();
  expect(JSON.stringify(steps[index])).not.toContain("secrets.");
  expect(index).toBeLessThan(steps.findIndex((step) => step.uses?.includes("upload-artifact")));
});
