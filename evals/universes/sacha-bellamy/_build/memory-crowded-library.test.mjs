// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { clock, digest } from "../../../brain-life/decisions/cases.mts";
import { worlds } from "../../../brain-life/decisions/mixed-library.mts";

it("changes one earlier premise per decision inside the same busy week", () => {
  const {
    scenes,
    pairs,
    versions: [a, b],
  } = worlds("crowded");
  expect(new Set(scenes.map((r) => r.language)).size).toBe(8);
  expect(scenes.filter((r) => !r.need.length)).toHaveLength(24);
  expect(pairs.filter((pair) => pair.every((i) => scenes[i].need.length))).toHaveLength(16);
  expect(a.requests).toHaveLength(40);
  expect(a.originals).toHaveLength(1620);
  const envelope = (v) => v.originals.map(({ body, ...rest }) => rest);
  expect(digest(envelope(a))).toBe(digest(envelope(b)));
  const changed = new Set(
    a.originals.filter((x, i) => x.body !== b.originals[i].body).map((x) => x.id),
  );
  expect(changed.size).toBe(40);
  const recent = a.originals.filter((x) => clock - Date.parse(x.at) < 7 * 86400_000);
  expect(recent).toHaveLength(290);
  expect(new Set(recent.map((r) => r.at)).size).toBe(290);
  expect(recent.every((r) => clock - Date.parse(r.at) >= 100 * 60_000)).toBe(true);

  const byId = new Map(a.originals.map((r) => [r.id, r]));
  const current = new Set(a.requests.map((q) => q.ids[0]));
  const ages = [...current].map((id) =>
    Math.floor((clock - Date.parse(byId.get(id).at)) / 86_400_000),
  );
  expect(new Set(ages).size).toBe(7);
  const visible = JSON.stringify([a.requests.map((r) => r.ask), a.originals, b.originals]);
  expect(scenes.every(({ id }) => !visible.includes(id))).toBe(true);
  for (const name of ["practice", "alternates", "contrast"]) {
    const [first] = worlds(name).versions;
    for (const { ids } of first.requests) current.add(ids[0]);
    expect(first.originals.every((r) => byId.get(r.id)?.body === r.body)).toBe(true);
  }
  const titles = recent
    .filter((r) => current.has(r.id))
    .map((r) => r.title.normalize("NFKC").toLowerCase());
  expect(current.size).toBe(140);
  expect(new Set(titles).size).toBe(140);
  for (const [j, { ask, ids }] of a.requests.entries()) {
    expect(digest([ask, ids])).toBe(digest([b.requests[j].ask, b.requests[j].ids]));
    expect(ids.slice(1).filter((id) => changed.has(id))).toHaveLength(1);
  }
}, 30_000);
