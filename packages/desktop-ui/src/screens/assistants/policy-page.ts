// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { midSentence } from "../../app/friendly-date.js";
import { markdownBlocks } from "../../app/markdown.js";
import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { agentIcon } from "./agents.js";
import { askName } from "./name-dialog.js";
import { textChanges, type TextChanges } from "./policy-diff.js";
import { credentialReview, policyParts } from "./policy-section-pages.js";
import { keepLineEndings, readPolicy, shownInField } from "./policy-sections.js";
import { PolicyModel, shortDate, versionLine } from "./policy-model.js";
import {
  copyPolicy,
  deletePolicy,
  MAX_POLICY,
  reachesNobody,
  reachOf,
  readVersion,
  renamePolicy,
  type PolicyText,
  type PolicyVersion,
} from "./policies.js";
import { Loaded, plural, Trouble } from "./shared.js";
import type { App } from "../../app/app.js";

export const openPolicy = (app: App, id: string): void => app.nav.push(new PolicyScreen(app, id));

const COPY_NOTE = "Nothing uses the copy until you choose it for an access level.";

/** Asks for the name of a copy, then opens it. */
export const askCopy = (app: App, id: string, name: string, open = openPolicy): void =>
  askName(app, {
    name: "policy-copy",
    title: `Make a copy of “${name}”`,
    message: `The copy starts from the current version and changes on its own. ${COPY_NOTE}`,
    value: `${name} copy`,
    action: "Make a Copy",
    fallback: "This policy could not be copied. Try again.",
    save: async (chosen) => {
      const { familyId } = await copyPolicy(app.library, id, chosen);
      if (familyId) open(app, familyId);
    },
  });

export const askRename = (app: App, id: string, name: string, done: () => void): void =>
  askName(app, {
    name: "policy-rename",
    title: `Rename “${name}”`,
    message: "Its text, its history and every assistant that uses it stay as they are.",
    value: name,
    action: "Rename",
    fallback: "This policy could not be renamed. Try again.",
    save: async (chosen) => {
      await renamePolicy(app.library, id, chosen);
      done();
    },
  });

/** Resolves to whether the policy was deleted. */
export async function askDelete(app: App, id: string, name: string): Promise<boolean> {
  const agreed = await app.nav.confirm({
    name: "policy-delete-confirm",
    title: `Delete “${name}”?`,
    message: "Its version history and what Audit recorded about it are kept.",
    action: "Delete Policy",
    destructive: true,
  });
  if (agreed) await deletePolicy(app.library, id);
  return agreed;
}

/** Marks the policy that a new access level starts with. */
export const defaultBadge = (): UiNode => ui.badge({ text: "Default", tone: "accent" });

const formatted = (name: string, text: string): UiNode =>
  ui.card({ padded: true }, ui.richText({ name, blocks: markdownBlocks(text) }));

/** Who a policy reviews, with their logos. */
function reachRows(model: PolicyModel): Children {
  const { app } = model;
  const use = model.use.value;
  if (!use) return model.use.problem() ?? ui.skeleton({ shape: "rows", count: 1 });
  const reach = reachOf(use.access, model.id);
  if (reachesNobody(reach)) {
    return ui.text({
      name: "policy-unused",
      text: "No assistant or access level uses this policy.",
      tone: "secondary",
    });
  }
  const open = (): void => app.nav.show("assistants");
  return ui.group(
    { name: "policy-affected" },
    reach.levels.map(({ level, connections }) => {
      const users = [
        ...connections.map((item) => ({ ...item, logo: agentIcon(app, item.app) })),
        ...level.devices.map((item) => ({ ...item, logo: agentIcon(app, item.name) })),
      ];
      return ui.row({
        name: `policy-affected-${level.id}`,
        title: level.name,
        subtitle:
          users.length === 0
            ? "Access level · no assistant uses it yet"
            : `Access level · ${users.map(({ name }) => name).join(", ")}`,
        icon: users[0]?.logo ?? { symbol: "key" },
        onActivate: open,
        trailing: users
          .slice(1, 5)
          .map((user) =>
            ui.icon({ key: user.id, icon: user.logo, size: 20, description: user.name }),
          ),
      });
    }),
    reach.connections.map((item) =>
      ui.row({
        name: `policy-affected-${item.id}`,
        title: item.name,
        subtitle: "Assistant",
        icon: agentIcon(app, item.app),
        onActivate: open,
      }),
    ),
  );
}

/** One policy: whom it reviews, its text to edit, and every earlier version. */
export class PolicyScreen extends Screen {
  readonly #model: PolicyModel;
  readonly #trouble = this.adopt(new Trouble("policy-action-failure"));
  #busy = false;
  #older = false;
  /** Whether the owner chose to edit the whole text rather than a part at a time. */
  #asText = false;

  constructor(
    private readonly app: App,
    id: string,
  ) {
    super();
    this.#model = this.adopt(new PolicyModel(app, id));
  }

  async #delete(): Promise<void> {
    const { app } = this;
    this.#busy = true;
    this.#trouble.clear();
    this.changed();
    try {
      if (await askDelete(app, this.#model.id, this.#model.name)) {
        this.#model.discard();
        app.nav.leave(this);
      }
    } catch (error) {
      this.#trouble.show(error, "This policy could not be deleted. Try again.");
      void this.#model.use.load();
    } finally {
      this.#busy = false;
      if (!this.disposed) this.changed();
    }
  }

  async #loadOlder(): Promise<void> {
    this.#older = true;
    this.changed();
    await this.#model.loadOlder();
    this.#older = false;
    if (!this.disposed) this.changed();
  }

  #choose(choice: string): void {
    const { app } = this;
    const { id, name, use } = this.#model;
    if (choice === "rename") askRename(app, id, name, () => void use.load());
    if (choice === "delete") void this.#delete();
    if (choice === "copy") {
      askCopy(app, id, name, (_app, copy) => {
        // The copy takes this page's place: two open policies are easily mistaken for each other.
        app.nav.leave(this);
        openPolicy(app, copy);
      });
    }
  }

  render(): UiNode {
    const model = this.#model;
    const { document } = model;
    const { value } = document;
    const use = model.use.value;
    const used = use && !reachesNobody(reachOf(use.access, model.id));
    const blocked = use && model.deletionBlocked;
    return ui.page(
      {
        name: "policy",
        title: model.name,
        subtitle: [
          "Privacy policy",
          value?.version !== undefined && `Version ${value.version}`,
          value?.updatedAt && `saved ${midSentence(shortDate(this.app, value.updatedAt) ?? "")}`,
        ]
          .filter(Boolean)
          .join(" · "),
        width: "reading",
        actions: value && [
          model.isDefault && defaultBadge(),
          ui.menuButton({
            name: "policy-actions",
            title: "Policy Actions",
            symbol: "more",
            iconOnly: true,
            style: "flat",
            busy: this.#busy,
            items: [
              { id: "rename", title: "Rename…", symbol: "edit" },
              { id: "copy", title: "Make a Copy…", symbol: "copy" },
              ...(model.use.value && !model.deletionBlocked
                ? [
                    {
                      id: "delete",
                      title: "Delete…",
                      symbol: "delete" as const,
                      destructive: true,
                      sectionStart: true,
                    },
                  ]
                : []),
            ],
            onChoose: (choice) => this.#choose(choice),
          }),
        ],
      },
      this.#trouble.render(),
      model.moved &&
        ui.statusCard({
          name: "policy-notice",
          kind: "attention",
          title: "The policy changed elsewhere since you began",
          message: "Your changes are kept. Compare them with the latest version before you save.",
        }),
      value === undefined
        ? (document.problem() ?? ui.skeleton({ shape: "text", count: 8 }))
        : [
            ui.group(
              {
                title: "Used by",
                description:
                  [used && "Saving a change applies to all of them at once.", blocked]
                    .filter(Boolean)
                    .join(" ") || undefined,
              },
              reachRows(model),
            ),
            this.#editor(),
            this.#history(value),
          ],
    );
  }

  #editor(): Children {
    const model = this.#model;
    const { formats } = this.app;
    const policy = readPolicy(model.draft);
    const byPart = policy.table !== null && !this.#asText;
    return [
      byPart ? policyParts(this.app, model, policy) : this.#text(policy.table !== null),
      ui.stack(
        { direction: "horizontal", justify: "fill", align: "center" },
        ui.text({
          name: "policy-count",
          text: `${formats.number(model.draft.length)} of ${formats.number(MAX_POLICY)} characters`,
          style: "caption",
          tone: model.draft.length > MAX_POLICY ? "danger" : "secondary",
        }),
        ui.stack(
          { direction: "horizontal", justify: "end", wrap: true },
          policy.table !== null &&
            ui.button({
              name: "policy-editing",
              title: byPart ? "Edit as Text" : "Edit by Section",
              ...(byPart ? {} : { style: "flat" as const }),
              onActivate: () => {
                this.#asText = byPart;
                this.changed();
              },
            }),
          model.dirty && [
            ui.button({
              name: "policy-discard",
              title: "Discard Changes",
              onActivate: () => model.discard(),
            }),
            ui.button({
              name: "policy-review",
              title: "Review and Save…",
              style: "suggested",
              disabled: model.problem !== undefined,
              onActivate: () => this.app.nav.push(new PolicyReviewScreen(this.app, model)),
            }),
          ],
        ),
      ),
    ];
  }

  #text(readable: boolean): Children {
    const model = this.#model;
    return [
      ui.text({
        tone: "secondary",
        text: [
          "An answer is checked against this text before it leaves your library. You can use Markdown.",
          !readable &&
            "Omnesis can’t show this policy section by section, so it is edited as text.",
        ]
          .filter(Boolean)
          .join(" "),
      }),
      ui.card(
        { padded: true },
        ui.textRow({
          name: "policy-editor",
          label: "Privacy policy text",
          input: "multiline",
          bare: true,
          document: true,
          value: shownInField(model.draft),
          ...(model.dirty && model.problem ? { error: model.problem } : {}),
          onChange: (text) => {
            // Stays on the text being typed, even once it reads as sections.
            this.#asText = true;
            model.edit(keepLineEndings(model.draft, text));
          },
        }),
      ),
    ];
  }

  #history(current: PolicyText): UiNode {
    const { history } = this.#model;
    return ui.group(
      {
        title: "Version history",
        description: "Restoring a version adds it as a new one. Nothing is removed.",
      },
      history.value ? history.trouble.render() : history.problem(),
      history.value === undefined && history.waiting && ui.skeleton({ shape: "rows", count: 3 }),
      history.value?.versions.map((version) => {
        const isCurrent = version.number === current.version;
        return ui.row({
          name: `policy-version-${version.number}`,
          title: `Version ${version.number}`,
          subtitle: versionLine(this.app, version),
          icon: { symbol: isCurrent ? "check" : "history" },
          ...(isCurrent
            ? { trailing: ui.badge({ text: "Current", tone: "success" }) }
            : {
                onActivate: () =>
                  this.app.nav.push(new PolicyVersionScreen(this.app, this.#model, version)),
              }),
        });
      }),
      history.value?.next !== undefined &&
        ui.button({
          name: "policy-older-versions",
          title: "Load Older Versions",
          busy: this.#older,
          onActivate: () => void this.#loadOlder(),
        }),
    );
  }
}

/** "3 lines added, 1 removed" */
function changeSummary(app: App, { added, removed }: TextChanges): string {
  if (added === 0 && removed === 0) return "No changes.";
  if (removed === 0) return `${plural(app, added, "line")} added.`;
  if (added === 0) return `${plural(app, removed, "line")} removed.`;
  return `${plural(app, added, "line")} added, ${app.formats.number(removed)} removed.`;
}

/** Two texts compared, a part at a time when much changed. */
class Comparison {
  #before: string | undefined;
  #after: string | undefined;
  #changes: TextChanges = textChanges("", "");
  #page = 0;

  constructor(
    private readonly app: App,
    private readonly changed: () => void,
  ) {}

  render(before: string, after: string, label: string): Children {
    if (before !== this.#before || after !== this.#after) {
      this.#before = before;
      this.#after = after;
      this.#changes = textChanges(before, after);
      this.#page = 0;
    }
    const { pages } = this.#changes;
    const turn = (by: number) => (): void => {
      this.#page += by;
      this.changed();
    };
    return [
      ui.text({
        name: "policy-diff-summary",
        text: changeSummary(this.app, this.#changes),
        tone: "secondary",
      }),
      ui.diff({ name: "policy-diff", label, lines: pages[this.#page]! }),
      pages.length > 1 &&
        ui.stack(
          { direction: "horizontal", gap: "normal", align: "center" },
          ui.button({
            name: "policy-diff-previous",
            title: "Previous Changes",
            disabled: this.#page === 0,
            onActivate: turn(-1),
          }),
          ui.text({ text: `Page ${this.#page + 1} of ${pages.length}`, tone: "secondary" }),
          ui.button({
            name: "policy-diff-next",
            title: "Next Changes",
            disabled: this.#page + 1 === pages.length,
            onActivate: turn(1),
          }),
        ),
    ];
  }
}

/** What saving would change, and whom it reaches, before it is saved. */
class PolicyReviewScreen extends Screen {
  readonly #trouble = this.adopt(new Trouble("policy-save-failure"));
  readonly #comparison: Comparison;
  /** The two texts on the page, which are the ones a save is about. */
  #before: PolicyText;
  readonly #after: string;
  #reachRead = false;
  #saving = false;

  constructor(
    private readonly app: App,
    private readonly model: PolicyModel,
  ) {
    super();
    this.#before = model.document.value!;
    this.#after = model.draft;
    this.#comparison = new Comparison(app, () => this.changed());
    this.own(model.subscribe(() => this.changed()));
    void this.#readReach();
  }

  async #readReach(): Promise<void> {
    this.#reachRead = await this.model.use.load();
    if (!this.disposed) this.changed();
  }

  async #save(): Promise<void> {
    if (this.#saving) return;
    this.#saving = true;
    this.#trouble.clear();
    this.changed();
    try {
      await this.model.save(this.#before, this.#after);
      this.app.nav.leave(this);
    } catch (error) {
      this.#before = this.model.document.value ?? this.#before;
      this.#trouble.show(error, "This policy could not be saved. Try again.");
    } finally {
      this.#saving = false;
      if (!this.disposed) this.changed();
    }
  }

  render(): UiNode {
    const { use } = this.model;
    return ui.page(
      {
        name: "policy-review-page",
        title: "Review changes",
        subtitle: this.model.name,
        width: "reading",
        footer: ui.stack(
          { direction: "horizontal", justify: "end" },
          ui.button({
            name: "policy-save",
            title: "Save Policy",
            style: "suggested",
            busy: this.#saving,
            disabled: !this.#reachRead || this.#before.policy === this.#after,
            onActivate: () => void this.#save(),
          }),
        ),
      },
      this.#trouble.render(),
      ui.text({
        text: "Check what assistants may share in answers. Lines marked + will be added. Lines marked − will be removed.",
        tone: "secondary",
      }),
      credentialReview(this.#before.policy, this.#after),
      this.#comparison.render(this.#before.policy, this.#after, "Changes to the privacy policy"),
      ui.group(
        {
          title: "Who this changes",
          description: "The new text applies to them as soon as you save.",
        },
        this.#reachRead
          ? reachRows(this.model)
          : (use.trouble.render(
              ui.button({
                name: "policy-review-retry",
                title: "Try Again",
                busy: use.busy,
                onActivate: () => void this.#readReach(),
              }),
            ) ?? ui.skeleton({ shape: "rows", count: 1 })),
      ),
    );
  }
}

/** One earlier version: what restoring it would change, its full text, and the way to restore it. */
class PolicyVersionScreen extends Screen {
  readonly #text: Loaded<string>;
  readonly #trouble = this.adopt(new Trouble("policy-restore-failure"));
  readonly #comparison: Comparison;
  #current: PolicyText;
  #showing = "changes";
  #restoring = false;

  constructor(
    private readonly app: App,
    private readonly model: PolicyModel,
    private readonly version: PolicyVersion,
  ) {
    super();
    this.#current = model.document.value!;
    this.#comparison = new Comparison(app, () => this.changed());
    this.#text = this.adopt(
      new Loaded("policy-version-failure", "This version could not be opened.", async () => {
        const { policy } = await readVersion(app.library.api, model.id, version.number);
        if (policy == null) throw new Error("The version carries no text.");
        return policy;
      }),
    );
    void this.#text.load();
  }

  async #restore(): Promise<void> {
    const { number } = this.version;
    const agreed = await this.app.nav.confirm({
      name: "policy-restore-confirm",
      title: `Restore version ${number}?`,
      message: this.model.dirty
        ? "It becomes the current version and your unsaved changes are discarded. Newer versions stay in the history."
        : "It becomes the current version. Newer versions stay in the history.",
      action: "Restore",
    });
    if (!agreed || this.disposed) return;
    this.#restoring = true;
    this.#trouble.clear();
    this.changed();
    try {
      await this.model.restore(this.#current, this.version);
      this.app.nav.leave(this);
    } catch (error) {
      this.#current = this.model.document.value ?? this.#current;
      this.#trouble.show(error, "This version could not be restored. Try again.");
    } finally {
      this.#restoring = false;
      if (!this.disposed) this.changed();
    }
  }

  render(): UiNode {
    const text = this.#text.value;
    return ui.page(
      {
        name: "policy-version-page",
        title: `Version ${this.version.number}`,
        subtitle: [this.model.name, versionLine(this.app, this.version)].join(" · "),
        width: "reading",
        actions:
          text !== undefined &&
          ui.button({
            name: "policy-restore",
            title: "Restore as New Version…",
            symbol: "restore",
            style: "suggested",
            busy: this.#restoring,
            disabled: text === this.#current.policy,
            onActivate: () => void this.#restore(),
          }),
      },
      this.#trouble.render(),
      text === undefined
        ? (this.#text.problem() ?? ui.skeleton({ shape: "text", count: 8 }))
        : [
            ui.tabs({
              name: "policy-version-showing",
              style: "segments",
              selected: this.#showing,
              items: [
                { id: "changes", title: "What Restoring Changes" },
                { id: "text", title: "Full Text" },
              ],
              onSelect: (showing) => {
                this.#showing = showing;
                this.changed();
              },
            }),
            this.#showing === "text"
              ? formatted("policy-version-text", text)
              : [
                  text !== this.#current.policy &&
                    ui.text({
                      name: "policy-version-consequence",
                      tone: "secondary",
                      text: "Restoring this version makes these changes to the current policy.",
                    }),
                  this.#comparison.render(
                    this.#current.policy,
                    text,
                    "Changes that restoring this version makes",
                  ),
                ],
          ],
    );
  }
}
