#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertStrictSemver } from "../../release/native-versions.mjs";
import { parseArguments } from "../arguments.mjs";
import { assertTreeArchitecture } from "../tree.mjs";
import { peArchitecture } from "./pe.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const project = join(repository, "desktop/src/Omnesis.Desktop.WinUI/Omnesis.Desktop.WinUI.csproj");
export const SHELL_PROGRAM = "Omnesis.exe";
const PLATFORMS = { arm64: "ARM64", x64: "x64" };
const NOTICE = /^(?:licen[cs]e|notice|third-?party-?notices?)(?:\.(?:txt|md|rtf))?$/iu;

/** The Windows App SDK's x64 package carries this one for x64 programs that run on ARM. */
const FOR_EMULATION = "Microsoft.Windows.Workloads.Resources_ec.dll";

/** Refuses an application holding anything else for another processor. */
export function assertShellArchitecture(shell, architecture) {
  assertTreeArchitecture(shell, architecture, (path) =>
    basename(path) === FOR_EMULATION ? null : peArchitecture(path),
  );
}

function target(architecture) {
  if (!Object.hasOwn(PLATFORMS, architecture)) throw new Error("Unsupported architecture");
  return [`-p:Platform=${PLATFORMS[architecture]}`, `-p:RuntimeIdentifier=win-${architecture}`];
}

export function publishArguments({ architecture, version, output }) {
  assertStrictSemver(version);
  return [
    "publish",
    project,
    "--configuration",
    "Release",
    ...target(architecture),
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
  ];
}

const element = (nuspec, name) =>
  new RegExp(`<${name}(?:\\s[^>]*)?>([^<]*)</${name}>`, "u").exec(nuspec)?.[1].trim();

/** The terms of every package the application was built from, and of the .NET runtime inside it. */
function copyNotices(output, architecture, { packages, assets }) {
  const config = JSON.parse(readFileSync(join(output, "Omnesis.runtimeconfig.json"), "utf8"));
  const framework = config.runtimeOptions.includedFrameworks?.find(
    ({ name }) => name === "Microsoft.NETCore.App",
  );
  if (!framework) throw new Error("The application does not contain its own .NET runtime");
  const { libraries } = JSON.parse(readFileSync(assets, "utf8"));
  const names = Object.entries(libraries)
    .filter(([, { type }]) => type === "package")
    .map(([name]) => name);
  names.push(`Microsoft.NETCore.App.Runtime.win-${architecture}/${framework.version}`);
  const notices = join(output, "licenses");
  mkdirSync(notices);
  const list = [];
  for (const name of names.sort()) {
    const [id, version] = name.split("/");
    const source = join(packages, id.toLowerCase(), version.toLowerCase());
    const files = readdirSync(source);
    const nuspec = readFileSync(
      join(
        source,
        files.find((file) => file.endsWith(".nuspec")),
      ),
      "utf8",
    );
    const terms = element(nuspec, "license") ?? element(nuspec, "licenseUrl");
    const found = files.filter((file) => NOTICE.test(file));
    if (terms === undefined && found.length === 0) throw new Error(`${name} states no license`);
    list.push(`${id} ${version}: ${terms ?? found[0]}`);
    for (const file of found) copyFileSync(join(source, file), join(notices, `${id}.${file}`));
  }
  writeFileSync(join(notices, "PACKAGES.txt"), `${list.join("\n")}\n`);
}

/** Builds the WinUI application with its own .NET runtime. Either PC can target both processors. */
export function publishShell({
  architecture = process.arch,
  output,
  version,
  dotnet = "dotnet",
  run = execFileSync,
}) {
  if (existsSync(output)) throw new Error("The application output must not already exist");
  const options = {
    cwd: join(repository, "desktop"),
    env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" },
  };
  run(dotnet, publishArguments({ architecture, version, output }), {
    ...options,
    stdio: "inherit",
  });
  const { Properties: properties } = JSON.parse(
    String(
      run(
        dotnet,
        [
          "msbuild",
          project,
          "-getProperty:NuGetPackageRoot",
          "-getProperty:ProjectAssetsFile",
          ...target(architecture),
        ],
        { ...options, encoding: "utf8" },
      ),
    ),
  );
  copyNotices(output, architecture, {
    packages: properties.NuGetPackageRoot,
    assets: properties.ProjectAssetsFile,
  });
  if (!existsSync(join(output, SHELL_PROGRAM)))
    throw new Error("The application program is missing");
  assertShellArchitecture(output, architecture);
  return output;
}

if (import.meta.main) {
  const args = parseArguments(process.argv.slice(2), {
    values: ["out", "arch", "version", "dotnet"],
    required: ["out"],
  });
  publishShell({
    output: resolve(args.get("out")),
    architecture: args.get("arch") ?? process.arch,
    version:
      args.get("version") ??
      JSON.parse(readFileSync(join(repository, "packages/cli/package.json"), "utf8")).version,
    dotnet: args.get("dotnet"),
  });
}
