// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../../runtime/element.js";
import {
  allowsNewSources,
  appApprovalsOf,
  capabilities,
  isAllowed,
  sharedFilters,
  watchMode,
  type Capability,
  type Rule,
  type Rules,
} from "./rules.js";
import type { SymbolName } from "../../protocol/shapes.js";
import type { Access } from "./access.js";

export const capabilitySymbol: { readonly [K in Capability]: SymbolName } = {
  answer: "answer",
  direct: "search",
  notes: "note",
};

/** How much of the library one capability reaches. */
export function reach(access: Access, rule: Rule): string {
  const connected = access.sources.filter(({ available }) => available);
  if (connected.length === 0) return "No connected sources";
  const allowed = connected.filter(({ id }) => isAllowed(rule, id)).length;
  if (allowed === 0) return "No sources";
  // A count says something about today that the next source would make untrue.
  const counted =
    allowed < connected.length
      ? `${allowed} of ${connected.length} sources`
      : allowsNewSources(rule)
        ? "All sources"
        : connected.length === 1
          ? "1 source"
          : `All ${connected.length} sources`;
  return sharedFilters(rule).length > 0 ? `${counted} · filtered content` : counted;
}

export const policyName = (access: Access, id: string | undefined): string =>
  access.policies.find((policy) => policy.id === id)?.name ?? "Unnamed policy";

export const newSourcesTerm = (rule: Rule): string =>
  allowsNewSources(rule) ? "New sources: Automatic" : "New sources: Blocked";

export function watchTerm(rules: Rules): string | undefined {
  const mode = watchMode(rules);
  if (mode === "off") return undefined;
  return mode === "policy"
    ? "Keeps watches your privacy policy allows"
    : "Keeps watches you approve";
}

export function appApprovalsTerm(rules: Rules): string {
  const { cards, terminal, show } = appApprovalsOf(rules);
  if (!cards && !terminal) return "Only in Omnesis";
  const where = !terminal
    ? "Cards in chat apps"
    : cards
      ? "Cards in chat apps and questions in the terminal"
      : "Questions in the terminal";
  return show === "link" ? `${where}, with a link` : where;
}

/** What each capability lets out, in the fewest words. */
const allowedTitle: { readonly [K in Capability]: string } = {
  answer: "Answers",
  direct: "Originals",
  notes: "Add notes",
};

/** What a set of permissions allows: always the three capabilities, one line each, in one order. */
export function termRows(
  access: Access,
  rules: Rules,
  name: string,
  onPolicy?: (id: string) => void,
): UiNode[] {
  return capabilities.map((capability) => {
    const rule = rules[capability];
    const row = {
      name: `${name}-${capability}`,
      title: allowedTitle[capability],
      icon: { symbol: capabilitySymbol[capability] },
    };
    if (!rule) return ui.row({ ...row, value: "Blocked" });
    if (capability === "notes") return ui.row({ ...row, value: "Allowed" });
    const { release } = rule;
    const policy = release?.mode === "reviewed" ? release.policyFamilyId : undefined;
    const reached = reach(access, rule);
    const after = [
      reached,
      // "All sources" already holds for the ones to come.
      reached === "All sources" ? undefined : newSourcesTerm(rule),
      capability === "answer" ? watchTerm(rules) : undefined,
    ].filter(Boolean);
    return ui.row({
      ...row,
      ...(release?.mode === "unreviewed"
        ? { status: { kind: "attention", label: "No privacy review" } }
        : {}),
      ...(policy === undefined
        ? { subtitle: after.join(" · ") }
        : {
            subtitleSpans: [
              { text: "Reviewed by " },
              { text: policyName(access, policy), ...(onPolicy ? { link: policy } : {}) },
              { text: ` · ${after.join(" · ")}` },
            ],
          }),
      ...(onPolicy ? { onLink: onPolicy } : {}),
    });
  });
}
