// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { z } from "zod";
import { hash } from "../interpretations/world.mjs";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { readStories, worlds, type View } from "./cases.mjs";
import {
  checkPage,
  claim,
  direct,
  input,
  instructions,
  scenes,
  writingProtocol,
  type Scene,
} from "./run.mjs";

const sentences = new Intl.Segmenter("und", { granularity: "sentence" });
function ranges(body: string) {
  return Array.from(sentences.segment(body), ({ index, segment }) => ({
    index,
    end: index + segment.length,
    text: segment.trim(),
  }));
}

// Never guess which occurrence was cited or reach across a record boundary.
export function expandQuote(body: string, quote: string) {
  const index = body.indexOf(quote);
  if (!quote.trim() || index < 0 || body.lastIndexOf(quote) !== index) return quote;
  const touched = ranges(body).filter((s) => s.index < index + quote.length && s.end > index);
  if (!touched.length) return quote;
  const full = body.slice(touched[0]!.index, touched.at(-1)!.end);
  return full.includes(quote) ? full : quote;
}
const coordinate = z.strictObject({ source: z.string(), sentence: z.int().positive() });
export const bound = z.strictObject({
  statements: z.array(
    z.strictObject({
      evidence: z.array(coordinate),
      ...claim.omit({ support: true }).shape,
    }),
  ),
});
type Page = ReturnType<typeof checkPage>;
type Version = "ordinary" | "expanded" | "bound";

export function numbered(s: Scene) {
  const records = s.view.records.map(({ body, source }) => ({
    source,
    sentences: ranges(body).map(({ text }, i) => ({ sentence: i + 1, text })),
  }));
  return JSON.stringify({ title: s.view.title, records });
}
export function anchored(s: Scene) {
  return [
    ...instructions(s),
    "Return up to four concise standalone statements for this subject in the language of the records. Maximum 150 characters each and 360 characters total. Use modality and attribution (empty if none). Preserve precise qualifiers and the details needed to make sense of the outcome. Avoid copying full records.",
    "Choose evidence BEFORE each statement. List its supporting (source, sentence) numbers. Include enough context to establish every part, including who did or said it. Reference the exact sentence that establishes a qualification or earlier detail. Use as few sentences as suffice. State only what these sentences themselves support.",
    "Check each clause, including background details. Could that action still be pending? Did the stated actor actually perform it, on that object? Keep a request, permission, trial or promise at the stage shown. Never invent a speaker. Leave attribution empty when unknown. Audit the practical detail from each record before omitting it.",
    numbered(s),
  ].join("\n");
}

export function resolvePage(s: View, raw: unknown) {
  const rows = bound.safeParse(raw).data?.statements ?? [];
  const lookup = new Map(s.records.map((r) => [r.source, ranges(r.body)]));
  const statements = rows.map(({ evidence, ...fields }) => {
    const refs = new Set<string>();
    const support = evidence.flatMap(({ source, sentence }) => {
      const key = JSON.stringify([source, sentence]);
      if (refs.has(key)) return [];
      refs.add(key);
      // An invalid number must reject this statement even if a second
      // coordinate resolves. The empty quote cannot pass checkPage.
      return [{ source, quote: lookup.get(source)?.[sentence - 1]?.text ?? "" }];
    });
    return { ...fields, support };
  });
  return checkPage("ordinary", s, { statements });
}

export function expandPage(s: View, page: Page): Page {
  const docs = new Map(s.records.map((d) => [d.source, d.body]));
  return {
    ...page,
    kept: page.kept.map((c) => ({
      ...c,
      support: c.support.map((ref) => ({
        ...ref,
        quote: expandQuote(docs.get(ref.source)!, ref.quote),
      })),
    })),
  };
}
export const independentStories = () => readStories("fresh");
export function scenesFor(name: string): Scene[] {
  if (name !== "fresh") return scenes(name);
  return worlds(independentStories()).map(({ story, choice, view }) => ({
    order: "time",
    id: story.id + choice,
    view,
  }));
}
export function versions(name: string) {
  return scenesFor(name).flatMap((scene, i) => {
    const order: Exclude<Version, "expanded">[] =
      name !== "fresh" ? ["bound"] : i % 2 ? ["bound", "ordinary"] : ["ordinary", "bound"];
    return order.map((arm) => ({
      arm,
      unit: { i, scene, input: arm === "ordinary" ? input("ordinary", scene) : anchored(scene) },
    }));
  });
}

export async function compareAnchors(session: ReturnType<typeof argumentsFor>) {
  const packets = versions(session.bank).map((p) => ({
    ...p,
    dir: join(session.root, p.arm + "-" + p.unit.i),
  }));
  const schemas = { ordinary: z.toJSONSchema(direct), bound: z.toJSONSchema(bound) };
  const plan = {
    bank: session.bank,
    schemas,
    rules: writingProtocol(session.bank, "anchors"),
    requests: packets.map(({ arm, unit }) => [arm, unit.scene.id, hash(unit.input)]),
  };
  const results: { id: string; arm: Version; page: Page }[] = [];
  const count = () => ({
    n: 0,
    hasText: 0,
    offered: 0,
    kept: 0,
    fits: 0,
    wordsBytes: 0,
    supportBytes: 0,
    fresh: 0,
    cached: 0,
    output: 0,
  });
  const stats = { ordinary: count(), expanded: count(), bound: count() };
  const audit = await replay(
    session,
    plan,
    packets,
    (arm) => schemas[arm === "ordinary" ? "ordinary" : "bound"],
    (arm, { scene }, raw, usage) => {
      const original = arm === "ordinary";
      const page = original ? checkPage("ordinary", scene.view, raw) : resolvePage(scene.view, raw);
      function record(key: Version, p: Page) {
        results.push({ id: scene.id, arm: key, page: p });
        const meter = stats[key];
        meter.n++;
        meter.hasText += Number(p.kept.length > 0);
        meter.offered += p.offered;
        meter.kept += p.kept.length;
        meter.fits += Number(p.fits && p.offered === p.kept.length && !!p.kept.length);
        for (const c of p.kept) {
          meter.wordsBytes += Buffer.byteLength(c.text);
          for (const s of c.support) meter.supportBytes += Buffer.byteLength(s.quote);
        }
        if (usage && key !== "expanded") {
          meter.fresh += usage.inputTokens;
          meter.cached += usage.cachedTokens;
          meter.output += usage.outputTokens;
        }
      }
      if (original) {
        record("ordinary", page);
        record("expanded", expandPage(scene.view, page));
      } else record("bound", page);
    },
  );
  return { results, report: { ...audit, stats } };
}

if (import.meta.main) {
  const { report } = await compareAnchors(argumentsFor(["changes", "subjects", "fresh"] as const));
  process.stdout.write(JSON.stringify(report) + "\n");
}
