// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  listKnowledgeNodes,
  listKnowledgeDirectory,
} from "../../packages/gateway/src/brain/knowledge/storage-read.js";
import { episodes } from "./cases.js";
import { database, populate } from "./replay.mjs";
import type { score } from "./score.mjs";

type Run = ReturnType<typeof score> & {
  model: string;
  usage: { input_tokens: number; output_tokens: number }[];
  promptChars: number;
  fingerprint: string;
};
type Row = Run["rows"][number];
const root = process.argv[2];
if (!root) throw Error("Supply the paired scratch directory");
const read = (pass: string) =>
  JSON.parse(readFileSync(join(root, pass, "result.json"), "utf8")) as Run;
const one = read("one"),
  two = read("two");
if (
  !one.model ||
  one.model !== two.model ||
  one.corpus !== two.corpus ||
  one.fingerprint === two.fingerprint ||
  one.rows.length !== two.rows.length ||
  one.rows.some((r, i) => r.key !== two.rows[i]?.key)
)
  throw Error("Incomparable runs");
const db = database();
populate(db, episodes, false);
const options = { limit: 500 };
const directory = {
  rows: listKnowledgeNodes(db, options).length,
  fullBytes: Buffer.byteLength(JSON.stringify(listKnowledgeNodes(db, options))),
  directoryBytes: Buffer.byteLength(JSON.stringify(listKnowledgeDirectory(db, options))),
  cueRows: db.prepare("SELECT count(*) n FROM knowledge_cues").pluck().get(),
};
db.close();
const overlap = one.rows.map((r, i) => r.available && two.rows[i]!.available);
const strict = (r: Row) => r.decision && r.saved && r.checks.every((c) => c.hit);
const describe = (run: Run) => {
  const { router, retrieval, synthesis, usage, promptChars, fingerprint } = run;
  const same = run.rows.filter((_, i) => overlap[i]);
  const used = usage.reduce((sum, t) => sum + t.input_tokens + t.output_tokens, 0);
  return {
    fingerprint,
    router,
    retrieval,
    synthesis,
    usage,
    promptChars,
    tokensPerSaved: Math.round(used / synthesis.saved),
    tokensPerStrict: Math.round(used / synthesis.all),
    sharedPackets: {
      count: same.length,
      action: same.filter((r) => r.decision).length,
      cited: same.filter((r) => r.complete).length,
      strict: same.filter(strict).length,
    },
  };
};
const compact = (r: Row) => ({
  available: r.available,
  decision: r.actual,
  anchors: r.checks.map((c) => Number(c.hit)).join(""),
  cited: r.complete,
  saved: r.saved,
  strict: strict(r),
});
const pairs = one.rows.map((r, i) => ({
  key: r.key,
  expected: r.expected,
  one: compact(r),
  two: compact(two.rows[i]!),
}));
process.stdout.write(
  JSON.stringify(
    {
      model: one.model,
      corpus: one.corpus,
      directory,
      first: describe(one),
      second: describe(two),
      pairs,
    },
    null,
    2,
  ) + "\n",
);
