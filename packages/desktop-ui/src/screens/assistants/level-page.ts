// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { sourceIdentity } from "../../library/catalog.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { agentIcon } from "./agents.js";
import { AccessMoved, createLevel, levelNameProblem, levelUsage, saveLevel } from "./levels.js";
import { LiveAccess } from "./live-access.js";
import { MAX_NAME } from "./name-dialog.js";
import {
  capabilities,
  capabilityName,
  changedDecisions,
  filterOf,
  isAllowed,
  newRule,
  readingPurpose,
  type Decision,
  type ReadingCapability,
  type Rules,
} from "./rules.js";
import { RulesForm } from "./rules-form.js";
import { OwnerMessage, sentence, Trouble } from "./shared.js";
import {
  accountOf,
  appApprovalsTerm,
  contentTerm,
  newSourcesTerm,
  policyName,
  watchTerm,
} from "./terms.js";
import type { App } from "../../app/app.js";
import type { Library } from "../../library/library.js";
import type { Access, Level } from "./access.js";

/** What the owner chose so far, and the level as it was when they began. */
interface Draft {
  readonly level: Level | undefined;
  readonly name: string;
  readonly rules: Rules;
}

const drafts = new WeakMap<Library, Map<string, Draft>>();
const NEW = "new";

function draftsOf(library: Library): Map<string, Draft> {
  const kept = drafts.get(library) ?? new Map<string, Draft>();
  drafts.set(library, kept);
  return kept;
}

/** Changes what everything on one access level may do, or makes a new one. */
export class LevelEditorScreen extends Screen {
  readonly #access: LiveAccess;
  readonly #trouble = this.adopt(new Trouble("access-level-failure"));
  readonly #key: string;
  #level: Level | undefined;
  #form: RulesForm | undefined;
  #name = "";
  #saving = false;
  /** The level was changed or deleted elsewhere since the owner began. */
  #moved = false;

  constructor(
    private readonly app: App,
    /** Undefined for a new level. */
    levelId?: string,
  ) {
    super();
    this.#key = levelId ?? NEW;
    this.#access = this.adopt(new LiveAccess(app, "This access level could not be opened."));
    this.own(this.#access.subscribe(() => this.#follow()));
  }

  #follow(): void {
    const access = this.#access.value;
    if (!access) return;
    const now = access.levels.find(({ id }) => id === this.#key);
    if (!this.#form) {
      const draft = draftsOf(this.app.library).get(this.#key);
      if (this.#key === NEW || draft || now) this.#begin(access, draft ?? this.#fresh(access, now));
    }
    this.#moved = this.#level !== undefined && now?.revision !== this.#level.revision;
    // What was only looked at follows the level; what was changed is never replaced by itself.
    if (this.#moved && !this.#dirty && now && !this.#saving && this.app.nav.top === this) {
      this.#begin(access, this.#fresh(access, now));
      this.#moved = false;
    }
  }

  #fresh(access: Access, level: Level | undefined): Draft {
    const rules = level?.rules ?? { answer: newRule("answer", access.defaultPolicy) };
    return { level, name: level?.name ?? "", rules };
  }

  #begin(access: Access, { level, name, rules }: Draft): void {
    this.#level = level;
    this.#name = name;
    this.#form?.dispose();
    this.#form = this.adopt(
      new RulesForm(this.app, access, level?.rules ?? rules, { levelId: this.#key }, rules),
    );
    this.own(this.#form.subscribe(() => this.#keep()));
  }

  #keep(): void {
    const kept = draftsOf(this.app.library);
    if (this.#dirty) {
      kept.set(this.#key, { level: this.#level, name: this.#name, rules: this.#form!.rules });
    } else kept.delete(this.#key);
  }

  get #decisions(): Decision[] {
    const form = this.#form;
    return form ? changedDecisions(form.original, form.rules, form.sourceIds) : [];
  }

  get #dirty(): boolean {
    return this.#decisions.length > 0 || this.#name.trim() !== (this.#level?.name ?? "");
  }

  get #nameProblem(): string | undefined {
    const levels = this.#access.value?.levels ?? [];
    if (this.#name.trim().length > MAX_NAME) return "This name is too long.";
    return levelNameProblem(this.#name, levels, this.#level?.id);
  }

  #forget(): void {
    draftsOf(this.app.library).delete(this.#key);
  }

  #cancel(): void {
    this.#forget();
    this.app.nav.leave(this);
  }

  #loadLatest(): void {
    this.#forget();
    const access = this.#access.value!;
    const now = access.levels.find(({ id }) => id === this.#key);
    if (!now) return this.app.nav.leave(this);
    this.#begin(access, this.#fresh(access, now));
    this.#moved = false;
    this.#trouble.clear();
    this.changed();
  }

  async #create(): Promise<void> {
    if (this.#saving) return;
    this.#saving = true;
    this.#trouble.clear();
    this.changed();
    try {
      await createLevel(this.app.library, this.#name.trim(), this.#form!.rules);
      this.#cancel();
    } catch (error) {
      this.#saving = false;
      if (!this.disposed) {
        this.#trouble.show(error, "This access level could not be created. Try again.");
      }
    }
  }

  #review(): void {
    const form = this.#form!;
    const level = this.#level!;
    this.app.nav.push(
      new LevelReviewScreen(
        this.app,
        this.#access,
        { level, name: this.#name.trim(), form, rules: form.rules },
        async () => {
          this.#saving = true;
          try {
            await saveLevel(this.app.library, level, {
              ...(this.#name.trim() === level.name ? {} : { name: this.#name.trim() }),
              ...(this.#decisions.length > 0 ? { rules: form.rules } : {}),
            });
            this.#cancel();
          } catch (error) {
            this.#saving = false;
            if (!(error instanceof AccessMoved)) throw error;
            await this.#access.load();
            this.#moved = true;
            throw new OwnerMessage(
              "This access level changed elsewhere, so nothing was saved. Your changes are kept.",
            );
          }
        },
      ),
    );
  }

  render(): UiNode {
    const form = this.#form;
    const level = this.#level;
    const nameProblem = this.#nameProblem;
    const isNew = this.#key === NEW;
    const missing = !form && this.#access.value !== undefined;
    return ui.page(
      {
        name: "access-level",
        title: isNew ? "New access level" : (level?.name ?? "Access level"),
        subtitle: "Choose what assistants and integrations can use.",
        width: "reading",
        footer: form && this.#actions(isNew, nameProblem),
      },
      this.#trouble.render(),
      this.#moved && this.#movedCard(),
      missing
        ? ui.empty({ title: "This access level was deleted." })
        : !form
          ? (this.#access.problem() ?? ui.skeleton({ shape: "rows", count: 5 }))
          : [
              ui.textRow({
                name: "access-level-name",
                label: "Access level name",
                value: this.#name,
                error: this.#dirty ? nameProblem : undefined,
                focus: isNew,
                disabled: this.#saving,
                onChange: (name) => {
                  this.#name = name;
                  this.#keep();
                  this.changed();
                },
              }),
              form.render(this.#saving),
            ],
    );
  }

  #movedCard(): UiNode {
    const gone = !this.#access.value?.levels.some(({ id }) => id === this.#key);
    return ui.statusCard({
      name: "access-level-moved",
      kind: "attention",
      title: gone
        ? "This access level was deleted on another device."
        : "This access level changed elsewhere",
      message: gone
        ? undefined
        : "Your changes are kept here, but can’t be saved over it. Loading the latest version discards them.",
      actions: ui.button({
        name: "access-level-latest",
        title: gone ? "Close" : "Load the Latest Version",
        onActivate: () => this.#loadLatest(),
      }),
    });
  }

  #actions(isNew: boolean, nameProblem: string | undefined): UiNode {
    const dirty = this.#dirty;
    const rulesProblem = this.#form?.problem;
    const problem = nameProblem ?? rulesProblem;
    return ui.stack(
      { gap: "tight" },
      dirty &&
        rulesProblem &&
        ui.text({ name: "access-level-problem", text: rulesProblem, tone: "danger", align: "end" }),
      this.#level &&
        ui.text({
          name: "access-level-usage",
          text: `${levelUsage(this.app, this.#level)}. Changes apply to everything on this level.`,
          style: "caption",
          tone: "secondary",
          align: "end",
        }),
      ui.stack(
        { direction: "horizontal", justify: "end", gap: "normal" },
        ui.button({
          name: "access-level-cancel",
          title: "Cancel",
          disabled: this.#saving,
          onActivate: () => this.#cancel(),
        }),
        isNew
          ? ui.button({
              name: "access-level-save",
              title: "Create Access Level",
              style: "suggested",
              busy: this.#saving,
              disabled: problem !== undefined,
              onActivate: () => void this.#create(),
            })
          : ui.button({
              name: "access-level-review",
              title: "Review Changes…",
              style: "suggested",
              disabled: !dirty || problem !== undefined || this.#moved,
              onActivate: () => this.#review(),
            }),
      ),
    );
  }
}

interface Change {
  readonly level: Level;
  readonly name: string;
  readonly form: RulesForm;
  readonly rules: Rules;
}

const decisionTitle: { readonly [K in Decision]: string } = {
  permissions: "Permissions",
  "answer-data": "Sources for asking questions",
  "direct-data": "Sources for reading documents",
  future: "New sources",
  release: "Privacy review",
  watches: "Watches",
  approvals: "Approving from the assistant’s own app",
};

/** Each change before and after, and everyone it reaches, before a level is saved. */
class LevelReviewScreen extends Screen {
  readonly #trouble = this.adopt(new Trouble("access-level-save-failure"));
  #saving = false;

  constructor(
    private readonly app: App,
    private readonly access: LiveAccess,
    private readonly change: Change,
    private readonly save: () => Promise<void>,
  ) {
    super();
    this.own(access.subscribe(() => this.changed()));
  }

  async #save(): Promise<void> {
    if (this.#saving) return;
    this.#saving = true;
    this.#trouble.clear();
    this.changed();
    try {
      // Leaves the editor, and this page with it.
      await this.save();
    } catch (error) {
      this.#saving = false;
      if (!this.disposed) {
        this.#trouble.show(error, "This access level could not be saved. Try again.");
      }
    }
  }

  /** Someone saved the level while this page was open: what it compares with is no longer true. */
  get #moved(): boolean {
    const { level } = this.change;
    const now = this.access.value?.levels.find(({ id }) => id === level.id);
    return !this.#saving && now?.revision !== level.revision;
  }

  render(): UiNode {
    const { level, name, form, rules } = this.change;
    const decisions = changedDecisions(form.original, rules, form.sourceIds);
    return ui.page(
      {
        name: "access-level-review-page",
        title: "Review changes",
        subtitle: level.name,
        width: "reading",
        footer: ui.stack(
          { direction: "horizontal", justify: "end" },
          ui.button({
            name: "access-level-save",
            title: "Save Access Level",
            style: "suggested",
            busy: this.#saving,
            disabled: this.#moved,
            onActivate: () => void this.#save(),
          }),
        ),
      },
      this.#trouble.render() ??
        (this.#moved &&
          ui.statusCard({
            name: "access-level-review-moved",
            kind: "attention",
            title: "This access level changed elsewhere. Go back to see the latest version.",
          })),
      name !== level.name && this.#pair("name", "Name", level.name, name),
      decisions.map((decision) => this.#decision(decision, form.original, rules)),
      this.#affected(level),
    );
  }

  #pair(key: string, title: string, before: string, after: string): UiNode {
    return ui.group(
      { key, name: `access-level-change-${key}`, title },
      ui.row({ key: "before", title: "Before", value: before }),
      ui.row({ key: "after", title: "After", value: after }),
    );
  }

  #decision(decision: Decision, before: Rules, after: Rules): Children {
    if (decision === "answer-data" || decision === "direct-data") {
      return this.#data(decision, decision === "answer-data" ? "answer" : "direct", before, after);
    }
    const { access } = this.change.form;
    const describe = (rules: Rules): string => {
      switch (decision) {
        case "permissions":
          return (
            capabilities
              .filter((capability) => rules[capability])
              .map((capability) => capabilityName[capability])
              .join(", ") || "None"
          );
        case "future":
          return (
            (["answer", "direct"] as const)
              .flatMap((capability) => {
                const rule = rules[capability];
                return rule
                  ? `${sentence(readingPurpose[capability])}: ${newSourcesTerm(rule).toLowerCase()}`
                  : [];
              })
              .join(" · ") || "Blocked"
          );
        case "release": {
          const release = rules.answer?.release;
          if (!release) return "Blocked";
          return release.mode === "reviewed"
            ? `Reviewed under ${policyName(access, release.policyFamilyId)}`
            : "No privacy review";
        }
        case "watches":
          return watchTerm(rules) ?? "No watches";
        case "approvals":
          return appApprovalsTerm(rules);
      }
    };
    return this.#pair(decision, decisionTitle[decision], describe(before), describe(after));
  }

  /** Only the accounts whose content changes, each before and after. */
  #data(decision: Decision, capability: ReadingCapability, before: Rules, after: Rules): Children {
    const { app } = this;
    const term = (rules: Rules, id: string): string => {
      const rule = rules[capability];
      if (!rule) return "Blocked";
      return isAllowed(rule, id) ? contentTerm(app, filterOf(rule, id)) : "Not shared";
    };
    return ui.group(
      { key: decision, name: `access-level-change-${decision}`, title: decisionTitle[decision] },
      this.change.form.sources.flatMap((source) => {
        const [was, will] = [term(before, source.id), term(after, source.id)];
        const rule = after[capability];
        const edited =
          rule !== undefined &&
          filterOf(rule, source.id) !==
            (before[capability] && filterOf(before[capability], source.id));
        if (was === will && !edited) return [];
        const identity = sourceIdentity(app, source.id);
        return ui.row({
          key: source.id,
          title: identity.name,
          icon: identity.icon,
          subtitle: accountOf(app, source),
          value: was === will ? `${will} · different items` : `${was} → ${will}`,
        });
      }),
    );
  }

  #affected(level: Level): UiNode {
    const connections = this.access.value?.connections.filter(
      ({ levelId }) => levelId === level.id,
    );
    const nobody = connections?.length === 0 && level.devices.length === 0;
    return ui.group(
      {
        name: "access-level-affected",
        title: "Who this changes",
        ...(nobody
          ? {}
          : {
              description:
                "They receive the new permissions by themselves. Nobody has to connect again.",
            }),
      },
      nobody && ui.text({ text: "Nothing uses this access level yet.", tone: "secondary" }),
      connections?.map((item) =>
        ui.row({
          key: item.id,
          title: item.name,
          subtitle: "Assistant",
          icon: agentIcon(this.app, item.app),
        }),
      ),
      level.devices.map((item) =>
        ui.row({
          key: item.id,
          title: item.name,
          subtitle: "Integration",
          icon: agentIcon(this.app, item.name),
        }),
      ),
    );
  }
}

export const editLevel = (app: App, levelId?: string): void =>
  app.nav.push(new LevelEditorScreen(app, levelId));
