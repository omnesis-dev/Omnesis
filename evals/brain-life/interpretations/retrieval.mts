// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { openLibrary } from "../bridges/library.mjs";
import { isolate } from "../gateway.mjs";
import { episodes, hash, scene, type Episode } from "./world.mjs";

const layouts = [
  "split",
  "agree",
  "specific",
  "followup",
  "single",
  "absent",
  "collision",
] as const;
type Layout = (typeof layouts)[number];
type Document = { id: string; channel: string; title: string; body: string; at: string };
const at = "2026-08-02T13:24:00.000Z";

/** The interpretation study supplied the relevant file excerpts. Here
 * only the natural question reaches the search tool. The document set
 * spans the entire bank. Grading is separate from the searchable rows. */
export function desk(data: Episode[], layout: Layout) {
  const rows = new Map<string, Document>();
  const requests = data.map((row, i) => {
    const sample = scene(data, i, layout === "collision" ? "split" : layout);
    const { view } = sample;
    const question = [view.question, view.clarification].filter(Boolean).join(" ");
    const records = [row.a, row.b].flatMap((s) => {
      const cover = view.records.find((r) => r.title === s.title);
      if (!cover) return [];
      const record = view.records.find(
        (r) => !r.title && (r.body.includes(s.code) || r.body.includes(s.code.replace("-", "/"))),
      );
      const root = hash("first/" + s.code);
      rows.set(root, { id: root, title: cover.title, body: cover.body, at, channel: "schedule" });
      const note = hash("second/" + s.code);
      if (record)
        rows.set(note, { id: note, title: "", body: record.body, at, channel: "messages" });
      const duplicate = hash("other/" + s.code);
      if (layout === "collision") {
        rows.set(duplicate, {
          id: duplicate,
          title: "",
          body: s.code + " · " + row.decoy,
          at,
          channel: "drafts",
        });
      }
      return [
        {
          root,
          note: record ? note : undefined,
          duplicate,
          needed: sample.identities.includes(cover.id),
          value: s.value,
        },
      ];
    });
    const id = hash("aside/" + row.id);
    rows.set(id, { id, title: "", body: row.decoy, at, channel: "messages" });
    const keys = (req: boolean) =>
      records
        .filter((r) => r.needed === req)
        .flatMap((r) => (r.note ? [r.root, r.note] : [r.root]));
    return {
      question,
      pairs: records.filter((r) => r.note).map((r) => [r.root, r.note]),
      required: keys(true),
      opposite: keys(false),
      otherValue: records.find((r) => !r.needed)?.value,
      collisions: records.map((r) => r.duplicate),
    };
  });
  return { rows: new Map([...rows].sort(([a], [b]) => a.localeCompare(b))), requests };
}

type Request = ReturnType<typeof desk>["requests"][number];
type Library = Awaited<ReturnType<typeof openLibrary>>;

async function lookup(
  source: Library,
  q: Request,
  limit: number,
  compare: boolean,
  includeLeads: boolean,
) {
  let proposed: { from: string; both: boolean; ids: string[] } | undefined;
  const r = await source.run(
    q.question,
    limit,
    true,
    (_seeds, _focus, links) => {
      // Ablate only the proposed comparison. Every pre-existing title
      // link, structural edge, shared claim and search remains available.
      for (const [i, link] of links.entries()) {
        if (link.edge !== "mention" || !link.alternative) continue;
        proposed = {
          from: link.from,
          both: link.alternative.include,
          ids: [link.from, link.ref.documentId, ...link.alternative.ids],
        };
        if (!compare) links.splice(i, 1);
        break;
      }
      return [];
    },
    includeLeads,
  );
  const has = (id: string) => r.opened.has(id);
  const complete = q.required.every(has);
  const otherAnswer = q.opposite.length > 1 && has(q.opposite[1]!);
  const collision = q.collisions.some(has);
  const shown =
    q.otherValue &&
    r.leads.find((h) => h.documentId === q.opposite[1])?.snippet?.includes(q.otherValue);
  return {
    ordered: [...r.opened.keys()],
    hitset: [...r.hits],
    searches: r.queries,
    proposal: proposed,
    checked: compare && !r.veto ? proposed : undefined,
    probes: r.probes,
    veto: r.veto,
    complete,
    clean: complete && !otherAnswer && !collision,
    otherAnswer,
    otherVisible: otherAnswer || !!shown,
    bytes: r.bytes,
    leads: r.leads.length,
    collision,
    covered: q.required.filter(has).length,
    chars: [...r.opened.values()].join("").length,
    elapsed: r.elapsed,
    work: r.measure?.(!compare),
  };
}

type Run = Awaited<ReturnType<typeof lookup>>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function mispaired(pairs: Request["pairs"], ids: string[]) {
  if (ids.length !== 4 || new Set(ids).size !== 4) return true;
  return [0, 2].some(
    (i) => !pairs.some(([subject, detail]) => ids[i] === subject && ids[i + 1] === detail),
  );
}

function summary(rows: Run[]) {
  const count = (read: (r: Run) => number | boolean) =>
    rows.reduce((n, r) => n + Number(read(r)), 0);
  const times = rows.map((r) => r.elapsed).sort((a, b) => a - b);
  return {
    complete: count((r) => r.complete),
    clean: count((r) => r.clean),
    confusing: count((r) => r.otherAnswer),
    visible: count((r) => r.otherVisible),
    bytes: count((r) => r.bytes),
    leads: count((r) => r.leads),
    collision: count((r) => r.collision),
    covered: count((r) => r.covered),
    searches: count((r) => r.searches.length),
    reads: count((r) => r.ordered.length),
    chars: count((r) => r.chars),
    ms: [0.5, 0.95].map((p) => Number(times[Math.ceil(times.length * p) - 1]!.toFixed(2))),
  };
}
export async function measure(
  data: Episode[],
  layout: Layout,
  limit: number,
  includeLeads = false,
) {
  const { rows, requests } = desk(data, layout);
  const source = await openLibrary(rows);
  try {
    const pairs: Array<{ a: Run; b: Run; q: Request }> = [];
    for (const [i, q] of requests.entries()) {
      const first = await lookup(source, q, limit, i % 2 === 1, includeLeads);
      const second = await lookup(source, q, limit, i % 2 === 0, includeLeads);
      const [a, b] = i % 2 === 1 ? [second, first] : [first, second];
      if (
        !same(a.searches, b.searches) ||
        !same(a.hitset, b.hitset) ||
        !same(a.proposal, b.proposal)
      )
        throw Error("Comparison changed the upstream candidates");
      if (a.probes || b.probes > 3 || b.probes > 0 !== !!b.proposal)
        throw Error("Unexpected index check");
      if (!b.checked && !same(a.ordered, b.ordered)) throw Error("Unrelated ranking change");
      for (const r of [a, b]) {
        if (r.ordered.length > limit || !r.work)
          throw Error("Unexpected recall budget or missing trace");
        if (r.chars !== r.ordered.reduce((n, id) => n + rows.get(id)!.body.length, 0))
          throw Error("Incomplete benchmark excerpt");
      }
      pairs.push({ a, b, q });
    }
    const count = (fn: (p: (typeof pairs)[number]) => number | boolean) =>
      pairs.reduce((n, p) => n + Number(fn(p)), 0);
    return {
      layout,
      limit,
      n: requests.length,
      records: rows.size,
      baseline: summary(pairs.map((p) => p.a)),
      paired: summary(pairs.map((p) => p.b)),
      work: {
        indexChecks: count(({ b }) => b.probes),
        largestIndexChecks: Math.max(...pairs.map(({ b }) => b.probes)),
        vetoed: count(({ b }) => b.veto),
        previousBodyChecks: count(({ a }) => a.work!.bodyLookups),
        previousBodyBytes: count(({ a }) => a.work!.bodyBytes),
        localBodyChecks: count(({ b }) => b.work!.bodyLookups),
        largest: Math.max(...pairs.map(({ b }) => b.work!.bodyLookups)),
        localBodyBytes: count(({ b }) => b.work!.bodyBytes),
      },
      possible: count(({ q, b }) => q.required.every((id) => b.hitset.includes(id))),
      needed: count(({ q }) => q.required.length),
      changes: count(({ a, b }) => !same(a.ordered, b.ordered)),
      candidates: count(({ b }) => !!b.proposal),
      wrongBeforeIndex: count(({ b, q }) => !!b.proposal && mispaired(q.pairs, b.proposal.ids)),
      narrowBeforeIndex: count(
        ({ b, q }) =>
          b.proposal?.both === false &&
          (q.required.length > 2 || !q.required.includes(b.proposal.from)),
      ),
      proposed: count(({ b }) => !!b.checked),
      spurious: count(({ b, q }) => !!b.checked && mispaired(q.pairs, b.checked.ids)),
      addedCollision: count(({ a, b, q }) =>
        q.collisions.some((id) => !a.ordered.includes(id) && b.ordered.includes(id)),
      ),
      addedCompeting: count(({ a, b }) => b.otherAnswer && !a.otherAnswer),
      narrow: count(({ b }) => b.checked?.both === false),
      missedSubject: count(
        ({ b, q }) =>
          b.checked?.both === false &&
          (q.required.length > 2 || !q.required.includes(b.checked.from)),
      ),
      won: count(({ a, b }) => b.complete && !a.complete),
      lost: count(({ a, b }) => a.complete && !b.complete),
      lostEvidence: count(({ a, b, q }) =>
        q.required.some((id) => a.ordered.includes(id) && !b.ordered.includes(id)),
      ),
      cleaner: count(({ a, b }) => b.clean && !a.clean),
      noisier: count(({ a, b }) => a.clean && !b.clean),
    };
  } finally {
    source.close();
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const leads = args.at(-1) === "--leads";
  if (leads) args.pop();
  const spelling = args.at(-1) === "--spelling";
  if (spelling) args.pop();
  const [bank, flag, ...extra] = args;
  if (
    (bank !== "study" &&
      bank !== "transfer" &&
      bank !== "confirm" &&
      bank !== "contrast" &&
      bank !== "independent") ||
    (flag !== undefined && flag !== "--wide") ||
    extra.length
  )
    throw Error(
      "Expected study|transfer|confirm|contrast|independent [--wide] [--spelling] [--leads]",
    );
  const restore = isolate();
  try {
    const source = readFileSync(new URL(bank + ".json", import.meta.url), "utf8");
    const data = episodes(JSON.parse(source));
    if (spelling) {
      for (const row of data)
        for (const side of [row.a, row.b])
          side.record = side.record.replace(side.code, side.code.replace("-", "/"));
    }
    const out = [];
    for (const layout of layouts)
      for (const limit of flag ? [6, 4, 8] : [6])
        out.push(await measure(data, layout, limit, leads));
    process.stdout.write(
      JSON.stringify({ bank, dataset: hash(source), spelling, leads, out }) + "\n",
    );
  } finally {
    restore();
  }
}
