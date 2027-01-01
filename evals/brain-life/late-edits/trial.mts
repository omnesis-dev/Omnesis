// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { parseClaimMarkup } from "@omnesis/gateway/src/brain/knowledge/claims.js";
import {
  CONTEXTUAL_VERIFIER,
  knowledgeClaimContexts,
} from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import {
  prepareKnowledgeCues,
  publishKnowledgeCues,
} from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import {
  KNOWLEDGE_DISCOVERY_POLICY,
  recordKnowledgeCoverage,
} from "@omnesis/gateway/src/brain/knowledge/discovery.js";
import { listOrganizationAdmissions } from "@omnesis/gateway/src/brain/knowledge/organization.js";
import { readQualifiedKnowledgeSupport } from "@omnesis/gateway/src/brain/knowledge/qualified-support.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import { knowledgeClaimFingerprint } from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { recordKnowledgeDiscoveryTargets } from "@omnesis/gateway/src/brain/knowledge/work-lifecycle.js";
import {
  comparisonParents,
  selectLaterEvidence,
} from "@omnesis/gateway/src/brain/knowledge/later-evidence.js";
import { matchWorldChanges } from "@omnesis/gateway/src/brain/knowledge/world-routing.js";
import { publishPage, writeSource } from "../awareness/replay.mjs";
import type { SaveKnowledgeNodeInput } from "@omnesis/gateway/src/brain/knowledge/types.js";

const line = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^<>\r\n]+$/u);
const story = z.strictObject({
  id: line,
  language: line,
  title: line,
  claim: line,
  later: line,
  change: line,
  quiet: line,
});
type Story = z.infer<typeof story>;
const hour = 3600000;
const now = Date.parse("2028-06-28T14:00:00Z");

export function stories(input: unknown) {
  const rows = z.array(story).nonempty().parse(input);
  if (new Set(rows.map((s) => s.id)).size !== rows.length) throw Error("Repeated episode");
  const used = new Set<string>();
  for (const s of rows) {
    const code = s.title.match(/\b[A-Z]{2,3}-\d{5}\b/gu);
    if (
      !code ||
      code.length !== 1 ||
      used.has(code[0]!) ||
      !s.later.includes(code[0]!) ||
      !s.claim.includes(code[0]!) ||
      s.change === s.quiet ||
      [s.change, s.quiet].some((body) => body.includes(code[0]!) || Buffer.byteLength(body) > 128)
    )
      throw Error("Unmatched or ambiguous episode");
    used.add(code[0]!);
  }
  return rows;
}

// Only the earlier claim receives a scripted verification. Both rival
// bodies have the same heading, timestamps and insertion position.
export function play(
  s: Story,
  body: string,
  arrives: "before" | "after",
  desk: Story[] = [],
  compare = false,
) {
  const db = createFreshTestMemoryDatabase();
  try {
    function store(id: string, source: string, title: string, label: string, at: number) {
      const { id: key } = writeSource(
        db,
        { form: "page", id, source, title, label, date: new Date(at).toISOString() },
        at,
      );
      const revision = readKnowledgeSourceRevision(db, key);
      if (!revision) throw Error("Source version missing");
      return { id: key, revision };
    }
    const parent = store("prior", "notes:earlier", s.title, s.claim, now - 48 * hour);
    function arrive() {
      return store("candidate", "notices:later", s.later, body, now - hour);
    }
    function screen(row: ReturnType<typeof store>, at: number) {
      recordKnowledgeCoverage(
        db,
        {
          subjectId: row.id,
          inputRevision: row.revision,
          phase: "organization",
          policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
          status: "gated",
          reconsiderAt: now + 24 * hour,
        },
        at,
      );
    }
    const earlier = arrives === "before" ? arrive() : undefined;
    const match = (row: ReturnType<typeof store>) =>
      matchWorldChanges(db, { ...row, excluded: [], tasks: false }).filter(
        (m) => m.reason !== "possible_reply",
      );
    if (earlier) {
      if (match(earlier).length) throw Error("Premature route");
      screen(earlier, now - hour);
      for (const [i, other] of desk.entries()) {
        const at = now - hour + i + 1;
        screen(store("extra" + i, "notices:other", other.later, other.change, at), at);
      }
    }
    let suggested = false,
      selectionMs = 0;
    if (compare && earlier) {
      const before = performance.now();
      const originals = comparisonParents([
        { id: parent.id, sourceRevision: parent.revision, title: s.title },
      ]);
      const pair = selectLaterEvidence(db, { originals, excluded: [], tasks: false });
      selectionMs = performance.now() - before;
      if (
        pair &&
        (pair.parent !== parent.id ||
          pair.id !== earlier.id ||
          pair.parentRevision !== parent.revision ||
          pair.revision !== earlier.revision)
      )
        throw Error("Unrelated hint");
      if (
        listOrganizationAdmissions(db, { now, limit: 32, retryMs: hour }).some(
          (r) => r.kind === "coverage",
        )
      )
        throw Error("Advice changed admission");
      suggested = !!pair;
    }
    const ref = "source:" + parent.id;
    const input: SaveKnowledgeNodeInput = {
      kind: "wiki",
      id: "plan",
      title: s.title,
      expectedRevision: 0,
      markdown: '<claim id="fact" refs="' + ref + '">' + s.claim + "</claim>",
      inputVersions: { [ref]: parent.revision },
    };
    const originalClaim = parseClaimMarkup(input.markdown).claims[0]!;
    const context = knowledgeClaimContexts(input).get("fact");
    if (!context) throw Error("Missing context");
    input.claims = [
      {
        id: "fact",
        verification: {
          status: "verified",
          verifier: CONTEXTUAL_VERIFIER,
          fingerprint: knowledgeClaimFingerprint(
            originalClaim,
            input.inputVersions,
            undefined,
            context,
          ),
        },
      },
    ];
    publishPage(db, input, earlier ? now - 1000 : now - 2 * hour);
    const current = () =>
      readQualifiedKnowledgeSupport(db, "plan", { now }).verifiedSupport.length === 1;
    if (!current()) throw Error("Original claim missing");
    const start = performance.now();
    const updates = prepareKnowledgeCues(db);
    const elapsed = performance.now() - start;
    publishKnowledgeCues(db, updates);
    const candidate = earlier ?? arrive();
    const pending = listOrganizationAdmissions(db, { now, limit: 32, retryMs: hour }).filter(
      (e) => e.kind === "coverage",
    );
    if (pending.some((e) => e.id !== candidate.id)) throw Error("Wrong source became due");
    const admitted = !earlier || pending.length === 1;
    const routes = admitted ? match(candidate) : [];
    if (routes.some((r) => r.nodeId !== "plan" || r.claimId !== "fact"))
      throw Error("Misdirected route");
    if (routes.length)
      recordKnowledgeDiscoveryTargets(
        db,
        {
          sourceId: candidate.id,
          sourceRevision: candidate.revision,
          nodeIds: ["plan"],
          routes,
        },
        now,
      );
    const withheld = !current();
    if (withheld !== !!routes.length) throw Error("Proof does not agree with review");
    return { admitted, withheld, elapsed, suggested, selectionMs };
  } finally {
    db.close();
  }
}

export function replay(
  rows: Story[],
  arrives: "before" | "after",
  noise = 0,
  reverse = false,
  examine?: (id: string, change: ReturnType<typeof play>, quiet: ReturnType<typeof play>) => void,
) {
  if (
    noise < 0 ||
    !Number.isSafeInteger(noise) ||
    noise >= rows.length ||
    (noise && arrives === "after")
  )
    throw Error("Invalid comparison");
  const times: number[] = [];
  const waits: number[] = [];
  let proposed = 0,
    checks = 0,
    additional = 0;
  let admitted = 0,
    unnecessary = 0,
    withheld = 0,
    lost = 0,
    paired = 0;
  for (const [i, row] of rows.entries()) {
    const desk = Array.from({ length: noise }, (_, j) => rows[(i + j + 1) % rows.length]!);
    if (reverse) desk.reverse();
    const a = play(row, row.change, arrives, desk, true);
    const b = play(row, row.quiet, arrives, desk, true);
    if (arrives === "before") {
      examine?.(row.id, a, b);
      waits.push(a.selectionMs, b.selectionMs);
      if (a.suggested) proposed++;
      if (b.suggested) checks++;
      if (a.suggested && !a.withheld) additional++;
    }
    times.push(a.elapsed, b.elapsed);
    if (a.admitted) admitted++;
    if (b.admitted) unnecessary++;
    if (a.withheld) withheld++;
    if (b.withheld) lost++;
    if (a.withheld && !b.withheld) paired++;
  }
  times.sort((a, b) => a - b);
  waits.sort((a, b) => a - b);
  return {
    arrives,
    noise,
    reverse,
    stories: rows.length,
    admitted,
    unnecessary,
    withheld,
    lost,
    paired,
    ...(waits.length
      ? {
          suggestions: {
            proposed,
            checks,
            additional,
            p50ms: Number(waits[rows.length - 1]!.toFixed(3)),
            p95ms: Number(waits[Math.ceil(waits.length * 0.95) - 1]!.toFixed(3)),
          },
        }
      : {}),
    p50ReaderMs: Number(times[rows.length - 1]!.toFixed(3)),
    p95ReaderMs: Number(times[Math.ceil(times.length * 0.95) - 1]!.toFixed(3)),
  };
}

if (import.meta.main) {
  const [, , mode, ...extra] = process.argv;
  const sets = new Map([
    ["--transfer", "contrast.json"],
    ["--changes", "changes.json"],
    ["--prose", "prose.json"],
  ]);
  const file = mode === undefined ? "stories.json" : sets.get(mode);
  if (!file || extra.length) throw Error("Use --transfer, --changes, --prose or no arguments");
  const raw = readFileSync(new URL(file, import.meta.url));
  const rows = stories(JSON.parse(raw.toString()));
  const results = [
    replay(rows, "after"),
    replay(rows, "before"),
    replay(rows, "before", 24),
    replay(rows, "before", 24, true),
  ];
  process.stdout.write(
    JSON.stringify({ digest: createHash("sha256").update(raw).digest("hex"), results }, null, 2) +
      "\n",
  );
}
