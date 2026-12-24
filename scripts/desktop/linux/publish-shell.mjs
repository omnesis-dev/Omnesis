#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertStrictSemver } from "../../release/native-versions.mjs";
import { parseArguments } from "../arguments.mjs";
import { listTree } from "../tree.mjs";
import { assertElfTree } from "./elf.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
export const SHELL_PROGRAM = "omnesis-desktop";
/** Needs a tracing library that no desktop has; .NET runs without it. */
const UNUSED = ["libcoreclrtraceptprovider.so"];

export function publishArguments({ architecture, version, output, automation = false }) {
  if (!["arm64", "x64"].includes(architecture)) throw new Error("Unsupported architecture");
  assertStrictSemver(version);
  return [
    "publish",
    join(repository, "desktop/src/Omnesis.Desktop.Gtk"),
    "--configuration",
    "Release",
    "--runtime",
    `linux-${architecture}`,
    "--self-contained",
    "--output",
    output,
    `-p:Version=${version}`,
    // Compiled ahead of time as well, which shortens the start; no symbols are shipped.
    "-p:PublishReadyToRun=true",
    "-p:DebugType=none",
    // Paths of the build machine stay out of the binaries.
    "-p:ContinuousIntegrationBuild=true",
    `-p:PathMap=${repository}=/omnesis/`,
    // Tells the journey suite what it shows. Never for a release.
    ...(automation ? ["-p:OmnesisAutomation=true"] : []),
  ];
}

/** The terms .NET ships in the package its runtime came from. */
function copyRuntimeNotices(output, architecture, packages) {
  const config = JSON.parse(
    readFileSync(join(output, `${SHELL_PROGRAM}.runtimeconfig.json`), "utf8"),
  );
  const framework = config.runtimeOptions.includedFrameworks?.find(
    ({ name }) => name === "Microsoft.NETCore.App",
  );
  if (!framework) throw new Error("The application does not contain its own .NET runtime");
  const source = join(
    packages,
    `microsoft.netcore.app.runtime.linux-${architecture}`,
    framework.version,
  );
  const notices = join(output, "licenses");
  mkdirSync(notices);
  const files = readdirSync(source);
  for (const [name, target] of [
    ["LICENSE.TXT", "DOTNET_LICENSE.txt"],
    ["THIRD-PARTY-NOTICES.TXT", "DOTNET_THIRD_PARTY_NOTICES.txt"],
  ]) {
    const found = files.find((file) => file.toUpperCase() === name);
    if (!found) throw new Error(`The .NET runtime package has no ${name}`);
    copyFileSync(join(source, found), join(notices, target));
  }
}

/** Builds the GTK application with its own .NET runtime. The compiler can target either processor. */
export function publishShell({
  architecture = process.arch,
  output,
  version,
  dotnet = "dotnet",
  automation = false,
  run = execFileSync,
}) {
  if (existsSync(output)) throw new Error("The application output must not already exist");
  const project = join(repository, "desktop/src/Omnesis.Desktop.Gtk/Omnesis.Desktop.Gtk.csproj");
  if (!existsSync(project)) throw new Error("The GTK application is missing from this checkout");
  const environment = {
    ...process.env,
    DOTNET_CLI_TELEMETRY_OPTOUT: "1",
    DOTNET_NOLOGO: "1",
  };
  run(dotnet, publishArguments({ architecture, version, output, automation }), {
    cwd: join(repository, "desktop"),
    env: environment,
    stdio: "inherit",
  });
  const packages = String(
    run(
      dotnet,
      [
        "msbuild",
        project,
        "-getProperty:NuGetPackageRoot",
        `-p:RuntimeIdentifier=linux-${architecture}`,
      ],
      { cwd: join(repository, "desktop"), env: environment, encoding: "utf8" },
    ),
  ).trim();
  copyRuntimeNotices(output, architecture, process.env.OMNESIS_NUGET_PACKAGES ?? packages);
  for (const name of UNUSED) rmSync(join(output, name));
  assertElfTree(output, architecture);
  const programs = [SHELL_PROGRAM, "createdump"];
  for (const { path, link } of listTree(output))
    if (link === undefined) chmodSync(join(output, path), programs.includes(path) ? 0o755 : 0o644);
  return output;
}

if (import.meta.main) {
  const args = parseArguments(process.argv.slice(2), {
    values: ["out", "arch", "version", "dotnet"],
    booleans: ["automation"],
    required: ["out"],
  });
  publishShell({
    output: resolve(args.get("out")),
    architecture: args.get("arch") ?? process.arch,
    version:
      args.get("version") ??
      JSON.parse(readFileSync(join(repository, "packages/cli/package.json"), "utf8")).version,
    dotnet: args.get("dotnet"),
    automation: args.has("automation"),
  });
}
