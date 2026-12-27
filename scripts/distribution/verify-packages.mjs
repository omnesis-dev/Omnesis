// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Qualify one target's actual staged archive. No remote registry, system
 * service, root installation, live gateway or user configuration is needed.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { "runtime-cli": { type: "string" }, input: { type: "string" } },
});
if (!values.input) throw new Error("Provide --input DIR containing the host's release archive");
const input = resolve(values.input);
const { version } = JSON.parse(
  readFileSync(new URL("../../packages/cli/package.json", import.meta.url), "utf8"),
);
const target = `${process.platform}-${process.arch}`;
const packager = fileURLToPath(new URL("./package.mjs", import.meta.url));
assert.ok(
  existsSync(join(input, `Omnesis-${version}-${target}.tar.gz`)),
  `Missing ${target} runtime`,
);

function check(kind) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-verify-")));
  const packages = join(root, "packages");
  const prefix = join(root, "install location");
  const home = join(root, "home");
  const config = join(home, "config");
  mkdirSync(home, { mode: 0o700 });
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    OMNESIS_CONFIG_DIR: config,
    OMNESIS_RUNTIME_MODE: "test",
    OMNESIS_TELEMETRY: "off",
    OMNESIS_GATEWAY_URL: "https://127.0.0.1:1",
    npm_config_offline: "true",
    npm_config_registry: "http://127.0.0.1:1/",
  };
  const run = (command, args) =>
    execFileSync(command, args, {
      cwd: home,
      env,
      encoding: "utf8",
      timeout: 15 * 60 * 1000,
      stdio: ["ignore", "pipe", "inherit"],
    }).trim();
  try {
    run(process.execPath, [packager, kind, "--input", input, "--output", packages]);
    let cli;
    if (kind === "npm") {
      run("npm", [
        "install",
        "--offline",
        "--global",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--prefix",
        prefix,
        join(packages, `omnesis-omnesis-${version}.tgz`),
      ]);
      env.OMNESIS_RUNTIME_ARCHIVE = join(input, `Omnesis-${version}-${target}.tar.gz`);
      cli = join(prefix, "bin/omnesis");
      env.PATH = dirname(process.execPath) + ":/usr/bin:/bin";
    } else {
      const arch = process.arch === "arm64" ? "arm64" : "amd64";
      run("dpkg-deb", ["--extract", join(packages, `omnesis_${version}-1_${arch}.deb`), prefix]);
      cli = join(prefix, "usr/bin/omnesis");
      env.PATH = "/usr/bin:/bin";
    }
    const firstLaunch = performance.now();
    assert.equal(run(cli, ["--version"]), version);
    process.stderr.write(
      `${kind} first --version on ${target}: ${Math.round(performance.now() - firstLaunch)}ms\n`,
    );
    delete env.OMNESIS_RUNTIME_ARCHIVE;
    for (const [role, label] of [
      ["both", "gateway and collector"],
      ["gateway", "gateway only"],
      ["collector", "collector for another gateway"],
    ]) {
      const args =
        role === "collector" ? ["--gateway-url", "https://127.0.0.1:17656"] : ["--port", "17656"];
      const plan = run(cli, ["setup", "--role", role, "--dry-run", "--no-model", ...args]);
      assert.match(plan, new RegExp("Role:\\s+" + label));
      assert.match(plan, /Delivery:\s+installed CLI/u);
      assert.match(plan, /Dry run:\s+yes/u);
      for (const name of ["omnesis.db", "collector-token", "headless-setup.json", ".env"]) {
        assert.equal(existsSync(join(config, name)), false, `Dry run wrote ${name}`);
      }
    }
    if (kind === "npm" && values["runtime-cli"]) {
      const runtime = resolve(values["runtime-cli"]);
      const smoke = fileURLToPath(new URL("../runtime/installed-smoke.mjs", import.meta.url));
      env.OMNESIS_RUNTIME_ARCHIVE = join(input, `Omnesis-${version}-${target}.tar.gz`);
      for (const [gateway, collector] of [
        [cli, runtime],
        [runtime, cli],
      ]) {
        run(process.execPath, [
          smoke,
          "--cli",
          gateway,
          "--collector-cli",
          collector,
          "--npm-role",
          gateway === cli ? "gateway" : "collector",
          "--version",
          version,
        ]);
      }
    }
    process.stdout.write(
      `Verified ${kind} ${version} on ${target}, including all setup previews.\n`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

check("npm");
if (process.platform === "linux") check("deb");
