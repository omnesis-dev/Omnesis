// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, describe } from "vitest";
import { CliError, isFetchConnectionError } from "@omnesis/cli-shared";
import { buildServiceSpec, generateLaunchdPlist, generateSystemdUnit } from "../service/units.js";
import { COMPONENT_ARGV } from "../service/types.js";
import { commitEdits, commitSwitch, checkRecovery } from "./method-files.js";
import { rebindUnit } from "./method-switch.js";
import { serviceStoreEnvironment } from "./service-definitions.js";
import { checkVersion, launcherVersion, methodName } from "./method-target.js";
import { captureRegularFile } from "./package-migration-files.js";

const config = "/private/test library";
const launchers = {
  source: "/home/example/.local/bin/omnesis",
  brew: "/home/linuxbrew/.linuxbrew/opt/omnesis/libexec/bin/omnesis",
  apt: "/usr/bin/omnesis",
  npm: "/home/example/npm prefix/bin/omnesis",
};

for (const platform of ["linux", "darwin"] as const) {
  for (const component of ["gateway", "collector"] as const) {
    describe(platform + " " + component, () => {
      function unit(command: string, nodeBinDir: string) {
        const spec = buildServiceSpec({
          component,
          configDir: config,
          exec: [command, ...COMPONENT_ARGV[component]],
          extraEnv: { OMNESIS_GATEWAY_PORT: "18682", CUSTOM: "kept", OMNESIS_SECRET_STORE: "file" },
          platform,
          homeDir: "/home/example",
          nodeBinDir,
          passphraseFilePath: "/secure/key file",
        });
        return platform === "linux" ? generateSystemdUnit(spec) : generateLaunchdPlist(spec);
      }
      test("offline backup reads service store locations", () => {
        const content = unit(launchers.source, "/previous/node/bin");
        expect(
          serviceStoreEnvironment(
            platform,
            content,
            "OMNESIS_DB_PATH=/srv/private/gateway.db\nUNRELATED=ignored",
          ),
        ).toEqual({ OMNESIS_DB_PATH: "/srv/private/gateway.db" });
        expect(() =>
          serviceStoreEnvironment(platform, content, "OMNESIS_DB_PATH=relative.db"),
        ).toThrow();
      });
      for (const [a, from] of Object.entries(launchers)) {
        for (const [b, to] of Object.entries(launchers)) {
          if (a === b || (platform === "darwin" && [a, b].includes("apt"))) continue;
          test(
            a + " to " + b + " preserves credentials, configuration and unrelated settings",
            () => {
              const before = unit(from, "/previous/node/bin");
              const result = rebindUnit(
                platform,
                component,
                before,
                config,
                from,
                to,
                "/new/node/bin",
              );
              expect(result).toBe(unit(to, "/new/node/bin"));
            },
          );
        }
      }
      test("rejects the wrong service owner and other profiles", () => {
        const before = unit(launchers.source, "/previous/node/bin");
        expect(() =>
          rebindUnit(platform, component, before, config, launchers.brew, launchers.npm, "/bin"),
        ).toThrow();
        expect(() =>
          rebindUnit(
            platform,
            component,
            before,
            config + "2",
            launchers.source,
            launchers.npm,
            "/bin",
          ),
        ).toThrow();
      });
    });
  }
}
test("stable versions compare numerically and unknown methods fail closed", () => {
  expect(methodName("npm-platform")).toBe("npm");
  expect(() => methodName("docker")).toThrow();
  checkVersion("1.9.1", "1.10.0");
  checkVersion("1.10.0", "1.10.0");
  for (const target of ["0.99.0", "1.9.10", "1.10.0-beta", "", "1.11.0\n2.0.0"])
    expect(() => checkVersion("1.10.0", target)).toThrow();
});
test("a concurrent edit during commit restores prior files and preserves the third-party change", () => {
  const home = mkdtempSync(join(tmpdir(), "omnesis-switch-"));
  try {
    const first = join(home, "gateway"),
      second = join(home, "collector"),
      added = join(home, "launcher");
    for (const path of [first, second]) writeFileSync(path, "old");
    const edits = [first, added, second].map((path) => ({
      path,
      before: path === added ? null : captureRegularFile(path),
      after: "new",
      mode: 0o600,
    }));
    writeFileSync(second, "operator");
    expect(() => commitEdits(edits)).toThrow();
    expect(readFileSync(first, "utf8")).toBe("old");
    expect(existsSync(added)).toBe(false);
    expect(readFileSync(second, "utf8")).toBe("operator");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("recovery refuses a second transaction and never follows recovery file paths", () => {
  const config = mkdtempSync(join(tmpdir(), "switch-journal-"));
  try {
    const unit = join(config, "service");
    const journal = join(config, "method-switch-recovery.json");
    const changes = [{ path: unit, before: null, after: "ready", mode: 0o600 }];
    writeFileSync(journal, JSON.stringify({ files: changes }));
    expect(() => checkRecovery(config)).toThrow(/interrupted/);
    expect(() => commitSwitch(config, changes, "1.0.0", "1.0.1")).toThrow();
    expect(existsSync(unit)).toBe(false);
    rmSync(journal);
    commitSwitch(config, changes, "1.0.0", "1.0.1");
    expect(readFileSync(unit, "utf8")).toBe("ready");
    expect(existsSync(journal)).toBe(false);
  } finally {
    rmSync(config, { recursive: true, force: true });
  }
});

// Switching methods rebinds systemd and launchd services, so its launchers are POSIX programs;
// Windows cannot run the shell-script launcher this needs to hang.
test.skipIf(process.platform === "win32")(
  "a launcher that never reports its version is named, not taken for an unreachable gateway",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-launcher-"));
    try {
      const launcher = join(dir, "omnesis");
      writeFileSync(launcher, "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });
      let failure: unknown;
      try {
        launcherVersion(launcher, dir, dir, 200);
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(CliError);
      expect((failure as Error).message).toContain(
        `${launcher} --version did not finish within 0.2`,
      );
      expect(isFetchConnectionError(failure)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
