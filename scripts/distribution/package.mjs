// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Convert one release's verified archives into native package formats. */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parseStableVersion } from "../release/highest-version.mjs";
import { releaseArchives } from "./archives.mjs";
import { buildTap } from "./brew.mjs";
import { buildDebs, buildRepository } from "./debian.mjs";
import { buildNpm } from "./npm.mjs";

const string = { type: "string" };
const options = {
  brew: {
    "test-local-tap": { type: "boolean" },
    "base-url": string,
    "desktop-artifacts": string,
    revision: string,
  },
  deb: { revision: string },
  apt: { "base-url": string, "signing-key": string },
  npm: { publish: { type: "boolean" }, registry: string, tag: string, access: string },
};

function baseUrl(value, file = false) {
  const url = new URL(value);
  if (
    !/^[A-Za-z0-9./:_~-]+$/u.test(value) ||
    !(url.protocol === "https:" || (file && url.protocol === "file:" && !url.host))
  )
    throw new Error("Use an HTTPS download URL with no credentials or query parameters");
  return url.href.replace(/\/$/u, "");
}

export async function buildPackages([kind, ...args]) {
  if (!Object.hasOwn(options, kind)) throw new Error("Expected brew, deb, apt or npm");
  const { values } = parseArgs({
    args,
    options: { input: string, output: string, ...options[kind] },
  });
  if (!values.input || !values.output) throw new Error("Provide --input DIR --output EMPTY_DIR");
  const version = JSON.parse(
    readFileSync(new URL("../../packages/cli/package.json", import.meta.url), "utf8"),
  ).version;
  if (!parseStableVersion(version) || version.startsWith("v"))
    throw new Error("Use a stable X.Y.Z release");
  const input = realpathSync(values.input);
  const target = resolve(values.output);
  mkdirSync(target, { recursive: true });
  const output = realpathSync(target);
  if (readdirSync(output).length || output === input)
    throw new Error("Choose a separate empty output directory");
  // Work next to the destination. A failed command must not leave a feed with
  // mixed metadata or an apparently complete set of packages.
  const stage = mkdtempSync(join(dirname(output), ".omnesis-package-"));
  try {
    const common = { input, output: stage, version };
    if (kind === "apt") {
      buildRepository({
        ...common,
        baseUrl: baseUrl(values["base-url"], true),
        fingerprint: values["signing-key"],
      });
    } else {
      const archives = await releaseArchives(
        input,
        version,
        kind === "deb" ? ["linux"] : ["linux", "darwin"],
      );
      const plan = { ...common, archives };
      if (kind === "deb") buildDebs({ ...plan, revision: values.revision ?? "1" });
      if (kind === "brew")
        buildTap({
          ...plan,
          local: values["test-local-tap"],
          baseUrl: values["test-local-tap"]
            ? pathToFileURL(input).href
            : baseUrl(
                values["base-url"] ??
                  `https://github.com/omnesis-dev/Omnesis/releases/download/v${version}`,
              ),
          desktop: values["desktop-artifacts"],
          revision: values.revision,
        });
      if (kind === "npm") await buildNpm({ ...plan, values });
    }
    chmodSync(stage, 0o755);
    renameSync(stage, output);
  } finally {
    rmSync(stage, { force: true, recursive: true });
  }
}

if (import.meta.main) {
  await buildPackages(process.argv.slice(2));
}
