// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The policies every client's section editor is tested against, with what each
 * must read from them and what each edit must leave behind.
 *
 * Every client carries its own reader, because none of them can share code with
 * the others, and what they edit decides what may leave the gateway. The
 * expected values are written by the portal's reader and checked against the
 * gateway's own grammar in `policy-sections-fixture.test.ts`;
 * `npm run wire-fixtures` writes them to `wire-fixtures/` for Swift and Kotlin.
 *
 * Offsets count UTF-16 units, as the gateway counts a policy's length.
 */

import {
  CREDENTIAL_WORDS,
  POLICY_COLUMNS,
  readPolicy,
  replaceSection,
  setCredentialApproval,
  setDecision,
  // @ts-expect-error — portal modules are intentionally plain JavaScript.
} from "../../portal/js/lib/policy-sections.js";
import { applyPrivacyPolicySchemaEdit } from "../privacy/policy-schema.js";
import { PRIVACY_POLICY_TEMPLATES } from "../privacy/policy-store.js";

/** What an edit replaces: `remove` units at `at` become `insert`. */
export interface PolicySplice {
  at: number;
  remove: number;
  insert: string;
}

export interface PolicySectionsCase {
  name: string;
  text: string;
  sections: {
    kind: "text" | "table";
    title: string | null;
    preview: string;
    start: number;
    bodyEnd: number;
    end: number;
  }[];
  rows: { label: string; existence: string; summary: string; exact: string }[] | null;
  credentials: { asks: boolean; agree: boolean };
  decisions: {
    label: string;
    column: string;
    decision: string;
    result: PolicySplice | null;
  }[];
  credentialApproval: { asks: boolean; result: PolicySplice | null }[];
  typed: { section: number; typed: string; result: PolicySplice }[];
}

const template = (id: string): string =>
  PRIVACY_POLICY_TEMPLATES.find((candidate) => candidate.id === id)!.policy;

const GUARDED = template("guarded");
const TABLE = `| Information | Existence | Summary | Exact or original |
| --- | --- | --- | --- |
| Recipes | Allow | Release with reductions | Deny |
| Travel plans | Approval required | Allow | Allow |`;
const CREDENTIAL_ROW = `| ${CREDENTIAL_WORDS.rowLabel} | Approval required | Approval required | Approval required |`;

/** Policies nobody would write on purpose, and that an owner's text can become. */
const POLICIES: readonly (readonly [name: string, text: string])[] = [
  ...PRIVACY_POLICY_TEMPLATES.map(({ id, policy }) => [id, policy] as const),
  [
    "credentials-blocked",
    applyPrivacyPolicySchemaEdit(GUARDED, { credentialApprovalEnabled: false })!,
  ],
  ["windows-line-endings", GUARDED.replaceAll("\n", "\r\n")],
  [
    "mixed-line-endings",
    `# Mine\r\n\r\nOne line.\nAnother line.\rA third.\r\n\r\n${TABLE}\n\r\n## Notes\n\nEnd.`,
  ],
  [
    "code-fences",
    `# Mine\n\n${TABLE}\n\n## Examples\n\n\`\`\`sh\n# not a heading\n~~~\n## nor this\n\`\`\`\n\n~~~~\n~~~\n# still inside\n~~~~~\n\n\`\`\` a \`b\`\n# A heading after all\n\nText.\n`,
  ],
  [
    "fence-never-closed",
    `Start.\n\n${TABLE}\n\n## Examples\n\n\`\`\`\n# inside\n\n## Also inside\n`,
  ],
  ["table-inside-a-fence", `# Mine\n\n\`\`\`\n${TABLE}\n\`\`\`\n\n## After\n\nText.\n`],
  [
    "duplicate-headings",
    `# Mine\n\n${TABLE}\n\n## Notes\n\nFirst.\n\n## Notes\n\nSecond.\n\n# Mine\n\n## Notes ##\n`,
  ],
  ["no-headings", `Only words before.\n\n${TABLE}\n\nOnly words after.\n`],
  ["only-a-table", TABLE],
  [
    "heading-over-the-table",
    `\n\n# Mine\n\n## The rules\n\n${TABLE}\n## Close by\nText.   \n\n   \n`,
  ],
  ["table-in-mid-line", `Rules: ${TABLE}\nand more on the next line.\n`],
  ["no-table", "# Mine\n\nKeep everything private.\n\n## Health\n\nNever.\n"],
  ["two-tables", `# Mine\n\n${TABLE}\n\n## Again\n\n${TABLE}\n`],
  ["duplicate-labels", `${TABLE}\n| Recipes | Deny | Deny | Deny |\n`],
  ["unknown-decision", `${TABLE}\n| Music | Allow | Maybe | Deny |\n`],
  ["existence-with-reductions", `${TABLE}\n| Music | Release with reductions | Allow | Deny |\n`],
  [
    "unreadable-row",
    `Avant.\n\n| Information | Existence | Summary | Exact or original | \n|:---|:---:|---:|-----|\n|Sante\u0301 et bien-e\u0302tre|allow|  RELEASE with reductions\t|\u00a0Deny\u00a0|  \n|🎧 Music | Allow | Deny | approval required |\n| not a row\n`,
  ],
  [
    "loosely-written-table",
    `Avant 🎧.\n\n| Information | Existence | Summary | Exact or original | \n|:---|:---:|---:|-----|\n|Sante\u0301 et bien-e\u0302tre|allow|  RELEASE with reductions\t|\u00a0Deny\u00a0|  \n|🎧 Music | Allow | Deny | approval required |\n not a row\n`,
  ],
  ["row-promises-what-is-blocked", `# Mine\n\n${TABLE}\n${CREDENTIAL_ROW}\n\n## Notes\n\nText.\n`],
  [
    "row-denies-what-is-asked",
    `# Mine\n\n${TABLE}\n${CREDENTIAL_ROW.replaceAll("Approval required", "Deny")}\n\n${CREDENTIAL_WORDS.heading}\n\n${CREDENTIAL_WORDS.clause}\n`,
  ],
  [
    "credentials-row-of-its-own",
    `# Mine\n\n${TABLE}\n| ${CREDENTIAL_WORDS.rowLabel} | Allow | Release with reductions | Deny |\n\n${CREDENTIAL_WORDS.heading}\n\nAsk about birthdays.\n\n## Notes\n\nText.\n`,
  ],
  ["clause-in-mid-line", `${TABLE}\n\nRemember: ${CREDENTIAL_WORDS.clause} Always.\n`],
  [
    "clause-in-an-earlier-wording",
    `${TABLE}\n${CREDENTIAL_ROW}\n\n${CREDENTIAL_WORDS.heading}\n\n${CREDENTIAL_WORDS.legacyClause}\n`,
  ],
  ["blank", " \n\n"],
  ["empty", ""],
];

/** The one run of text that differs between two texts. */
function splice(before: string, after: string): PolicySplice {
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < shorter - head && before.at(-1 - tail) === after.at(-1 - tail)) tail += 1;
  return {
    at: head,
    remove: before.length - head - tail,
    insert: after.slice(head, after.length - tail),
  };
}

export const applySplice = (text: string, { at, remove, insert }: PolicySplice): string =>
  text.slice(0, at) + insert + text.slice(at + remove);

/** Policies whose every cell is tried; the others would only repeat the same answers. */
const EVERY_CELL = new Set([
  "guarded",
  "credentials-blocked",
  "windows-line-endings",
  "table-in-mid-line",
  "loosely-written-table",
  "row-promises-what-is-blocked",
  "row-denies-what-is-asked",
  "credentials-row-of-its-own",
]);

function policyCase(name: string, text: string): PolicySectionsCase {
  const policy = readPolicy(text);
  const changed = (next: string | null): PolicySplice | null =>
    next === null ? null : splice(text, next);
  return {
    name,
    text,
    sections: policy.sections.map(
      ({ kind, title, preview, start, bodyEnd, end }: PolicySectionsCase["sections"][number]) => ({
        kind,
        title,
        preview,
        start,
        bodyEnd,
        end,
      }),
    ),
    rows:
      policy.table?.rows.map(({ label, existence, summary, exact }: Record<string, string>) => ({
        label,
        existence,
        summary,
        exact,
      })) ?? null,
    credentials: { asks: policy.credentials.asks, agree: policy.credentials.agree },
    decisions: (EVERY_CELL.has(name) ? policy.table.rows : []).flatMap(
      ({ label }: { label: string }) =>
        POLICY_COLUMNS.flatMap((column: string) =>
          ["allow", "reduce", "approve", "deny"].map((decision) => ({
            label,
            column,
            decision,
            result: changed(setDecision(text, label, column, decision)),
          })),
        ),
    ),
    credentialApproval: [true, false].map((asks) => ({
      asks,
      result: changed(setCredentialApproval(text, asks)),
    })),
    typed: policy.sections.flatMap(
      (section: PolicySectionsCase["sections"][number], index: number) => {
        if (section.kind === "table") return [];
        // What a text field hands back: the same words with one kind of line ending.
        const shown = text.slice(section.start, section.bodyEnd).replace(/\r\n?/g, "\n");
        const lines = shown.split("\n");
        const middle = Math.floor(lines.length / 2);
        return [
          shown,
          [...lines.slice(0, middle), "A new line.", ...lines.slice(middle)].join("\n"),
          "",
        ].map((typed) => ({
          section: index,
          typed,
          result: splice(text, replaceSection(text, section, typed)),
        }));
      },
    ),
  };
}

export const POLICY_SECTIONS_FIXTURE = {
  credentialWords: CREDENTIAL_WORDS as Record<string, string>,
  policies: POLICIES.map(([name, text]) => policyCase(name, text)),
};

/** One policy to a line, so a change to one shows as one. */
export const renderPolicySectionsFixture = (): string =>
  [
    "{",
    `"credentialWords": ${JSON.stringify(POLICY_SECTIONS_FIXTURE.credentialWords)},`,
    `"policies": [`,
    POLICY_SECTIONS_FIXTURE.policies.map((entry) => JSON.stringify(entry)).join(",\n"),
    "]",
    "}",
    "",
  ].join("\n");
