// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { ProviderId, SourceId } from "@omnesis/types";
import { resolveBrainSettings } from "@omnesis/gateway/src/brain/config.js";
import { planReflection } from "@omnesis/gateway/src/brain/reflection/plan.js";
import { RecentComparisons } from "@omnesis/gateway/src/brain/reflection/recent.js";
import { upsertDocuments } from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";

export const now = Date.parse("2027-01-13T22:00:00Z");
const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);
const line = z.string().trim().min(1);
const pair = z.tuple([slug, slug]);
const record = z
  .object({ id: slug, via: slug, hours: z.number().positive().lt(336), title: line, body: line })
  .strict();
const scene = z
  .object({
    id: slug,
    language: line,
    reason: line,
    records: z.array(record).min(4),
    pairs: z.array(pair).max(2),
  })
  .strict();
export type Scene = z.infer<typeof scene>;
export type Pair = z.infer<typeof pair>;
const read = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(name + ".json", import.meta.url), "utf8"));

export function scenes(input: unknown) {
  const entries = z.array(scene).nonempty().parse(input);
  if (new Set(entries.map((s) => s.id)).size !== entries.length) throw Error("Duplicate scene");
  for (const { pairs, records } of entries) {
    const ages = new Map(records.map((r) => [r.id, r.hours]));
    if (ages.size !== records.length || new Set(ages.values()).size !== records.length)
      throw Error("Duplicate id or timestamp");
    if (
      records.some((r) => !Number.isInteger(r.hours)) ||
      new Set(pairs.flat()).size !== pairs.length * 2 ||
      pairs.some(
        ([a, b]) => !ages.has(a) || !ages.has(b) || Math.min(ages.get(a)!, ages.get(b)!) >= 168,
      )
    )
      throw Error("Invalid expected pair");
  }
  return entries;
}

const flip = scene.omit({ pairs: true }).extend({
  alternateReason: line,
  changes: z.strictObject({ first: slug, second: slug, body: line, primaryPair: z.boolean() }),
});
// The two versions must never be visible in the same window. Keep the
// first versions together, then replay the same order after one edit each.
export function pairedScenes(input: unknown = read("switches")) {
  const stories = z.array(flip).nonempty().parse(input);
  return scenes(
    [false, true].flatMap((alternate) =>
      stories.map(({ id, language, records, changes: c, reason, alternateReason }) => {
        const one = records.find((r) => r.id === c.first),
          two = records.find((r) => r.id === c.second);
        if (!one || !two || one.via === two.via || c.body === two.body)
          throw Error("Invalid changed pair");
        return {
          id: (alternate ? "b-" : "a-") + id,
          language,
          reason: alternate ? alternateReason : reason,
          records: records.map((r) =>
            alternate && r.id === c.second ? { ...r, body: c.body } : r,
          ),
          pairs: alternate === c.primaryPair ? [] : [[c.first, c.second]],
        };
      }),
    ),
  );
}

export function counts() {
  return { expected: 0, offered: 0, useful: 0, complete: 0, exact: 0, top: 0, quiet: 0 };
}
const key = ([a, b]: Pair) => (a < b ? a + "/" + b : b + "/" + a);
export function credit(target: ReturnType<typeof counts>, wanted: Pair[], leads: Pair[]) {
  const gold = new Set(wanted.map(key));
  const matched = new Set(leads.map(key).filter((k) => gold.has(k)));
  target.expected += wanted.length;
  target.offered += leads.length;
  target.useful += matched.size;
  if (leads.length && gold.has(key(leads[0]!))) target.top++;
  if (gold.size && matched.size === gold.size) target.complete++;
  if (!gold.size && !leads.length) target.quiet++;
  if (matched.size === gold.size && leads.length === gold.size) target.exact++;
}

export function populate(
  db: ReturnType<typeof createFreshTestMemoryDatabase>,
  records: Scene["records"],
  reverse = false,
) {
  const docs = [...records]
    .sort((a, b) => b.hours - a.hours)
    .map((r) => {
      const at = new Date(now - r.hours * 3600000).toISOString();
      return {
        providerId: ProviderId("fictional"),
        sourceId: SourceId(r.via + ":sample"),
        externalId: r.id,
        title: r.title,
        content: r.body,
        contentHash: createHash("sha256").update(r.body).digest("hex"),
        metadata: { documentType: "file" },
        sourceCreatedAt: at,
        sourceUpdatedAt: at,
      };
    });
  upsertDocuments(db, reverse ? docs.reverse() : docs);
  const ids = new Map(
    db
      .prepare<[], { id: string; external_id: string }>("SELECT id,external_id FROM documents")
      .all()
      .map((r) => [r.id, r.external_id]),
  );
  if (
    ids.size !== docs.length ||
    new Set(ids.values()).size !== ids.size ||
    new Set(docs.map((d) => d.sourceCreatedAt)).size !== docs.length
  )
    throw Error("Fixture id or timestamp collision");
  return ids;
}

// The second pass assumes all offered records were read with no observation.
// It credits additional discoveries and charges every unnecessary reread.
function run(
  episodes: Scene[],
  desk: Scene["records"],
  trace: boolean,
  reverse = false,
  paired = false,
) {
  const cfg = resolveBrainSettings();
  if (cfg.synthesisLookbackMs !== 7 * 86400000) throw Error("Check the protocol window");
  const first = counts(),
    both = counts(),
    timings: number[] = [];
  const matches: boolean[] = [];
  let protectedChecks = 0;
  for (const episode of episodes) {
    const db = createFreshTestMemoryDatabase();
    try {
      const ids = populate(db, [...episode.records, ...desk], reverse);
      const recent = new RecentComparisons();
      const offered: Pair[] = [];
      for (let i = 0; i < 2; i++) {
        const at = now + i * 60000;
        const start = performance.now();
        const { leads } = planReflection(db, at, cfg, false, recent);
        timings.push(performance.now() - start);
        if (leads.length > 3) throw Error("Offer budget exceeded");
        recent.complete(leads, new Set(leads.flatMap((l) => l.ids)), at);
        for (const lead of leads) offered.push(pair.parse(lead.ids.map((id) => ids.get(id))));
        if (i === 0) {
          const before = first.exact;
          credit(first, episode.pairs, offered);
          if (paired) matches.push(first.exact > before);
        }
      }
      credit(both, episode.pairs, offered);
      if (trace)
        process.stderr.write(
          [episode.id, episode.pairs.map(key).join(","), offered.map(key).join(",")].join(" ") +
            "\n",
        );

      // Withdraw the newer half of every intended comparison. Test the
      // original visibility path in a fresh pass with no cooldown.
      const suppress =
        db.prepare(`INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at)
       SELECT provider_id,source_id,external_id,stream_id,? FROM documents WHERE external_id=?`);
      for (const [a, b] of episode.pairs) {
        const hours = (id: string) => episode.records.find((r) => r.id === id)!.hours;
        if (suppress.run(now, hours(a) < hours(b) ? a : b).changes !== 1)
          throw Error("Could not remove document");
        protectedChecks++;
      }
      const hidden = new Set(
        db
          .prepare<[], { external_id: string }>("SELECT external_id FROM removed_documents")
          .all()
          .map((r) => r.external_id),
      );
      if (
        hidden.size &&
        planReflection(db, now, cfg).leads.some((lead) =>
          lead.ids.some((id) => hidden.has(ids.get(id)!)),
        )
      )
        throw Error("Removed document appeared in a comparison");
    } finally {
      db.close();
    }
  }
  timings.sort((a, b) => a - b);
  const ms = (p: number) => Number(timings[Math.ceil(timings.length * p) - 1]!.toFixed(3));
  return {
    noise: desk.length,
    first,
    both,
    protectedChecks,
    ...(paired ? pairedTotals(matches) : {}),
    p50ms: ms(0.5),
    p95ms: ms(0.95),
  };
}

// Compress unrelated weeks onto the same calendar. A new stream cannot
// inherit another record's external ID. Micro-offsets keep tie-breaking
// independent of the generated SQLite document identifiers.
function multiplex(entries: Scene[], size: number) {
  const batches: Scene[] = [];
  for (let i = 0; i < entries.length; i += size) {
    const slice = entries.slice(i, i + size);
    const unique = (j: number, id: string) => "set-" + j + "-" + id;
    batches.push({
      id: "mix-" + i,
      language: "mixed",
      reason: "Take the union of the original labels.",
      pairs: slice.flatMap((s, j) => s.pairs.map(([a, b]): Pair => [unique(j, a), unique(j, b)])),
      records: slice.flatMap((s, j) =>
        s.records.map((r) => ({ ...r, id: unique(j, r.id), hours: r.hours + j / 100 })),
      ),
    });
  }
  return batches;
}

export function pairedTotals(matches: boolean[]) {
  const pairs = matches.length / 2;
  if (!Number.isInteger(pairs)) throw Error("Missing opposite history");
  return {
    pairs,
    bothVersions: matches.slice(0, pairs).filter((ok, i) => ok && matches[i + pairs]).length,
  };
}

export function pairedPacks(episodes: Scene[], size: number) {
  if (!Number.isInteger(size) || size < 1) throw Error("Invalid pack size");
  const n = episodes.length / 2;
  if (
    !Number.isInteger(n) ||
    episodes
      .slice(0, n)
      .some((a, i) => !a.id.startsWith("a-") || episodes[n + i]?.id !== "b-" + a.id.slice(2))
  )
    throw Error("Unmatched history");
  return [...multiplex(episodes.slice(0, n), size), ...multiplex(episodes.slice(n), size)];
}

export function background() {
  return z
    .array(z.tuple([z.number(), line, line]))
    .parse(read("desk"))
    .map(([hours, title, body], i) =>
      record.parse({ id: "desk-" + i, via: "scratch", hours, title, body }),
    );
}

export function evaluate(
  bank: "practice" | "transfer" | "challenge" | "references" | "switches",
  trace = false,
  reverse = false,
) {
  const paired = bank === "switches";
  const episodes = paired ? pairedScenes() : scenes(read(bank));
  const desk = background();
  return {
    bank,
    ...(reverse ? { reversed: true } : {}),
    episodes: episodes.length,
    control: episodes.filter((e) => !e.pairs.length).length,
    languages: new Set(episodes.map((e) => e.language)).size,
    records: episodes.reduce((n, e) => n + e.records.length, 0),
    runs: [[], desk].map((d) => run(episodes, d, bank === "practice" && trace, reverse, paired)),
    busy: [3, 6].map((size) => ({
      size,
      ...run(
        paired ? pairedPacks(episodes, size) : multiplex(episodes, size),
        desk,
        false,
        reverse,
        paired,
      ),
    })),
  };
}
if (import.meta.main) {
  const result = evaluate(
    process.argv.includes("--switches")
      ? "switches"
      : process.argv.includes("--challenge")
        ? "challenge"
        : process.argv.includes("--references")
          ? "references"
          : process.argv.includes("--transfer")
            ? "transfer"
            : "practice",
    process.argv.includes("--trace"),
    process.argv.includes("--reverse"),
  );
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}
