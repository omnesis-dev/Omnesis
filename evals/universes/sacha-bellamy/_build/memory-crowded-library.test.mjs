// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { clock, digest } from "../../../brain-life/decisions/cases.mts";
import { worlds } from "../../../brain-life/decisions/mixed-library.mts";

it.each([
  {
    bank: "crowded",
    languages: 8,
    unresolved: 24,
    both: 16,
    records: 1620,
    count: 40,
    week: 290,
    subjects: 140,
  },
  {
    bank: "neighbors",
    languages: 9,
    unresolved: 18,
    both: 18,
    records: 1872,
    count: 36,
    week: 326,
    subjects: 176,
  },
])(
  "$bank changes one earlier premise per decision inside the same busy week",
  ({ bank, languages, unresolved, both, records, count, week, subjects }) => {
    const {
      scenes,
      pairs,
      versions: [a, b],
    } = worlds(bank);
    expect(new Set(scenes.map((r) => r.language)).size).toBe(languages);
    expect(scenes.filter((r) => !r.need.length).length).toBe(unresolved);
    expect(pairs.filter((pair) => pair.every((i) => scenes[i].need.length))).toHaveLength(both);
    expect(a.requests.length).toBe(count);
    expect(a.originals.length).toBe(records);
    const envelope = (v) => v.originals.map(({ body, ...rest }) => rest);
    expect(digest(envelope(a))).toBe(digest(envelope(b)));
    const changed = new Set(
      a.originals.filter((x, i) => x.body !== b.originals[i].body).map((x) => x.id),
    );
    expect(changed.size).toBe(count);
    const recent = a.originals.filter((x) => clock - Date.parse(x.at) < 7 * 86400_000);
    expect(recent.length).toBe(week);
    expect(new Set(recent.map((r) => r.at)).size).toBe(week);
    expect(recent.every((r) => clock - Date.parse(r.at) >= 100 * 60_000)).toBe(true);

    const byId = new Map(a.originals.map((r) => [r.id, r]));
    const current = new Set(a.requests.map((q) => q.ids[0]));
    const ages = [...current].map((id) =>
      Math.floor((clock - Date.parse(byId.get(id).at)) / 86_400_000),
    );
    expect(new Set(ages).size).toBe(7);
    const visible = JSON.stringify([a.requests.map((r) => r.ask), a.originals, b.originals]);
    expect(scenes.every(({ id }) => !visible.includes(id))).toBe(true);
    const earlier = ["practice", "alternates", "contrast"];
    if (bank === "neighbors") earlier.push("crowded");
    for (const name of earlier) {
      const [first] = worlds(name).versions;
      for (const { ids } of first.requests) current.add(ids[0]);
      expect(first.originals.every((r) => byId.get(r.id)?.body === r.body)).toBe(true);
    }
    const titles = recent
      .filter((r) => current.has(r.id))
      .map((r) => r.title.normalize("NFKC").toLowerCase());
    expect(current.size).toBe(subjects);
    expect(new Set(titles).size).toBe(subjects);
    for (const [j, { ask, ids }] of a.requests.entries()) {
      expect(digest([ask, ids])).toBe(digest([b.requests[j].ask, b.requests[j].ids]));
      expect(ids.slice(1).filter((id) => changed.has(id))).toHaveLength(1);
    }
  },
  30_000,
);
