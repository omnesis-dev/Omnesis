// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { compareStableVersions } from "./highest-version.mjs";

export const HTTP_HISTORY = "scripts/release/released-http.json";
export const HTTP_FLOOR = "v0.7.0";

// Each snapshot names its parent. A patch can arrive after a later minor has
// shipped without changing the meaning of any snapshot already on main.
export function snapshot(history, tag) {
  const record = history.releases[tag];
  if (!record || (record.parent && compareStableVersions(record.parent, tag) >= 0))
    throw new Error("Missing or invalid HTTP history for " + tag);
  const routes = record.parent ? snapshot(history, record.parent) : {};
  for (const [key, shape] of Object.entries(record.changes)) {
    if (shape === null) delete routes[key];
    else routes[key] = shape;
  }
  return routes;
}

export function recordSurface(history, tag, routes, { imported = false } = {}) {
  if (compareStableVersions(tag, HTTP_FLOOR) < 0 || !Object.keys(routes).length)
    throw new Error("Invalid HTTP snapshot for " + tag);
  if (history.releases[tag]) {
    if (!isDeepStrictEqual(snapshot(history, tag), routes))
      throw new Error("HTTP snapshot already exists and differs for " + tag);
    return history;
  }
  const parent =
    Object.keys(history.releases)
      .filter((v) => compareStableVersions(v, tag) < 0)
      .sort(compareStableVersions)
      .at(-1) ?? null;
  const previous = parent ? snapshot(history, parent) : {};
  const changes = {};
  for (const key of [...new Set([...Object.keys(previous), ...Object.keys(routes)])].sort()) {
    if (!isDeepStrictEqual(previous[key], routes[key])) changes[key] = routes[key] ?? null;
  }
  return {
    ...history,
    releases: {
      ...history.releases,
      [tag]: { parent, changes, ...(imported ? { imported: true } : {}) },
    },
  };
}

export function checkHistory(history, versions, previous) {
  if (history.format !== 1 || !history.releases[HTTP_FLOOR])
    throw new Error("Missing HTTP compatibility floor");
  for (const tag of versions)
    if (compareStableVersions(tag, HTTP_FLOOR) >= 0 && !history.releases[tag])
      throw new Error("Missing HTTP snapshot for " + tag);
  for (const [tag, entry] of Object.entries(previous?.releases ?? {}))
    if (!isDeepStrictEqual(history.releases[tag], entry))
      throw new Error("Cannot rewrite HTTP history for " + tag);
}

// Guards that accept every caller the released guard accepted, under the same
// conditions, and some callers it refused. A released client cannot notice the
// change. Each entry holds in this direction only: narrowing is a break.
const widerScopes = new Map([
  // A portal session as before, and also a paired phone.
  ["portalAdmin", new Set(["ownerAdmin"])],
  // The same callers under another name.
  ["accessEditorAdmin", new Set(["ownerAdmin"])],
]);

function differences(before, after) {
  if (!after) return ["route missing"];
  const issues = [];
  if (before.scope !== after.scope && !widerScopes.get(before.scope)?.has(after.scope))
    issues.push("scope " + before.scope + " → " + after.scope);
  for (const name of before.response ?? []) {
    if (!after.response?.includes(name)) issues.push("response." + name + " missing");
  }
  for (const part of ["body", "query"]) {
    for (const [key, type] of Object.entries(before[part] ?? {})) {
      const next = after[part]?.[key];
      if (next !== type && next !== "?" + type)
        issues.push(part + "." + key + " " + type + " → " + (next ?? "missing"));
    }
    for (const [key, type] of Object.entries(after[part] ?? {})) {
      if (!Object.hasOwn(before[part] ?? {}, key) && !type.startsWith("?"))
        issues.push(part + "." + key + " newly required (" + type + ")");
    }
  }
  return issues;
}

export function compatibilityIssues(history, candidate, through) {
  const issues = new Map();
  for (const tag of Object.keys(history.releases).sort(compareStableVersions)) {
    if (through && compareStableVersions(tag, through) > 0) continue;
    for (const [key, route] of Object.entries(snapshot(history, tag))) {
      for (const issue of differences(route, candidate[key])) {
        const message = key + " " + issue;
        if (!issues.has(message)) issues.set(message, []);
        issues.get(message).push(tag);
      }
    }
  }
  return issues;
}

// Narrow, pre-existing differences in tagged declarations. Never grant an
// exception to a later release, another field, or a different transition.
const historicalDifferences = new Map([
  // Watch administrative routes accept an admin device in addition to the
  // portal.
  ["DELETE /admin/watch/watches/:id/hook scope portalAdmin → admin", "v0.9.0"],
  ["POST /admin/watch/watches/:id/hook/confirm scope portalAdmin → admin", "v0.9.0"],
  ["POST /admin/watch/watches/:id/instructions/decide scope portalAdmin → admin", "v0.9.0"],
  // The service returns these fields through computed values now.
  ["DELETE /admin/instructions response.removed missing", "v0.7.8"],
  ["GET /admin/sources/:id response.source missing", "v0.9.0"],
  ["POST /documents/exists response.existingIds missing", "v0.8.1"],
  // Validation is delegated to shared schemas beyond a direct Zod chain.
  ["PATCH /admin/access/grants/:id body.rules array → unknown", "v0.9.0"],
  ["PATCH /admin/access/levels/:id body.rules ?array → ?unknown", "v0.9.0"],
  ["POST /admin/access/levels body.rules array → unknown", "v0.9.0"],
  ["POST /agent/sessions/:id/messages body.notifyAfterMs ?number → ?unknown", "v0.7.1"],
  // fields.sourceVersion references an optional document field.
  ["POST /sync-state/:sourceId/pending-page body.sourceVersion newly required (unknown)", "v0.9.0"],
  // The experimental calling protocol replaced SDP with a WebSocket.
  ["POST /agent/realtime/sessions body.sdp string → missing", "v0.8.1"],
  ["POST /agent/realtime/sessions body.transport newly required (unknown)", "v0.8.1"],
]);

export function enforceCompatibility(history, candidate, ceiling) {
  const failures = [];
  for (const [message, tags] of compatibilityIssues(history, candidate, ceiling)) {
    const through = historicalDifferences.get(message);
    const affected = tags.filter((tag) => !through || compareStableVersions(tag, through) > 0);
    if (affected.length) failures.push(affected.join(", ") + ": " + message);
  }
  if (failures.length)
    throw new Error(
      "Released HTTP contracts changed. Preserve existing clients or version the route. Check portal, iOS, Android and macOS.\n" +
        failures.join("\n"),
    );
}

// Keep adjacent releases diffable. Only changed routes occupy a line.
export function formatHttpHistory(history) {
  const entries = Object.entries(history.releases).map(([tag, { parent, changes, imported }]) => {
    const lines = Object.entries(changes).map(
      ([key, entry]) => "        " + JSON.stringify(key) + ": " + JSON.stringify(entry),
    );
    const body = lines.length ? "{\n" + lines.join(",\n") + "\n      }" : "{}";
    return (
      "    " +
      JSON.stringify(tag) +
      ': {\n      "parent": ' +
      JSON.stringify(parent) +
      (imported ? ',\n      "imported": true' : "") +
      ',\n      "changes": ' +
      body +
      "\n    }"
    );
  });
  return '{\n  "format": 1,\n  "releases": {\n' + entries.join(",\n") + "\n  }\n}\n";
}

// A preparation merged after a rebase must describe that exact tree. A patch
// brought to main from its own tag describes the patch, not main.
export function checkPreparation(history, previous, tag, candidate) {
  if (!previous || !tag || previous.releases[tag] || history.releases[tag]?.imported) return;
  if (!isDeepStrictEqual(snapshot(history, tag), candidate))
    throw new Error(
      "Stale HTTP contract for " +
        tag +
        ". Restore the untagged ledger from the base and rerun release version.",
    );
}
