// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** What a library holds about its assistants, invented, in the form its access overview has. */

export const MCP = "https://library.example.com/mcp";

export const answerRule = (over: object = {}): object => ({
  capability: "answer",
  sources: { mode: "all", sourceIds: [] },
  release: { mode: "reviewed", policyFamilyId: "p1" },
  ...over,
});

export const level = (id: string, name: string, over: object = {}): object => ({
  id,
  name,
  revision: 3,
  rules: [answerRule()],
  connectionCount: 0,
  devices: [],
  ...over,
});

export const connection = (
  id: string,
  name: string,
  levelId: string,
  over: object = {},
): object => ({
  id,
  name,
  grants: [
    {
      id: `grant-${id}`,
      levelId,
      revision: 7,
      rules: [answerRule()],
      credentials: [
        { id: `sign-in-${id}`, status: "active", clientName: "claude-code", createdAt: 1_000 },
      ],
      ...over,
    },
  ],
});

export const overview = (over: object = {}): object => ({
  principals: [connection("c1", "Desk helper", "l1")],
  levels: [level("l1", "Everyday", { connectionCount: 1 }), level("l2", "Family")],
  sources: [
    { id: "notes:one", name: "Notes", filterable: false },
    { id: "mail:two", name: "Mail", filterable: true },
  ],
  policyFamilies: [
    { id: "p1", name: "Balanced", isDefault: true },
    { id: "p2", name: "Strict" },
  ],
  defaultPolicyFamilyId: "p1",
  sourceFilters: { enabled: true },
  oauth: { resources: [{ resource: MCP, publiclyTrusted: true }] },
  ...over,
});

/** The state of the address that assistants reach the library at. */
export const relay = (over: object = {}): object => ({
  enabled: true,
  account: { linked: true },
  certificate: { state: "valid" },
  tunnel: { state: "online" },
  publicMcp: { ready: true, url: MCP },
  ...over,
});
