// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  CREDENTIAL_WORDS,
  decisionChoices,
  keepLineEndings,
  mentionsCredentialRule,
  POLICY_COLUMNS,
  readPolicy,
  replaceSection,
  sectionBody,
  setCredentialApproval,
  setDecision,
  type PolicyDecision,
} from "./policy-sections.js";

const fixture = JSON.parse(
  readFileSync(
    new URL("../../../../../wire-fixtures/privacy-policy-sections.json", import.meta.url),
    "utf8",
  ),
);
const policies: [string, any][] = fixture.policies.map((entry: any) => [entry.name, entry]);
const DECISIONS: PolicyDecision[] = ["allow", "reduce", "approve", "deny"];

const apply = (text: string, splice: any) =>
  splice && text.slice(0, splice.at) + splice.insert + text.slice(splice.at + splice.remove);
const joined = (text: string) =>
  readPolicy(text)
    .sections.map((section: any) => section.text)
    .join("");

/** Repeatable texts made of the pieces a policy goes wrong on. */
function hostileTexts(count: number): string[] {
  const table =
    "| Information | Existence | Summary | Exact or original |\n| --- | --- | --- | --- |\n";
  const pieces = [
    "\n",
    "\r\n",
    "\r",
    "\n\n",
    " ",
    "\t",
    "# One\n",
    "## Two\r\n",
    "### \n",
    "#not\n",
    "```\n",
    "```js\n",
    "~~~~\n",
    "~~~\n",
    "words",
    "Cafe\u0301 🎧\n",
    "\u00a0\u2028",
    "|",
    table,
    `${table}| Recipes | Allow | Deny | Deny |\n`,
    "| Music |  allow | RELEASE WITH REDUCTIONS|Deny |\r\n",
    `| ${CREDENTIAL_WORDS.rowLabel} | Deny | Deny | Approval required |\n`,
    `${CREDENTIAL_WORDS.heading}\n`,
    `${CREDENTIAL_WORDS.clause}\n`,
    CREDENTIAL_WORDS.denySentence,
    CREDENTIAL_WORDS.approvalSentence,
  ];
  let seed = 7;
  const next = (below: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % below;
  return Array.from({ length: count }, () =>
    Array.from({ length: next(14) }, () => pieces[next(pieces.length)]).join(""),
  );
}

describe("a policy as sections", () => {
  it.each(policies)("reads %s as every client does", (_name, entry) => {
    const policy = readPolicy(entry.text);
    expect(
      policy.sections.map(({ kind, title, preview, start, bodyEnd, end }: any) => ({
        kind,
        title,
        preview,
        start,
        bodyEnd,
        end,
      })),
    ).toEqual(entry.sections);
    expect(
      policy.table?.rows.map(({ label, existence, summary, exact }: any) => ({
        label,
        existence,
        summary,
        exact,
      })) ?? null,
    ).toEqual(entry.rows);
    expect(policy.credentials).toMatchObject(entry.credentials);
    expect(joined(entry.text)).toBe(entry.text);
  });

  it.each(policies)("edits %s as every client does", (_name, entry) => {
    for (const { label, column, decision, result } of entry.decisions) {
      expect(setDecision(entry.text, label, column, decision)).toBe(apply(entry.text, result));
    }
    for (const { asks, result } of entry.credentialApproval) {
      expect(setCredentialApproval(entry.text, asks)).toBe(apply(entry.text, result));
    }
    const { sections } = readPolicy(entry.text);
    for (const { section, typed, result } of entry.typed) {
      expect(replaceSection(entry.text, sections[section], typed)).toBe(apply(entry.text, result));
    }
  });

  it("puts any text back together as it was, and changes only the cell that was chosen", () => {
    const texts = [...policies.map(([, entry]) => entry.text), ...hostileTexts(4_000)];
    let tables = 0;
    for (const text of texts) {
      const policy = readPolicy(text);
      expect(joined(text)).toBe(text);
      for (const section of policy.sections) {
        if (section.kind === "table") continue;
        const shown = sectionBody(section);
        expect(replaceSection(text, section, shown)).toBe(text);
        expect(replaceSection(text, section, shown.replace(/\r\n?/g, "\n"))).toBe(text);
      }
      if (!policy.table) continue;
      tables += 1;
      for (const row of policy.table.rows) {
        for (const column of POLICY_COLUMNS) {
          const { start, end } = row.cells[column];
          for (const decision of DECISIONS) {
            const next = setDecision(text, row.label, column, decision);
            if (next === null) continue;
            expect(next.slice(0, start)).toBe(text.slice(0, start));
            expect(next.slice(next.length - (text.length - end))).toBe(text.slice(end));
            const plain = (policyText: string) =>
              readPolicy(policyText).table!.rows.map(
                ({ cells: _cells, ...decisions }: any) => decisions,
              );
            expect(plain(next)).toEqual(
              plain(text).map((each: any) =>
                each.label === row.label ? { ...each, [column]: decision } : each,
              ),
            );
          }
          expect(setDecision(text, row.label, column, row[column])).toBe(text);
        }
      }
    }
    expect(tables).toBeGreaterThan(50);
  });

  it("offers no reduction for existence, and nothing for credentials that the clause would overrule", () => {
    const open = readPolicy(fixture.policies.find((entry: any) => entry.name === "guarded").text);
    const [plain] = open.table!.rows;
    expect(decisionChoices(open, plain, "existence")).toEqual(["allow", "approve", "deny"]);
    expect(decisionChoices(open, plain, "exact")).toEqual(DECISIONS);
    const credentials = open.credentials.row!;
    expect(decisionChoices(open, credentials, "exact")).toEqual(["approve", "deny"]);
    expect(decisionChoices(open, credentials, "summary")).toEqual(DECISIONS);

    const blocked = readPolicy(setCredentialApproval(open.text, false)!);
    expect(decisionChoices(blocked, blocked.credentials.row!, "summary")).toEqual([
      "allow",
      "reduce",
      "deny",
    ]);
    expect(blocked.credentials).toMatchObject({ asks: false, agree: true });
  });

  it("never lets one cell contradict the clause", () => {
    const { text } = fixture.policies.find((entry: any) => entry.name === "guarded");
    expect(setDecision(text, CREDENTIAL_WORDS.rowLabel, "exact", "deny")).toBeNull();
    expect(setDecision(text, CREDENTIAL_WORDS.rowLabel, "summary", "deny")).not.toBeNull();
    const blocked = setCredentialApproval(text, false)!;
    expect(setDecision(blocked, CREDENTIAL_WORDS.rowLabel, "summary", "approve")).toBeNull();
  });

  it("points out the sections that decide what happens to credentials", () => {
    const { sections } = readPolicy(
      fixture.policies.find((entry: any) => entry.name === "guarded").text,
    );
    expect(sections.filter(mentionsCredentialRule).map((section: any) => section.title)).toEqual([
      "Never released automatically",
      "Always requires approval",
    ]);
  });

  it("keeps the line endings of the lines that were not retyped", () => {
    expect(keepLineEndings("a\r\nb\nc\rd", "a\nb\nnew\nc\nd")).toBe("a\r\nb\nnew\r\nc\rd");
    expect(keepLineEndings("a\r\nb", "a")).toBe("a");
    expect(keepLineEndings("a", "a\nb", "x\r\ny")).toBe("a\r\nb");
  });

  it("refuses to replace a section the policy no longer holds", () => {
    const [section] = readPolicy("# Mine\n\nWords.\n").sections;
    expect(replaceSection("# Other\n\nWords.\n", section, "# Mine\n\nNew.")).toBeNull();
  });
});
