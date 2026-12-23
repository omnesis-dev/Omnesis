// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { extractSurface } from "./http-surface.mjs";
import {
  HTTP_HISTORY,
  checkHistory,
  checkPreparation,
  enforceCompatibility,
  recordSurface,
  snapshot,
  formatHttpHistory,
} from "./http-history.mjs";
import { checkHttp } from "./released-http.mjs";
import { planSyncMain, readTaggedHttp } from "./sync-main.mjs";

const initial = { format: 1, releases: {} };
const route = `import { input } from "../schemas/example.js";
app.post("/find",scope.read(),validateJson(input),async c=>{
  if (bad) return c.json({error:"bad"},400);
  return c.json({matches, count:matches.length});
});`;
const schema =
  "export const input = z.object({query:z.string(), limit:z.number().optional()}).strict()";
function surface(handler = route, validator = schema) {
  return extractSurface([
    ["http/routes/example.ts", handler],
    ["http/schemas/example.ts", validator],
  ]);
}
const baseline = recordSurface(initial, "v0.7.0", surface());

test.each([
  ["method", route.replace("post", "get"), schema, "route missing"],
  ["path", route.replace("/find", "/other"), schema, "route missing"],
  ["scope", route.replace("scope.read", "scope.admin"), schema, "scope read → admin"],
  ["response", route.replace("matches,", "items:matches,"), schema, "response.matches missing"],
  [
    "opaque",
    route.replace("{matches, count:matches.length}", "view(matches)"),
    schema,
    "response.matches missing",
  ],
  ["body", route, schema.replace("query:", "q:"), "body.query string → missing"],
  ["type", route, schema.replace("string", "number"), "body.query string → number"],
  ["required", route, schema.replace(".optional()", ""), "body.limit ?number → number"],
  ["new input", route, schema.replace("query:", "id:z.string(),query:"), "body.id newly required"],
])("rejects breaking %s changes with release and route", (_case, handler, validator, reason) => {
  expect(() => enforceCompatibility(baseline, surface(handler, validator))).toThrow(
    "v0.7.0: POST /find " + reason,
  );
});

test("accepts a guard that admits every released caller, and never the reverse", () => {
  const guarded = (scope) => surface(route.replace("scope.read()", `scope.${scope}()`));
  const released = (scope) => recordSurface(initial, "v0.7.0", guarded(scope));
  enforceCompatibility(released("portalAdmin"), guarded("ownerAdmin"));
  enforceCompatibility(released("accessEditorAdmin"), guarded("ownerAdmin"));
  for (const [before, after] of [
    ["ownerAdmin", "portalAdmin"],
    ["admin", "ownerAdmin"],
    ["read", "ownerAdmin"],
    ["portalAdmin", "accessEditorAdmin"],
  ])
    expect(() => enforceCompatibility(released(before), guarded(after))).toThrow(
      `v0.7.0: POST /find scope ${before} → ${after}`,
    );
});

test("accepts optional inputs, extra outputs and parameterized registrations", () => {
  const next = surface(
    route.replace("{matches,", "{nextPage,matches,"),
    schema.replace("query:", "hint:z.string().optional(),query:"),
  );
  enforceCompatibility(baseline, next);
  const aliases = surface(
    'for(const p of ["/old","/new"] as const) app.get(`${p}/info`,scope.read(),c=>c.json({ok:true}));',
  );
  expect(Object.keys(aliases)).toEqual(["GET /new/info", "GET /old/info"]);
  expect(() => surface("app.get(computePath(),scope.read(),handler)")).toThrow(/dynamic HTTP path/);
});

test("a late patch carries its own contract through sync-main without reinterpreting other releases", () => {
  const main = recordSurface(
    baseline,
    "v0.8.0",
    surface(route.replace("{matches,", "{extra,matches,")),
  );
  const patch = recordSurface(
    baseline,
    "v0.7.1",
    surface(route.replace("{matches,", "{patch,matches,")),
  );
  const plan = planSyncMain({
    version: "0.7.1",
    mainVersion: "0.8.0",
    mainChangesets: [],
    consumedChangesets: [],
    changelogs: [],
    http: { mainText: formatHttpHistory(main), tagText: formatHttpHistory(patch) },
  });
  expect(plan.empty).toBe(false);
  const merged = JSON.parse(plan.httpEdit.text);
  checkHistory(merged, ["v0.7.1"], main);
  expect(snapshot(merged, "v0.8.0")).toEqual(snapshot(main, "v0.8.0"));
  expect(() => enforceCompatibility(merged, snapshot(main, "v0.8.0"))).toThrow(
    "v0.7.1: POST /find response.patch missing",
  );
  expect(() => checkHistory(main, ["v0.7.1"])).toThrow(/Missing HTTP snapshot/);
  expect(() =>
    checkHistory({ ...main, releases: { ...main.releases, "v0.7.0": {} } }, [], main),
  ).toThrow(/rewrite/);
});

test("record, tag preflight and subsequent CI guard use the same frozen bytes", () => {
  const root = mkdtempSync(join(tmpdir(), "http-history-"));
  try {
    const put = (name, text) => writeFileSync(join(root, name), text);
    mkdirSync(join(root, "scripts/release"), { recursive: true });
    mkdirSync(join(root, "packages/gateway/src/http/routes"), { recursive: true });
    mkdirSync(join(root, "packages/gateway/src/http/schemas"), { recursive: true });
    const path = "packages/gateway/src/http/routes/example.ts";
    put(path, route);
    put("packages/gateway/src/http/schemas/example.ts", schema);
    put(HTTP_HISTORY, formatHttpHistory(baseline));
    put(
      "scripts/release/released-migrations.json",
      JSON.stringify({ releases: { "v0.7.0": {}, "v0.7.1": {} } }),
    );
    expect(() => checkHttp(root, ["guard"])).toThrow("Missing HTTP snapshot for v0.7.1");
    checkHttp(root, ["record", "0.7.1"]);
    checkHttp(root, ["check", "0.7.1"]);
    const frozen = readFileSync(join(root, HTTP_HISTORY), "utf8");
    put(path, route.replace("{matches,", "{more,matches,"));
    checkHttp(root, ["guard"]);
    expect(() => checkHttp(root, ["check", "0.7.1"])).toThrow(/Stale HTTP contract/);
    put(path, route.replace("/find", "/other"));
    expect(() => checkHttp(root, ["guard"])).toThrow("v0.7.0, v0.7.1: POST /find route missing");
    expect(() => checkHttp(root, ["record", "0.7.1"])).toThrow(/already exists/);
    expect(readFileSync(join(root, HTTP_HISTORY), "utf8")).toBe(frozen);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a branch without HTTP metadata supplies its own declarations from the patch tag", () => {
  const files = {
    "v0.7.1:packages/gateway/src/http/routes/example.ts": route,
    "v0.7.1:packages/gateway/src/http/schemas/example.ts": schema,
  };
  const git = (_root, args) => ({
    code: 0,
    stdout: args[0] === "grep" ? Object.keys(files).join("\n") : files[args[1]],
  });
  const routes = readTaggedHttp(".", git, "v0.7.1");
  expect(routes).toEqual(surface());
  const plan = planSyncMain({
    version: "0.7.1",
    mainVersion: "0.8.0",
    mainChangesets: [],
    consumedChangesets: [],
    changelogs: [],
    http: { mainText: formatHttpHistory(baseline), tagText: null, routes },
  });
  expect(snapshot(JSON.parse(plan.httpEdit.text), "v0.7.1")).toEqual(routes);
});

test("maintenance releases only have to speak their own history", () => {
  const main = recordSurface(
    baseline,
    "v0.8.0",
    surface(route.replace("{matches,", "{extra,matches,")),
  );
  expect(() => enforceCompatibility(main, surface())).toThrow(
    "v0.8.0: POST /find response.extra missing",
  );
  enforceCompatibility(main, surface(), "v0.7.1");
});

test("a rebase can't leave a newly prepared snapshot stale and patch imports use the tagged tree", () => {
  const current = surface(route.replace("{matches,", "{extra,matches,"));
  const prepared = recordSurface(baseline, "v0.7.1", surface());
  expect(() => checkPreparation(prepared, baseline, "v0.7.1", current)).toThrow(/Stale HTTP/);
  checkPreparation(prepared, prepared, "v0.7.1", current);
  const imported = recordSurface(baseline, "v0.7.1", surface(), { imported: true });
  checkPreparation(JSON.parse(formatHttpHistory(imported)), baseline, "v0.7.1", current);
});
