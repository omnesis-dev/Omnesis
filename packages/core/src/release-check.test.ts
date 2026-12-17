// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  compareStableReleaseVersions,
  detectDockerInstall,
  detectInstallMethod,
  detectUpdateInstall,
  newestStableTag,
  type DetectFs,
} from "./release-check.js";

const REPO = resolve("/fixture-repository");

function fakeFs(
  files: Record<string, string>,
  real = join(REPO, "packages", "cli", "src", "index.ts"),
): DetectFs {
  return {
    realpath: () => real,
    exists: (path) => Object.hasOwn(files, path),
    readFile: (path) => {
      if (!Object.hasOwn(files, path)) throw new Error("missing");
      return files[path]!;
    },
  };
}

describe("shared release-check primitives", () => {
  test("detects the source root and a global package from the same entry evidence", () => {
    expect(
      detectInstallMethod(
        "entry",
        fakeFs({ [join(REPO, "package.json")]: '{"name":"omnesis"}', [join(REPO, ".git")]: "" }),
      ),
    ).toEqual({ method: "source", rootDir: REPO });

    expect(
      detectInstallMethod(
        "entry",
        fakeFs({}, join(resolve("/prefix"), "lib", "node_modules", "omnesis", "dist", "index.js")),
      ),
    ).toEqual({ method: "npm-global" });
  });

  test("the npm platform wrapper is not a traditional global JavaScript package", () => {
    const wrapper = join(REPO, "lib", "node_modules", "@omnesis", "omnesis", "bin", "omnesis.cjs");
    expect(detectInstallMethod(wrapper, fakeFs({}, wrapper))).toEqual({ method: "unknown" });
  });

  test("Docker's installer marker outranks entry-script detection", () => {
    const state = resolve("/fixture-state");
    const fs = fakeFs({
      [join(state, "install-method")]: "docker\n",
      [join(state, "docker-compose.yml")]: "services: {}",
    });
    expect(detectDockerInstall(state, fs)).toEqual({
      method: "docker",
      composeFile: join(state, "docker-compose.yml"),
      projectDir: state,
    });
  });

  test("only native separators identify an npm package directory", () => {
    const real = join(REPO, "lookalike\\node_modules\\omnesis\\dist\\index.js");
    expect(detectInstallMethod("entry", fakeFs({}, real))).toEqual({
      method: process.platform === "win32" ? "npm-global" : "unknown",
    });
  });

  test("orders arbitrarily large stable identifiers without numeric coercion", () => {
    expect(compareStableReleaseVersions("99999999999999999999.1.0", "9.999.999")).toBe(1);
    expect(compareStableReleaseVersions("1.2.3-beta.1", "1.2.3")).toBeNull();
    expect(
      newestStableTag("a refs/tags/v1.9.0\nb refs/tags/v2.0.0\nc refs/tags/v2.0.0-beta.1\n"),
    ).toBe("v2.0.0");
  });
});

describe("compiled distribution ownership", () => {
  const root = join(REPO, "node_modules", "omnesis", "runtime");
  const marker = join(root, "omnesis-distribution.json");
  const manifest = join(root, "runtime.json");
  const entry = join(root, "packages", "cli", "dist", "index.js");
  const runtime = {
    [manifest]: '{"format":1,"productVersion":"1.2.3"}',
    [join(root, "bin", "node")]: "",
    [join(root, "bin", "omnesis")]: "",
    [join(REPO, "install-method")]: "docker",
    [join(REPO, "docker-compose.yml")]: "services: {}",
  };
  function layout(overrides: Record<string, string>): DetectFs {
    return { ...fakeFs({ ...runtime, ...overrides }), realpath: (path) => path };
  }

  test.each(["brew", "apt", "archive", "npm-platform"])(
    "a %s receipt takes precedence over an ancestor npm package and Docker project",
    (method) => {
      const extra =
        method === "npm-platform"
          ? {
              launcher: join(
                REPO,
                "lib",
                "node_modules",
                "@omnesis",
                "omnesis",
                "bin",
                "omnesis.cjs",
              ),
              node: join(REPO, "bin", "node"),
            }
          : {};
      const fs = layout({ [marker]: JSON.stringify({ format: 1, method, ...extra }) });
      const expected = { method, rootDir: root, ...extra };
      expect(detectUpdateInstall(REPO, entry, fs)).toEqual(expected);
      for (const pkg of ["gateway", "collector"]) {
        expect(detectInstallMethod(join(root, "packages", pkg, "dist", "index.js"), fs)).toEqual(
          expected,
        );
      }
    },
  );
  test.each([
    {},
    { [marker]: "{" },
    { [marker]: '{"format":1,"method":"source"}' },
    { [marker]: '{"format":2,"method":"archive"}' },
    { [marker]: '{"format":1,"method":"npm-platform"}' },
    { [marker]: '{"format":1,"method":"apt"}', [manifest]: "null" },
  ])("invalid metadata cannot select another installation %j", (files) => {
    expect(detectUpdateInstall(REPO, entry, layout(files))).toEqual({
      method: "invalid-distribution",
    });
  });
  test("losing both metadata files cannot hand an embedded runtime to a parent installation", () => {
    const fs = layout({});
    const available = fs.exists;
    fs.exists = (path) => path !== manifest && available(path);
    fs.readFile = () => {
      throw new Error("missing");
    };
    expect(detectInstallMethod(entry, fs)).toEqual({ method: "invalid-distribution" });
  });
  test("rejects a linked receipt", () => {
    const fs = layout({ [marker]: '{"format":1,"method":"archive"}' });
    fs.realpath = (path) => (path === marker ? join(REPO, "elsewhere") : path);
    expect(detectInstallMethod(entry, fs)).toEqual({ method: "invalid-distribution" });
  });
  test("ignores unrelated ancestor metadata", () => {
    expect(
      detectInstallMethod(
        join(REPO, "lib", "tools", "index.js"),
        layout({ [join(REPO, "omnesis-distribution.json")]: '{"format":1,"method":"brew"}' }),
      ),
    ).toEqual({ method: "unknown" });
  });
});
