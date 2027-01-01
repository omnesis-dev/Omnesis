// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Offline first drafts. No calls to the publication verifier in this study.
import { join } from "node:path";
import { z } from "zod";
import { hash } from "../interpretations/world.mjs";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { readStories, worlds, type View } from "./cases.mjs";
import { instructions, writingProtocol, type Scene } from "./run.mjs";
import { anchored, bound, numbered, resolvePage, scenesFor } from "./anchors.mjs";

const one = bound.shape.statements.element;
const short = z.strictObject({ state: one, detail: one.nullable(), context: one.nullable() });
const schemas = { short: z.toJSONSchema(short), bound: z.toJSONSchema(bound) };
type Arm = keyof typeof schemas;
export const chapters = () => readStories("chapters");
export function inputs(bank: string): Scene[] {
  if (bank !== "chapters") return scenesFor(bank);
  return worlds(chapters()).map(({ story, choice, view }) => ({
    id: story.id + choice,
    order: "time",
    view,
  }));
}
export function compact(s: Scene) {
  return [
    ...instructions(s),
    "Make a small reference in the language of the records. Spend one short sentence per slot. Aim for 75 characters each (150 maximum, 360 overall). Select the supporting (source, sentence) numbers BEFORE writing each. Include the sentences that establish every detail and qualification. Give modality. Leave attribution empty unless you know the speaker.",
    "state: What became of the main undertaking? State its last established stage and distinguish the exact person, object and occasion. If the outcome is unknown, keep what was established and what is still open. Never substitute a trial, similar event or intention for the outcome.",
    "detail: What precise practical constraint, method or exception would someone need to remember to do this? Rescue it from the earlier evidence even if the plan changed. Preserve the original units, names and scope.",
    "context: Keep a different useful fact or reason from the records that the other two lines miss. Avoid narrative background, repetition and speculation. Use null for either optional slot when there is no such information. Use only cited facts. Keep each assertion independently understandable.",
    numbered(s),
  ].join("\n");
}
export function assemble(view: View, answer: unknown) {
  const data = short.safeParse(answer).data;
  const page = resolvePage(view, {
    statements: data ? [data.state, data.detail, data.context].filter(Boolean) : [],
  });
  // An optional fact must never stand in for a rejected state. Keep the
  // original offer count and length even when there is no page to grade.
  if (
    data &&
    page.kept.length < page.offered &&
    !resolvePage(view, { statements: [data.state] }).kept.length
  )
    return { ...page, kept: [] };
  return page;
}
type Page = ReturnType<typeof assemble>;
export function fullSupport(view: View, page: Page): Page {
  const records = new Map(view.records.map((d) => [d.source, d.body]));
  return {
    ...page,
    kept: page.kept.map((k) => ({
      ...k,
      support: [...new Set(k.support.map((x) => x.source))].map((source) => {
        const quote = records.get(source);
        if (!quote) throw Error("Absent source");
        return { source, quote };
      }),
    })),
  };
}

function meter() {
  return {
    n: 0,
    nonempty: 0,
    offered: 0,
    kept: 0,
    fits: 0,
    text: 0,
    passages: 0,
    full: 0,
    fresh: 0,
    cached: 0,
    output: 0,
  };
}
export async function run(session: ReturnType<typeof argumentsFor>) {
  const both = session.bank === "chapters";
  const packets = inputs(session.bank).flatMap((scene, i) => {
    const order: Arm[] = both ? (i % 2 ? ["bound", "short"] : ["short", "bound"]) : ["short"];
    return order.map((arm) => ({
      arm,
      dir: join(session.root, arm + "-" + i),
      unit: { scene, input: arm === "short" ? compact(scene) : anchored(scene) },
    }));
  });
  const plan = {
    schemas,
    bank: session.bank,
    rules: writingProtocol(session.bank, "compact"),
    requests: packets.map(({ arm, unit }) => [arm, unit.scene.id, hash(unit.input)]),
  };
  const stats = { short: meter(), bound: meter() };
  const results: { arm: Arm; id: string; page: Page }[] = [];
  const bytes = (p: Page) =>
    p.kept.reduce((n, c) => n + c.support.reduce((a, r) => a + Buffer.byteLength(r.quote), 0), 0);
  const audit = await replay(
    session,
    plan,
    packets,
    (arm) => schemas[arm as Arm],
    (k, { scene }, raw, usage) => {
      const arm = k as Arm;
      const page = arm === "short" ? assemble(scene.view, raw) : resolvePage(scene.view, raw);
      const m = stats[arm];
      m.n++;
      if (usage) {
        m.fresh += usage.inputTokens;
        m.cached += usage.cachedTokens;
        m.output += usage.outputTokens;
      }
      m.offered += page.offered;
      m.kept += page.kept.length;
      m.nonempty += Number(page.kept.length > 0);
      m.fits += Number(page.fits && page.kept.length > 0 && page.kept.length === page.offered);
      m.text += Buffer.byteLength(page.kept.map((c) => c.text).join(""));
      m.passages += bytes(page);
      m.full += bytes(fullSupport(scene.view, page));
      results.push({ id: scene.id, arm, page });
    },
  );
  return { results, report: { ...audit, stats } };
}
if (import.meta.main) {
  const { report } = await run(argumentsFor(["fresh", "chapters", "subjects"] as const));
  process.stdout.write(JSON.stringify(report) + "\n");
}
