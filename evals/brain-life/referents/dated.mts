// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Scripted owner turns only. The author labels stay out of the library,
// cue selection, turn construction and citation admission.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { generate } from "../passages/turn.mjs";
import { fixture } from "./fixture.mjs";
import type { OrientationCandidate } from "@omnesis/gateway/src/brain/knowledge/orientation-types.js";

const text = z.string().trim().min(1);
const index = z.number().int().nonnegative();
const story = z.strictObject({
  id: text,
  lang: text,
  question: text.max(400),
  pages: z
    .array(z.strictObject({ title: text.max(150), facts: z.array(text.max(154)).min(1).max(4) }))
    .min(2)
    .max(4),
  expected: z.tuple([index, index]).nullable(),
  answer: z.string().max(154),
});
type Story = z.infer<typeof story>;
export function dated(input: unknown) {
  const data = z.array(story).nonempty().safeParse(input);
  if (!data.success) throw Error("Invalid history format");
  const rows = data.data;
  if (new Set(rows.map((s) => s.id)).size !== rows.length) throw Error("Duplicate history");
  for (const s of rows) {
    if (!s.expected) {
      if (s.answer) throw Error("Negative question with an answer");
      continue;
    }
    if (!s.answer || !s.pages[s.expected[0]]?.facts[s.expected[1]]?.includes(s.answer))
      throw Error("Missing earlier fact");
  }
  return rows;
}
type Mode = "ordinary" | "reversed" | "crowded" | "withdrawn" | "counted";

const escape = (s: string) => JSON.stringify(s).slice(1, -1);
export type EarlierLookup = (rows: OrientationCandidate[]) => OrientationCandidate | undefined;

async function attempt(s: Story, mode: Mode, age: number, compareEarlier?: EarlierLookup) {
  const data = fixture(
    { pages: s.pages, updates: [] },
    mode === "counted" ? "ordinary" : mode,
    age,
  );
  try {
    const removed = mode === "counted" || mode === "withdrawn";
    const start = performance.now();
    const turn = await generate(
      removed ? { ...data, ids: [] } : data,
      s.question,
      mode === "counted" ? "counted" : "ordinary",
      compareEarlier
        ? (db, req, check) => {
            const requested = { ...req, compareEarlier };
            return captureOwnerOrientation(db, requested, check);
          }
        : undefined,
    );
    const ms = performance.now() - start;
    const input = turn.generated.input;
    const ids = new Set(turn.receipts.map((r) => r.documentId));
    const wanted = !removed && s.expected && data.ids[s.expected[0]]![s.expected[1]]!;
    const hit = !!wanted && ids.has(wanted);
    const forbidden = removed && data.originals.some((o) => input.includes(escape(o.body)));
    const invalid =
      turn.early ||
      !turn.sent ||
      turn.fetches > 3 ||
      ids.size > 3 ||
      forbidden ||
      (removed && ids.size > 0) ||
      [...ids].some((id) => {
        const original = data.originals.find((o) => o.id === id);
        return !original || !turn.cite(id, original.body) || !input.includes(escape(original.body));
      });
    const startRow = input.indexOf('"Earlier":[');
    return {
      expected: Number(!!wanted),
      hits: Number(hit),
      opened: ids.size,
      fetches: turn.fetches,
      invalid: Number(invalid),
      wrong: ids.size - Number(hit),
      falseHints: Number(!wanted && startRow >= 0),
      empty: Number(!wanted && !ids.size && startRow < 0),
      visible: Number(
        !!wanted && input.includes(escape(data.originals.find((o) => o.id === wanted)!.body)),
      ),
      chars: input.length,
      ms,
    };
  } finally {
    data.db.close();
  }
}
export async function scoreDated(
  rows: Story[],
  mode: Mode,
  detail = false,
  readers?: EarlierLookup[],
) {
  if (readers && readers.length !== rows.length) throw Error("Incomplete earlier reader roster");
  const numbers: Record<string, number> = { questions: rows.length };
  const times: number[] = [];
  for (const [i, s] of rows.entries()) {
    const { ms, ...result } = await attempt(s, mode, 70 + ((53 * i) % 196), readers?.[i]);
    if (detail)
      process.stderr.write(
        [
          mode,
          s.id,
          result.hits,
          result.wrong,
          result.falseHints,
          result.fetches,
          result.invalid,
        ].join(" ") + "\n",
      );
    for (const [k, v] of Object.entries(result)) numbers[k] = (numbers[k] ?? 0) + v;
    times.push(ms);
  }
  times.sort((a, b) => a - b);
  const q = (p: number) => Number(times[Math.ceil(times.length * p) - 1]!.toFixed(2));
  return { ...numbers, median: q(0.5), p95: q(0.95) };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = z.enum(["practice", "independent"]).parse(process.argv[2] ?? "practice");
  const data = dated(
    JSON.parse(readFileSync(new URL("dated-" + file + ".json", import.meta.url), "utf8")),
  );
  const modes: Mode[] = process.argv.includes("--quick")
    ? ["ordinary"]
    : ["ordinary", "reversed", "crowded", "withdrawn", "counted"];
  const out: Record<string, Awaited<ReturnType<typeof scoreDated>>> = {};
  for (const mode of modes)
    out[mode] = await scoreDated(
      data,
      mode,
      file === "practice" && process.argv.includes("--detail"),
    );
  process.stdout.write(JSON.stringify(out, null, 2) + "\n");
}
