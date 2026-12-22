// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { Model } from "../../runtime/model.js";
import { showSettings } from "../links.js";
import { sourcesFor, type Access, type LevelSource } from "./access.js";
import { openPolicy } from "./policy-page.js";
import {
  allowNewSources,
  allowsNewSources,
  appApprovalsOf,
  capabilities,
  capabilityName,
  mirror,
  mirrorsAnswer,
  newRule,
  readsEverything,
  rulesProblem,
  watchMode,
  type AppApprovals,
  type Capability,
  type ReadingCapability,
  type Rule,
  type Rules,
  type WatchMode,
} from "./rules.js";
import { SourcesScreen } from "./sources-page.js";
import { appApprovalsTerm, capabilitySymbol, reach } from "./terms.js";
import type { App } from "../../app/app.js";

const explained: { readonly [K in Capability]: string } = {
  answer:
    "Ask questions that Omnesis answers from the allowed sources. A privacy policy can review every answer before it is released.",
  direct:
    "Search and read original items from the allowed sources. Direct is not protected by a privacy policy.",
  notes:
    "Save notes under the assistant’s name. This does not let it read the notes you already have.",
};
const capabilityControl: { readonly [K in Capability]: string } = {
  answer: "assistant-access-answer",
  direct: "assistant-access-direct",
  notes: "assistant-access-notes",
};
const models = z.looseObject({
  inference: z.looseObject({
    assignments: z.looseObject({ agent: z.unknown() }).nullish(),
  }),
});

export interface RulesFormOptions {
  /** The level these permissions belong to, or "new". */
  readonly levelId: string;
  readonly requiresAnswer?: boolean;
}

/** Everything a level lets an assistant do, changed in one place. */
export class RulesForm extends Model {
  readonly levelId: string;
  readonly #requiresAnswer: boolean;
  #rules: Rules;
  /** Direct follows every change to what Answer reads. */
  #linked: boolean;
  /** A capability that was switched off, and Direct's own choice, come back as they were. */
  readonly #remembered: { [K in Capability]?: Rule } = {};
  #ownDirect: Rule | undefined;
  /** The policy to come back to when reviewing is switched on again. */
  #policy: string | undefined;
  #approvalsOpen = false;
  /** Known only once the library said so. */
  #answersWithoutModel = false;

  constructor(
    readonly app: App,
    readonly access: Access,
    readonly original: Rules,
    { levelId, requiresAnswer = false }: RulesFormOptions,
    draft: Rules = original,
  ) {
    super();
    this.levelId = levelId;
    this.#requiresAnswer = requiresAnswer;
    this.#rules = draft;
    this.#linked = mirrorsAnswer(draft);
    void this.#checkModel();
  }

  async #checkModel(): Promise<void> {
    try {
      const { inference } = await this.app.library.api.json("GET", "/admin/models", models);
      if (this.disposed || !inference.assignments || inference.assignments.agent) return;
      this.#answersWithoutModel = true;
      this.changed();
    } catch {
      // The permissions are the same with or without this advice.
    }
  }

  get rules(): Rules {
    return this.#rules;
  }

  /** The accounts there are to choose from, with any that has gone but is still named. */
  get sources(): LevelSource[] {
    return sourcesFor(this.access, this.original, this.#rules);
  }

  get sourceIds(): string[] {
    return this.sources.map(({ id }) => id);
  }

  get problem(): string | undefined {
    if (this.#requiresAnswer && !this.#rules.answer) return "This assistant needs Answer.";
    return rulesProblem(this.#rules, this.sourceIds);
  }

  /** Whether Direct reads what Answer does, so that both change together. */
  get linked(): boolean {
    return this.#linked && !!this.#rules.answer && !!this.#rules.direct;
  }

  setRule(capability: Capability, rule: Rule): void {
    const direct = this.#rules.direct;
    this.#set({
      ...this.#rules,
      [capability]: rule,
      ...(capability === "answer" && this.linked && direct
        ? { direct: mirror(direct, rule, this.levelId) }
        : {}),
    });
  }

  #set(rules: Rules): void {
    this.#rules = rules;
    this.changed();
  }

  #toggle(capability: Capability, on: boolean): void {
    const { [capability]: held, ...rest } = this.#rules;
    const others: Rules = rest;
    if (!on) {
      this.#remembered[capability] = held;
      this.#set(others);
      return;
    }
    const remembered = this.#remembered[capability];
    let rule = remembered ?? newRule(capability, this.access.defaultPolicy);
    if (capability === "direct" && !remembered && others.answer) {
      rule = mirror(rule, others.answer, this.levelId);
    }
    this.#set({ ...others, [capability]: rule });
    // Answer added beside Direct's own choice must not take that choice over.
    this.#linked = mirrorsAnswer(this.#rules);
  }

  #link(on: boolean): void {
    const { answer, direct } = this.#rules;
    if (!answer || !direct) return;
    this.#linked = on;
    if (on) {
      this.#ownDirect = direct;
      this.#set({ ...this.#rules, direct: mirror(direct, answer, this.levelId) });
    } else {
      this.#set({ ...this.#rules, direct: this.#ownDirect ?? direct });
      this.#ownDirect = undefined;
    }
  }

  render(disabled = false): Children {
    return [
      ui.group(
        {
          name: "assistant-access-permissions",
          title: "What should it be allowed to do?",
        },
        capabilities.map((capability) =>
          ui.switchRow({
            name: capabilityControl[capability],
            title: capabilityName[capability],
            subtitle: explained[capability],
            icon: { symbol: capabilitySymbol[capability] },
            value: !!this.#rules[capability],
            disabled:
              disabled || (capability === "answer" && this.#requiresAnswer && !!this.#rules.answer),
            onChange: (on) => this.#toggle(capability, on),
          }),
        ),
      ),
      this.#rules.answer &&
        this.#answersWithoutModel &&
        ui.statusCard({
          name: "assistant-no-model",
          kind: "attention",
          title: "Omnesis can’t answer questions until you choose an AI model",
          message: "Until then, allow Direct so the assistant can search your library directly.",
          actions: ui.button({
            name: "assistant-choose-model",
            title: "Choose a Model",
            onActivate: () => showSettings(this.app, "ai"),
          }),
        }),
      !this.access.filters &&
        this.#hasFilters() &&
        ui.text({
          name: "assistant-access-filters-note",
          text: "Filters are turned off in your library’s settings. The ones here stay in force as saved.",
          tone: "secondary",
        }),
      this.#rules.answer && this.#answer(this.#rules.answer, disabled),
      this.#rules.direct && this.#direct(this.#rules.direct, disabled),
    ];
  }

  #answer(rule: Rule, disabled: boolean): UiNode {
    const { release } = rule;
    const reviewed = release?.mode === "reviewed" ? release.policyFamilyId : undefined;
    const { policies } = this.access;
    const everything = readsEverything(this.#rules);
    const mode = watchMode(this.#rules);
    const offersWatches = this.app.library.approvals.features.watches || mode !== "off";
    return ui.group(
      { name: "assistant-access-answer-options", title: capabilityName.answer },
      this.#sourcesRow("answer", rule, disabled),
      this.#newSourcesRow("answer", rule, disabled),
      ui.switchRow({
        name: "assistant-access-reviewed",
        title: "Check answers first",
        subtitle:
          reviewed === undefined
            ? "Answers reach the assistant without a privacy check."
            : "Every answer is checked against your privacy policy. Omnesis asks you when the policy says so.",
        icon: { symbol: "privacy" },
        value: reviewed !== undefined,
        disabled,
        onChange: (on) => {
          this.#policy = reviewed ?? this.#policy;
          this.#release(rule, on ? (this.#policy ?? this.access.defaultPolicy) : undefined);
        },
      }),
      reviewed !== undefined && [
        ui.selectRow({
          name: "privacy-policy-picker",
          title: "Privacy policy",
          value: reviewed,
          placeholder: "Choose a policy",
          disabled,
          options: [
            ...policies.map((policy) => ({ value: policy.id, title: policy.name })),
            ...(policies.some(({ id }) => id === reviewed)
              ? []
              : [{ value: reviewed, title: "Unnamed policy", disabled: true }]),
          ],
          onChange: (policy) => this.#release(rule, policy),
        }),
        ui.button({
          name: "assistant-access-policy-open",
          title: "Read This Policy",
          style: "link",
          onActivate: () => openPolicy(this.app, reviewed),
        }),
      ],
      offersWatches &&
        ui.selectRow({
          name: "assistant-access-watches",
          title: "Watches",
          subtitle: everything
            ? "An assistant can ask Omnesis to tell it when something happens."
            : "Watches need Answer for all sources, new ones too, without filters.",
          icon: { symbol: "watch" },
          value: mode,
          disabled,
          options: [
            { value: "off", title: "No watches" },
            {
              value: "policy",
              title: "Follow the privacy policy",
              detail: "The policy allows each watch, refuses it, or asks you.",
              disabled: !everything,
            },
            {
              value: "ask",
              title: "Ask me for every watch",
              detail: "Nothing starts watching until you approve it.",
              disabled: !everything,
            },
          ],
          onChange: (value) => {
            const { watches: _before, ...rest } = rule;
            const next = value as WatchMode;
            this.setRule("answer", next === "off" ? (rest as Rule) : { ...rule, watches: next });
          },
        }),
      this.#approvals(rule, disabled),
    );
  }

  #release(rule: Rule, policy: string | undefined): void {
    const release =
      policy === undefined
        ? ({ mode: "unreviewed" } as const)
        : ({ mode: "reviewed", policyFamilyId: policy } as const);
    this.setRule("answer", { ...rule, release });
  }

  #approvals(rule: Rule, disabled: boolean): UiNode {
    const chosen = appApprovalsOf(this.#rules);
    const set = (change: Partial<AppApprovals>): void =>
      this.setRule("answer", { ...rule, agentAppApprovals: { ...chosen, ...change } });
    return ui.expander(
      {
        name: "assistant-access-approvals",
        title: "Approve from the assistant’s own app",
        subtitle: appApprovalsTerm(this.#rules),
        icon: { symbol: "check" },
        expanded: this.#approvalsOpen,
        onToggle: (open) => {
          this.#approvalsOpen = open;
          this.changed();
        },
      },
      ui.switchRow({
        name: "assistant-access-approval-cards",
        title: "Cards in chat apps",
        subtitle: "For apps that can show cards, such as ChatGPT and Claude.",
        value: chosen.cards,
        disabled,
        onChange: (cards) => set({ cards }),
      }),
      ui.switchRow({
        name: "assistant-access-approval-terminal",
        title: "Questions in the terminal",
        subtitle:
          "For terminal assistants that support it, such as Claude Code. It waits until you answer there.",
        value: chosen.terminal,
        disabled,
        onChange: (terminal) => set({ terminal }),
      }),
      (chosen.cards || chosen.terminal) &&
        ui.selectRow({
          name: "assistant-access-approval-show",
          title: "What to show",
          value: chosen.show,
          disabled,
          options: [
            { value: "answer", title: "The answer, with buttons to share it or not" },
            { value: "link", title: "A link to review and approve it in Omnesis" },
          ],
          onChange: (show) => set({ show: show as AppApprovals["show"] }),
        }),
    );
  }

  #direct(rule: Rule, disabled: boolean): UiNode {
    return ui.group(
      { name: "assistant-access-direct-options", title: capabilityName.direct },
      this.#rules.answer &&
        ui.switchRow({
          name: "assistant-access-separate-sources",
          title: "Choose different sources for Direct",
          subtitle: this.linked
            ? "Direct reads what Answer may use, with the same filters."
            : undefined,
          value: !this.linked,
          disabled: disabled || (!this.access.filters && !this.linked && this.#hasFilters()),
          onChange: (separate) => this.#link(!separate),
        }),
      !this.linked && [
        this.#sourcesRow("direct", rule, disabled),
        this.#newSourcesRow("direct", rule, disabled),
      ],
    );
  }

  #hasFilters(): boolean {
    const { answer, direct } = this.#rules;
    return [answer, direct].some((rule) => (rule?.scopePolicies?.length ?? 0) > 0);
  }

  /** One choice that both capabilities follow has one name, whichever of them it is drawn under. */
  sourcesName(capability: ReadingCapability): string {
    const { answer, direct } = this.#rules;
    if (!answer || !direct || this.linked) return "assistant-access-sources";
    return capability === "answer"
      ? "assistant-access-answer-sources"
      : "assistant-access-direct-sources";
  }

  #sourcesRow(capability: ReadingCapability, rule: Rule, disabled: boolean): UiNode {
    return ui.row({
      name: this.sourcesName(capability),
      title: "Sources",
      subtitle: reach(this.access, rule),
      icon: { symbol: "source" },
      disabled,
      onActivate: () => this.app.nav.push(new SourcesScreen(this.app, this, capability)),
    });
  }

  #newSourcesRow(capability: ReadingCapability, rule: Rule, disabled: boolean): UiNode {
    return ui.switchRow({
      name: `${this.sourcesName(capability)}-future`,
      title: "Allow new sources automatically",
      subtitle: allowsNewSources(rule)
        ? "Sources you connect later are included."
        : "Sources you connect later stay blocked until you allow them.",
      value: allowsNewSources(rule),
      disabled,
      onChange: (on) => this.setRule(capability, allowNewSources(rule, on, this.sourceIds)),
    });
  }
}
