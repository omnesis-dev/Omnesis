// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { archiveRuntime } from "../runtime/archive.mjs";

const execute = promisify(execFile);
const name = "@omnesis/omnesis";
const repo = fileURLToPath(new URL("../../", import.meta.url));

// Use npm's archive layout but never publish. Each launcher reports the installed manifest's version.
async function launcher(home, version, registry) {
  const staging = join(home, version);
  const pkg = join(staging, "package");
  mkdirSync(join(pkg, "bin"), { recursive: true });
  const manifest = {
    name,
    version,
    bin: { omnesis: "bin/omnesis.cjs" },
    scripts: { postinstall: "exit 97" },
  };
  writeFileSync(join(pkg, "package.json"), JSON.stringify(manifest));
  writeFileSync(
    join(pkg, "bin/omnesis.cjs"),
    '#!/usr/bin/env node\nif (process.argv[2] !== "--version") process.exit(1);\nprocess.stdout.write(require("../package.json").version + "\\n");\n',
    { mode: 0o755 },
  );
  const file = join(home, version + ".tgz");
  await archiveRuntime(staging, file);
  const integrity = "sha512-" + createHash("sha512").update(readFileSync(file)).digest("base64");
  return { ...manifest, dist: { tarball: registry + name + "/-/" + version + ".tgz", integrity } };
}

// npm runs synchronously in the CLI. Keep the registry on the parent's event loop.
const exercise = `
  import assert from "node:assert/strict";
  import { writeFileSync } from "node:fs";
  import { detectInstallMethod } from "@omnesis/core/release-check";
  import { distributionService } from "./packages/cli/src/service/distribution.ts";
  import { packageManager } from "./packages/cli/src/update/package-manager.ts";

  const [entry, moved] = process.argv.slice(1);
  const install = detectInstallMethod(entry);
  assert.equal(install.method, "npm-platform");
  const manager = packageManager(install, distributionService(entry));
  assert.equal(manager.version(), "1.0.0");
  const plan = await manager.plan(true);
  assert.equal(plan.target, "2.0.0");
  assert.equal(manager.version(), "1.0.0");
  writeFileSync(moved, "moved");
  await plan.apply();
  assert.equal(manager.version(), "2.0.0");
  await assert.rejects(manager.plan(false), /stable release/);
`;

// npm releases differ in the JSON shape of a single version returned by npm view.
test.skipIf(process.platform === "win32").each(
  [
    [
      "project",
      join(dirname(createRequire(import.meta.url).resolve("npm/package.json")), "bin/npm-cli.js"),
    ],
    ["invoking", process.env.npm_execpath],
  ].filter(([, cli]) => cli),
)(
  "%s npm updates the original global prefix to the reviewed version even when latest moves",
  async (_label, cli) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "omnesis npm update ")));
    const prefix = join(home, "original prefix");
    const moved = join(home, "tag moved");
    const versions = {};
    const requests = [];
    const server = createServer((request, response) => {
      const path = request.url.slice(1).split("?")[0].replace(/%2f/giu, "/");
      requests.push(request.method + " " + path);
      response.setHeader("Cache-Control", "no-store");
      if (request.method === "GET" && path === name) {
        response.setHeader("Content-Type", "application/json");
        const latest = existsSync(moved) ? "3.0.0-rc.1" : "2.0.0";
        response.end(JSON.stringify({ name, versions, "dist-tags": { latest } }));
      } else if (request.method === "GET" && path === name + "/-/2.0.0.tgz") {
        response.end(readFileSync(join(home, "2.0.0.tgz")));
      } else response.writeHead(404).end();
    });
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const registry = `http://127.0.0.1:${server.address().port}/`;
      for (const version of ["1.0.0", "2.0.0", "3.0.0-rc.1"])
        versions[version] = await launcher(home, version, registry);
      const env = {
        HOME: home,
        PATH: process.env.PATH,
        OMNESIS_CONFIG_DIR: join(home, "config"),
        OMNESIS_TELEMETRY: "off",
        OMNESIS_RUNTIME_MODE: "test",
        OMNESIS_GATEWAY_URL: "https://127.0.0.1:1",
        npm_config_prefix: join(home, "other prefix"),
        npm_config_globalconfig: join(home, "empty.npmrc"),
        npm_config_userconfig: join(home, ".npmrc"),
      };
      writeFileSync(
        env.npm_config_userconfig,
        `registry=${registry}\n@omnesis:registry=${registry}\nfetch-retries=0\naudit=false\nfund=false\nupdate-notifier=false\n`,
      );
      const runtime = join(home, "runtime");
      const npm = dirname(dirname(realpathSync(cli)));
      mkdirSync(join(runtime, "lib/node_modules"), { recursive: true });
      symlinkSync(npm, join(runtime, "lib/node_modules/npm"));
      await execute(
        process.execPath,
        [
          join(npm, "bin/npm-cli.js"),
          "install",
          "--global",
          "--ignore-scripts",
          "--prefix",
          prefix,
          join(home, "1.0.0.tgz"),
        ],
        { cwd: home, env, timeout: 15000 },
      );
      const command = join(prefix, "bin/omnesis");
      const entry = join(runtime, "packages/cli/dist/index.js");
      mkdirSync(dirname(entry), { recursive: true });
      writeFileSync(entry, "");
      mkdirSync(join(runtime, "bin"));
      writeFileSync(join(runtime, "bin/omnesis"), "");
      symlinkSync(process.execPath, join(runtime, "bin/node"));
      writeFileSync(
        join(runtime, "runtime.json"),
        JSON.stringify({ format: 1, productVersion: "1.0.0" }),
      );
      writeFileSync(
        join(runtime, "omnesis-distribution.json"),
        JSON.stringify({
          format: 1,
          method: "npm-platform",
          launcher: realpathSync(command),
          node: realpathSync(process.execPath),
        }),
      );
      await execute(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "--eval", exercise, entry, moved],
        { cwd: repo, env, timeout: 30000 },
      );
      expect(
        (await execute(command, ["--version"], { cwd: home, env, timeout: 5000 })).stdout.trim(),
      ).toBe("2.0.0");
      expect(existsSync(join(env.npm_config_prefix, "bin/omnesis"))).toBe(false);
      expect(requests).toContain("GET " + name);
      expect(requests.filter((request) => request !== "GET " + name)).toEqual([
        "GET " + name + "/-/2.0.0.tgz",
      ]);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      rmSync(home, { recursive: true, force: true });
    }
  },
  60_000,
);
