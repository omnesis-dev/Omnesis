// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../../runtime/element.js";
import { accountLabel } from "../sources/identity.js";
import { entriesOf, isEditable, modeOf, type ScopePolicy } from "./filter-policy.js";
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
import { plural } from "./shared.js";
import type { Fact } from "../../protocol/shapes.js";
import type { App } from "../../app/app.js";
import type { Access, LevelSource } from "./access.js";
import type { FilterPreview } from "./filters.js";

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

/** What one account shares, in a few words. */
export function contentTerm(app: App, policy: ScopePolicy | undefined): string {
  if (!policy) return "All content";
  if (!isEditable(policy)) return "Saved filter";
  const count = plural(app, entriesOf(policy).length, "item");
  return modeOf(policy) === "only" ? `Only ${count}` : `All except ${count}`;
}

/** What a filter does to the account it is on. */
export const sharedTerm = ({ formats }: App, { visible, hidden }: FilterPreview): string =>
  `${formats.number(visible ?? 0)} shared · ${formats.number(hidden ?? 0)} hidden`;

/** The account behind a source, unless its name already says it all. */
export function accountOf(app: App, source: LevelSource): string | undefined {
  const row = app.library.sources?.find(({ id }) => id === source.id);
  const label = row && accountLabel(app, row);
  if (source.available) return label;
  return label ? `${label} · no longer connected` : "No longer connected";
}

/** What each capability lets out, in the fewest words. */
const allowedTitle: { readonly [K in Capability]: string } = {
  answer: "Answers",
  direct: "Originals",
  notes: "Add notes",
};

/** What a set of permissions allows: always the three capabilities, one line each, in one order. */
export function termFacts(access: Access, rules: Rules, name: string): UiNode {
  return ui.facts({
    name,
    items: capabilities.map((capability): Fact => {
      const label = allowedTitle[capability];
      const rule = rules[capability];
      if (!rule) return { label, value: "Blocked", status: "off" };
      if (capability === "notes") return { label, value: "Allowed", status: "ready" };
      const { release } = rule;
      const reached = reach(access, rule);
      const value = [
        release?.mode === "reviewed" && `Reviewed by ${policyName(access, release.policyFamilyId)}`,
        release?.mode === "unreviewed" && "No privacy review",
        reached,
        // "All sources" already holds for the ones to come.
        reached !== "All sources" && newSourcesTerm(rule),
        capability === "answer" && watchTerm(rules),
      ]
        .filter(Boolean)
        .join(" · ");
      return { label, value, status: release?.mode === "unreviewed" ? "attention" : "ready" };
    }),
  });
}

/** The policy that answers are checked against, if they are. */
export const reviewingPolicy = ({ answer }: Rules): string | undefined =>
  answer?.release?.mode === "reviewed" ? answer.release.policyFamilyId : undefined;
