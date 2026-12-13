// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Answers `nx show projects --affected --files=… --json` for any number of
 * file sets from one project graph.
 *
 * Computing the graph is what makes an affected query cost seconds, and it is
 * the same for every file set planned against one tree. The planner starts
 * this module as a child with an IPC channel, sends `{ id, files }` messages
 * and receives `{ id, projects }` back. The graph is built once, at start, with
 * the same calls, in the same order, that Nx's own `show projects` command
 * makes, so each answer is the list that command would print.
 *
 * Nx runs in this child rather than in the planner because it binds its
 * workspace root, environment and plugin workers to the process that loads it.
 * The child exits when the planner disconnects.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

async function projectGraph() {
  const { findWorkspaceRoot } = require("nx/src/utils/find-workspace-root");
  const workspace = findWorkspaceRoot(process.cwd());
  if (!workspace) throw new Error(`${process.cwd()} is not part of an Nx workspace`);
  // What Nx's command-line entry does before it runs a workspace command.
  await require("nx/bin/workspace-env").loadWorkspaceEnv(workspace.dir);
  require("nx/src/utils/workspace-context").setupWorkspaceContext(workspace.dir);
  const { createProjectGraphAsync } = require("nx/src/project-graph/project-graph");
  return createProjectGraphAsync({ exitOnError: false });
}

const { readNxJson } = require("nx/src/config/nx-json");
const { splitArgsIntoNxArgsAndOverrides, parseFiles } = require("nx/src/utils/command-line-utils");
const { calculateFileChanges } = require("nx/src/project-graph/file-utils");
const { filterAffected } = require("nx/src/project-graph/affected/affected-project-graph");
const { parseCSV } = require("nx/src/command-line/yargs-utils/shared-options");

/** The projects `nx show projects --affected --files=<files> --json` names, in its order. */
async function affectedProjects(graph, files) {
  const nxJson = readNxJson();
  const { nxArgs } = splitArgsIntoNxArgsAndOverrides(
    // The command line receives the files as one comma-separated `--files` value.
    { affected: true, files: parseCSV(files.join(",")), json: true, _: [], $0: "nx" },
    "affected",
    { printWarnings: false },
    nxJson,
  );
  // As in Nx's own `show projects`, `parseFiles` resolves asynchronously.
  const touchedFiles = calculateFileChanges((await parseFiles(nxArgs)).files, nxArgs);
  return Object.keys((await filterAffected(graph, touchedFiles, nxJson)).nodes);
}

let graph;
try {
  graph = await projectGraph();
} catch (error) {
  process.stderr.write(`Failed to compute the Nx project graph:\n${error?.stack ?? error}\n`);
  process.exit(1);
}

process.on("disconnect", () => process.exit(0));
process.on("message", async ({ id, files }) => {
  try {
    process.send({ id, projects: await affectedProjects(graph, files) });
  } catch (error) {
    process.send({ id, error: String(error?.stack ?? error) });
  }
});
process.send({ ready: true });
