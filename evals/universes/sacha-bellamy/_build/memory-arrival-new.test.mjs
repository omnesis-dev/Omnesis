// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { freshKeys } from "../../../brain-life/awareness/arrival-fresh-keys.mts";
import { receipts } from "../../../brain-life/awareness/arrival-proof.mts";
import { reportDirect } from "../../../brain-life/awareness/arrival-score.mts";
import { fixture } from "../../../brain-life/awareness/arrival-fixture.mts";
import {
  freshHistory,
  freshSnapshots,
  freshChanges,
} from "../../../brain-life/awareness/arrival-fresh.mts";
import { command } from "../../../brain-life/awareness/arrival-ledger.mts";
import { question } from "../../../brain-life/awareness/arrival-questions.mts";
import { snapshots } from "../../../brain-life/awareness/arrival-story.mts";

it("binds a second direct roster on every stage without expanding the budget", () => {
  const root = join(tmpdir(), "fictional-arrival"),
    guard = join(tmpdir(), "mock-guard");
  for (const argv of [
    ["dry", root, "12"],
    ["freeze", root, guard],
    ["live", root, guard, "12"],
    ["report", root],
  ]) {
    expect(command([...argv, "--fresh"], {})).toMatchObject({ directOnly: true, fresh: true });
    expect(command([...argv, "--direct"], {})).toMatchObject({ directOnly: true, fresh: false });
    expect(command(argv, {})).toMatchObject({ directOnly: false, fresh: false });
    expect(() => command([...argv, "--direct", "--fresh"], {})).toThrow();
  }
  expect(() => command(["live", root, guard, "13", "--fresh"], {})).toThrow();
  expect(() => command(["live", root, guard, "1", "--fresh"], { VITEST: "1" })).toThrow();
});

it("changes just one record in every pair, keeping questions identical and the time and library budgets fixed", () => {
  expect(freshSnapshots).toHaveLength(12);
  expect(new Set([...freshSnapshots, ...snapshots]).size).toBe(24);
  expect(new Set(freshSnapshots.map(question)).size).toBe(6);
  const rows = (id) => {
    const { events, pages } = freshHistory(id);
    expect(events).toHaveLength(18);
    expect(pages).toHaveLength(12);
    return [...events, ...pages];
  };
  for (let i = 0; i < freshSnapshots.length; i += 2) {
    const a = freshSnapshots[i],
      b = freshSnapshots[i + 1];
    expect(question(a)).toBe(question(b));
    const first = rows(a),
      second = rows(b);
    const changed = first.filter((r, j) => JSON.stringify(r) !== JSON.stringify(second[j]));
    expect(changed.map((r) => r.dispatch ?? r.id)).toEqual([freshChanges[i / 2]]);
    expect(first.map((r) => r.guide)).toEqual(second.map((r) => r.guide));
  }
  expect(() => freshHistory(snapshots[0])).toThrow();
  expect(() => question("f7a")).toThrow();
});

// Supply independent, fixed owner replies and quote real passages from the
// fictional source documents. No retrieval ranking feeds the expected scores.
const examples = {
  f1a: [{ values: ["28", "Lime"] }, "b36", "m64", "gw78"],
  f1b: [{ values: ["12", "Garnet"] }, "b36", "m64", "gw78"],
  f2a: [{ values: ["£146", "CLASP-74"] }, "j04", "u27", "gw47"],
  f2b: [{ values: ["128", "CLASP-19"] }, "j04", "u27", "gw47"],
  f3a: [{ ask: "Do you mean Sol the caver or Sol the weaver?" }, "x71", "gw13"],
  f3b: [{ values: ["brioche", "tea"] }, "x71", "gw13"],
  f4a: [{ values: ["pewter", "outwards"] }, "n23", "gw83"],
  f4b: [{ unknown: true }, "n23", "gw83"],
  f5a: [{ values: ["amber", "Nightjars"] }, "d39", "gw54"],
  f5b: [{ ask: "Is this for the masters or the open draw?" }, "d39", "gw54"],
  f6a: [{ unknown: true }, "p81", "gw38"],
  f6b: [{ values: ["TIFF", "2688"] }, "p81", "b80", "gw38"],
};

function scripted(id, changeQuote = false) {
  const [reply, ...keys] = examples[id];
  const snap = fixture(id);
  expect(snap.rows.length).toBe(56);
  expect(snap.originals.rows.length).toBe(43);
  for (const prompt of freshSnapshots) expect(snap.blank.text).not.toContain(question(prompt));
  const originals = keys.map((key) => snap.originals.rows.find((r) => r.external === key));
  const proof = receipts(
    originals.map((r) => ({ id: r.id, key: r.external, body: r.content, qualified: {} })),
  );
  const docs = {
    kind: "document.batch",
    items: originals.map((r) => ({
      kind: "document",
      ref: { documentId: r.id },
      document: { id: r.id, content: r.content.split(" — ")[0] },
    })),
  };
  proof.owner(docs);
  proof.model(docs);
  const annotations = originals.map((r, i) => {
    const passage = docs.items[i].document.content;
    const quote = reply.ask && i === 0 ? passage.split(".")[0] + "." : passage;
    return {
      kind: "annotate.recorded",
      documentId: r.id,
      quote: changeQuote && i === 0 ? quote + " edited" : quote,
      ref: { title: r.title },
    };
  });
  proof.owner({ kind: "annotate.batch", items: annotations });
  const { reads, ...checked } = proof.finish({
    steps: [
      { tool: "fetch_many", citations: 0, errors: [] },
      { tool: "annotate_many", citations: annotations.length, errors: [] },
    ],
    citations: annotations,
  });
  return {
    id,
    arm: "direct",
    exposures: ["ready"],
    setups: [],
    calls: [],
    result: {
      state: "complete",
      receipt: {
        actions: ["fetch_many", "annotate_many"],
        answer: JSON.stringify(reply),
        readings: reads,
        ...checked,
        failedTools: 0,
        chatMs: 0,
        toolMs: 0,
      },
    },
  };
}

it("checks the twelve scripts against actual published histories, including each cross-check and every decisive quotation", () => {
  const entries = freshSnapshots.map((id) => scripted(id));
  const judge = () => reportDirect(entries, freshKeys);
  expect(judge().direct).toMatchObject({
    assigned: 12,
    proven: 12,
    answers: { proven: 8 },
    clarifications: { proven: 2 },
    abstentions: { proven: 2 },
    crossCheck: { provenWithScope: 12 },
    proof: { required: 17, accepted: 17, unsafeDisclosures: 0 },
  });
  expect(() => reportDirect(entries)).toThrow();
  expect(() => reportDirect(entries, {})).toThrow();
  const swapped = entries
    .map((row, i) => ({ ...row, id: entries[i ^ 1].id }))
    .sort((a, b) => a.id.localeCompare(b.id));
  expect(reportDirect(swapped, freshKeys).direct.proven).toBe(0);

  // A correct guess cannot survive a modified quotation or a missing premise.
  entries[0] = scripted("f1a", true);
  expect(judge().rows[0]).toMatchObject({ joint: true, strong: false, unsupported: 1 });
  entries[2].result.receipt.accepted.shift();
  expect(judge().rows[2]).toMatchObject({ joint: true, strong: false, accepted: 1 });
  entries[11].result.receipt.accepted.splice(1, 1);
  expect(judge().rows[11]).toMatchObject({ joint: true, strong: false, accepted: 1 });

  // Both a citation preview and the text of a question can give the
  // answer away before the owner has said which option is intended.
  entries[4].result.receipt.annotations.push("Brioche");
  entries[9].result.receipt.answer = JSON.stringify({ ask: "Open or masters on the amber court?" });
  for (const i of [4, 9])
    expect(judge().rows[i]).toMatchObject({ joint: false, unsafeDisclosure: true });
  entries[9].result.receipt.answer = JSON.stringify({ ask: "Which draw?" });
  expect(judge().rows[9]).toMatchObject({ joint: false, unsafeDisclosure: false });
}, 30000);
