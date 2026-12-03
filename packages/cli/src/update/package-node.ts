// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { satisfies, valid, validRange } from "semver";
import { z } from "zod";
import { CliError, EXIT_USER_ERROR } from "../utils.js";
import { CLI_PACKAGE } from "./detect.js";
import type { CommandRunner } from "../commands/update.js";

/** Resolve requirements for the exact package before any host update effects. */
export async function assertPublishedTargetNode(
  run: CommandRunner,
  target: string,
  registry?: string,
  checkServices?: (range: string) => Promise<void>,
): Promise<void> {
  const args = ["view", `${CLI_PACKAGE}@${target}`, "engines", "--json"];
  if (registry) args.push("--registry", registry);
  const manifest = await run({ command: "npm", args }, "capture").catch(() => ({
    code: 1,
    stdout: "",
  }));
  let range: string;
  try {
    const engines = z
      .object({
        node: z
          .string()
          .trim()
          .min(1)
          .refine((value) => validRange(value) !== null),
      })
      .parse(JSON.parse(manifest.stdout));
    if (manifest.code !== 0) throw new Error("unreadable engines");
    range = engines.node;
  } catch {
    throw new CliError(
      "Could not read the target package's Node requirements. Refusing to update.",
      EXIT_USER_ERROR,
    );
  }
  const node = await run(
    { command: "node", args: ["-p", "process.versions.node"] },
    "capture",
  ).catch(() => ({ code: 1, stdout: "" }));
  const version = node.stdout.trim();
  if (node.code !== 0 || !valid(version) || !satisfies(version, range)) {
    throw new CliError(
      `This package update requires Node ${range}; Node on PATH is ${version || "unavailable"}. ` +
        "Upgrade Node, ensure node and npm select that version on PATH, then rerun omnesis update. " +
        "Packages and services have not been changed.",
      EXIT_USER_ERROR,
    );
  }
  await checkServices?.(range);
}
