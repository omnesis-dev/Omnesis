// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { satisfies, valid } from "semver";
import { CliError, EXIT_USER_ERROR } from "../utils.js";
import { serviceNodeSelection } from "./service-definitions.js";
import type { Supervisor } from "../service/supervisor.js";
import type { HostRoles } from "./detect.js";
import type { CommandRunner } from "../commands/update.js";

/** Keep unsupported platforms and manual daemons from constructing a service manager. */
export function managedServiceNodeCheck(
  run: CommandRunner,
  roles: HostRoles,
  supervisor: () => Supervisor,
  platform: NodeJS.Platform = process.platform,
): (range: string) => Promise<void> {
  return async (range) => {
    if (platform !== "linux" && platform !== "darwin") return;
    const managed = (["gateway", "collector"] as const).some(
      (component) =>
        roles[component].present &&
        roles[component].supervised &&
        !(component === "gateway" && roles.gateway.hardened),
    );
    if (!managed) return;
    await assertManagedServiceNodes(run, supervisor(), roles, range);
  };
}

/** Probe known managed runtimes without changing their executable or environment. */
export async function assertManagedServiceNodes(
  run: CommandRunner,
  supervisor: Supervisor,
  roles: HostRoles,
  range: string,
): Promise<void> {
  for (const component of ["gateway", "collector"] as const) {
    const role = roles[component];
    if (!role.present || !role.supervised || (component === "gateway" && roles.gateway.hardened))
      continue;
    let selection: ReturnType<typeof serviceNodeSelection>;
    try {
      const path = supervisor.unitPath(component);
      const inspected = await supervisor.inspectDefinition(component);
      if (inspected.fragmentPath !== path || inspected.overridePaths.length > 0) continue;
      selection = serviceNodeSelection(supervisor.platform, readFileSync(path, "utf8"));
    } catch {
      // An unreadable/custom service cannot be qualified here. The startup
      // guard remains authoritative when its operator starts the target.
      continue;
    }
    if (!selection) continue;
    const result = await run(
      {
        command: selection.command,
        args: ["-p", "process.versions.node"],
        ...(selection.path ? { env: { PATH: selection.path } } : {}),
      },
      "capture",
    ).catch(() => ({ code: 1, stdout: "" }));
    const version = result.stdout.trim();
    if (result.code !== 0 || !valid(version) || !satisfies(version, range)) {
      throw new CliError(
        `The ${component} service requires Node ${range}, but its configured runtime is ${version || "unavailable"}. Upgrade Node in the service's PATH or absolute command as well as your terminal, then rerun omnesis update. The installation and services have not been changed.`,
        EXIT_USER_ERROR,
      );
    }
  }
}
