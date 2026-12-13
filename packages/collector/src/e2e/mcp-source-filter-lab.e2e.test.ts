// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { expect, test } from "vitest";
import { startScopeScriptedAgent } from "./scope-scripted-agent.js";
import {
  startFilterHarness,
  openFilterConnection,
  closeConnection,
  filterPolicy,
  saveFilters,
  levelFor,
  readFilterCorpus,
  expectDirectBoundary,
  expectAnswerBoundary,
  filterEditor,
} from "./source-filter-corpus.js";
import type { AuthorizedMcpClient } from "./mcp-oauth-helper.js";

test("a connected MCP client keeps its Direct and Answer boundaries on a stable gateway before, during and after filtering", async () => {
  const model = await startScopeScriptedAgent();
  const harness = startFilterHarness("repository-filters", model);
  const source = "github:maya-reeves";
  const field = "extra.repositoryIds";
  let client: AuthorizedMcpClient | undefined;
  try {
    await harness.start();
    await harness.triggerSyncAndWait(source, 60_000);
    const corpus = readFilterCorpus(harness, source);
    const all = [...corpus.records.keys()];
    expect(all).toHaveLength(8);
    expect(all).toContain("garden-issue");
    const limited = ["atlas-issue", "atlas-pull", "atlas-discussion"];
    const agent = await openFilterConnection(harness, ["direct", "answer"]);
    client = agent;
    const boundary = async (keys: string[]) => {
      await expectDirectBoundary(harness, agent, corpus, keys);
      await expectAnswerBoundary(model, agent, corpus, keys);
    };
    // Keep the same OAuth client and level throughout, so each change must govern its next read.
    const base = await levelFor(harness, agent);
    await boundary(all);
    const status = await harness.gatewayJson<{
      experimental: boolean;
      lab: Record<string, boolean>;
    }>("/status");
    expect(status.experimental).toBe(false);
    expect(status.lab).not.toHaveProperty("sourceFilters");
    expect((await levelFor(harness, agent)).rules).toEqual(base.rules);
    const editor = await filterEditor(harness, agent.portal, source);
    expect(editor.fields.find((f) => f.field === field)?.state.status).toBe("ready");
    const filters = (["answer", "direct"] as const).map((access) => ({
      access,
      policies: [
        filterPolicy(source, access, "share", [{ capability: "tree", field, id: "4101" }]),
      ],
    }));
    await saveFilters(harness, agent, filters);
    await boundary(limited);
    await saveFilters(harness, agent, []);
    await boundary(all);
  } finally {
    await closeConnection(client);
    await harness.destroy();
    await model.close();
  }
}, 300_000);
