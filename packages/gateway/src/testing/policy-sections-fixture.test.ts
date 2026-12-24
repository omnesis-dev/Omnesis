// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  applyPrivacyPolicySchemaEdit,
  parsePrivacyPolicySchema,
} from "../privacy/policy-schema.js";
import {
  effectivePrivacyPolicy,
  PRIVACY_POLICY_APPROVAL_SECTION_HEADING,
  PRIVACY_POLICY_CREDENTIAL_APPROVAL_CLAUSE,
  PRIVACY_POLICY_CREDENTIAL_APPROVAL_SENTENCE,
  PRIVACY_POLICY_CREDENTIAL_DENY_SENTENCE,
  PRIVACY_POLICY_CREDENTIAL_ROW_LABEL,
  PRIVACY_POLICY_TEMPLATES,
} from "../privacy/policy-store.js";
import {
  applySplice,
  POLICY_SECTIONS_FIXTURE,
  renderPolicySectionsFixture,
  type PolicySectionsCase,
} from "./policy-sections-fixture.js";
import type {
  PrivacyExistenceDecision,
  PrivacyPolicyDecision,
  PrivacyPolicySchemaEdit,
} from "@omnesis/types/privacy";

const ROOT = join(import.meta.dirname, "..", "..", "..", "..");
const { credentialWords, policies } = POLICY_SECTIONS_FIXTURE;
const named = policies.map((entry) => [entry.name, entry] as const);

/** The gateway writes a whole table in one spelling; both sides are compared in it. */
function inOneSpelling(policy: string): string {
  const { label } = parsePrivacyPolicySchema(policy)!.rows[0]!;
  return applyPrivacyPolicySchemaEdit(policy, { row: label })!;
}

const resultOf = ({ text }: PolicySectionsCase, splice: { at: number } | null): string | null =>
  splice && applySplice(text, splice as Parameters<typeof applySplice>[1]);

describe("the policies every client's section editor is tested against", () => {
  it("are the same file for every client, and what this build defines", () => {
    for (const directory of [
      "wire-fixtures",
      "ios/Tests/OmnesisTests/wire-fixtures",
      "android/core-transport/src/test/resources/wire-fixtures",
    ]) {
      expect(
        readFileSync(join(ROOT, directory, "privacy-policy-sections.json"), "utf8"),
        `${directory} has drifted; run \`npm run wire-fixtures\``,
      ).toBe(renderPolicySectionsFixture());
    }
  });

  it("name credentials in the words the gateway looks for", () => {
    expect(credentialWords).toMatchObject({
      rowLabel: PRIVACY_POLICY_CREDENTIAL_ROW_LABEL,
      heading: PRIVACY_POLICY_APPROVAL_SECTION_HEADING,
      clause: PRIVACY_POLICY_CREDENTIAL_APPROVAL_CLAUSE,
      denySentence: PRIVACY_POLICY_CREDENTIAL_DENY_SENTENCE,
      approvalSentence: PRIVACY_POLICY_CREDENTIAL_APPROVAL_SENTENCE,
    });
    expect(effectivePrivacyPolicy(credentialWords.legacyClause!)).toBe(
      PRIVACY_POLICY_CREDENTIAL_APPROVAL_CLAUSE,
    );
  });

  it("include every built-in policy, read as sections", () => {
    for (const { id, policy } of PRIVACY_POLICY_TEMPLATES) {
      const entry = policies.find(({ name }) => name === id)!;
      expect(entry.text).toBe(policy);
      expect(entry.sections.filter(({ kind }) => kind === "table")).toHaveLength(1);
      expect(entry.credentials).toEqual({ asks: true, agree: true });
    }
  });

  it.each(named)("%s: the sections are the whole text", (_name, entry) => {
    expect(entry.sections.map(({ start, end }) => entry.text.slice(start, end)).join("")).toBe(
      entry.text,
    );
  });

  it.each(named)("%s: the table is the one the gateway reads", (_name, entry) => {
    const schema = parsePrivacyPolicySchema(entry.text);
    expect(entry.rows).toEqual(schema?.rows ?? null);
    // A policy is saved in its current wording, so that is the one the gateway will follow.
    const saved = parsePrivacyPolicySchema(effectivePrivacyPolicy(entry.text));
    if (saved) expect(entry.credentials.asks).toBe(saved.credentialApprovalEnabled);
  });

  it.each(named)("%s: a decision gives the policy the gateway would write", (_name, entry) => {
    for (const { label, column, decision, result } of entry.decisions) {
      const edit: PrivacyPolicySchemaEdit = {
        row: label,
        [column]: decision as PrivacyPolicyDecision & PrivacyExistenceDecision,
      };
      const next = resultOf(entry, result);
      if (next === null) {
        // Refused only where the column has no such answer, or the clause would say otherwise.
        const refusable =
          (column === "existence" && decision === "reduce") ||
          label === PRIVACY_POLICY_CREDENTIAL_ROW_LABEL;
        expect(refusable, `${label} ${column} ${decision}`).toBe(true);
        continue;
      }
      expect(inOneSpelling(next)).toBe(applyPrivacyPolicySchemaEdit(entry.text, edit));
    }
  });

  it.each(named.filter(([, { credentials }]) => credentials.agree))(
    "%s: credentials are asked about or blocked as the gateway would write it",
    (_name, entry) => {
      const row = entry.rows?.find(({ label }) => label === PRIVACY_POLICY_CREDENTIAL_ROW_LABEL);
      const denied = row && [row.existence, row.summary, row.exact].every((it) => it === "deny");
      for (const { asks, result } of entry.credentialApproval) {
        const next = resultOf(entry, result);
        if (next === null) continue;
        const saved = effectivePrivacyPolicy(next);
        expect(parsePrivacyPolicySchema(saved)!.credentialApprovalEnabled).toBe(asks);
        // The gateway compares whole lines without their carriage return, so it leaves a clause
        // behind in a policy with Windows line endings. The clients take it out.
        if (entry.text.includes("\r\n")) continue;
        const written = applyPrivacyPolicySchemaEdit(effectivePrivacyPolicy(entry.text), {
          credentialApprovalEnabled: asks,
          ...(asks && row && !denied
            ? { row: row.label, exact: "approve" as PrivacyPolicyDecision }
            : {}),
        });
        expect(inOneSpelling(saved)).toBe(written);
      }
    },
  );

  it.each(named)("%s: a section handed back as it was shown changes nothing", (_name, entry) => {
    for (const [index, { typed, section, result }] of entry.typed.entries()) {
      if (index % 3 === 0) expect(result).toMatchObject({ remove: 0, insert: "" });
      const { start, bodyEnd } = entry.sections[section]!;
      const next = applySplice(entry.text, result);
      expect(next.startsWith(entry.text.slice(0, start))).toBe(true);
      expect(next.endsWith(entry.text.slice(bodyEnd))).toBe(true);
      expect(next.length).toBeGreaterThanOrEqual(
        entry.text.length - (bodyEnd - start) + typed.length,
      );
    }
  });
});
