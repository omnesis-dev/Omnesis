// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Add portable unit and typecheck targets to every npm workspace project.
 * Nx still owns project discovery, dependency edges, affected calculation,
 * hashing, caching and task scheduling; the commands delegate physical work
 * to Omnesis' existing queue-aware runner.
 *
 * A project whose unit config tests or measures files in other projects gets
 * them as its `unitReach` named input (see `test-reach.mjs`), so the unit
 * target's hash changes when one of them does.
 */
import { manifestReach, PROJECT_MANIFESTS } from "./test-reach.mjs";

export const createNodesV2 = [
  PROJECT_MANIFESTS,
  async (configFiles, _options, context) =>
    Promise.all(
      configFiles.map(async (configFile) => {
        const projectRoot = configFile.slice(0, -"/package.json".length);
        const reach = await manifestReach(configFile, context.workspaceRoot);
        return [
          configFile,
          {
            projects: {
              [projectRoot]: {
                root: projectRoot,
                ...(reach.length
                  ? { namedInputs: { unitReach: reach.map((glob) => workspaceInput(glob)) } }
                  : {}),
                targets: {
                  "nx-unit": {
                    command: `node scripts/nx/run-project-task.mjs unit ${JSON.stringify(projectRoot)}`,
                    options: { cwd: "." },
                  },
                  "nx-typecheck": {
                    command: `node scripts/nx/run-project-task.mjs typecheck ${JSON.stringify(projectRoot)}`,
                    options: { cwd: "." },
                    parallelism: false,
                  },
                },
              },
            },
          },
        ];
      }),
    ),
];

/** A repository-relative glob, or a `!` exclusion of one, as an Nx workspace file input. */
function workspaceInput(glob) {
  return glob.startsWith("!") ? `!{workspaceRoot}/${glob.slice(1)}` : `{workspaceRoot}/${glob}`;
}
