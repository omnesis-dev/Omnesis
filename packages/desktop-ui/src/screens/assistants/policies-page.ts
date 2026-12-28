// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { midSentence } from "../../app/friendly-date.js";
import { markdownBlocks } from "../../app/markdown.js";
import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { MAX_NAME } from "./name-dialog.js";
import { shortDate } from "./policy-model.js";
import { askCopy, askDelete, askRename, defaultBadge, openPolicy } from "./policy-page.js";
import {
  createPolicy,
  deletionBlocked,
  readPolicies,
  readTemplates,
  reachOf,
  usageLine,
  type PolicyEntry,
} from "./policies.js";
import { Loaded, Trouble } from "./shared.js";
import type { App } from "../../app/app.js";
import type { Access } from "./access.js";
import type { SymbolName } from "../../protocol/shapes.js";

const REFRESH_MS = 30_000;

/** Every privacy policy, the default first, with who each one reviews. */
export class PoliciesScreen extends Screen {
  readonly #list: Loaded<{ policies: PolicyEntry[]; access: Access }>;
  readonly #trouble = this.adopt(new Trouble("policies-action-failure"));
  #deleting: string | undefined;

  constructor(private readonly app: App) {
    super();
    this.#list = this.adopt(
      new Loaded("policies-failure", "Your privacy policies could not be loaded.", () =>
        readPolicies(app.library.api),
      ),
    );
    this.every(REFRESH_MS, async () => void (await this.#list.load()));
  }

  override shown(): void {
    if (this.#list.value) void this.#list.load();
  }

  async #delete({ id, name }: PolicyEntry): Promise<void> {
    this.#deleting = id;
    this.#trouble.clear();
    this.changed();
    try {
      const deleted = await askDelete(this.app, id, name);
      const { value } = this.#list;
      if (deleted && value) {
        this.#list.set({ ...value, policies: value.policies.filter((item) => item.id !== id) });
      }
    } catch (error) {
      this.#trouble.show(error, "This policy could not be deleted. Try again.");
    } finally {
      this.#deleting = undefined;
      if (!this.disposed) {
        this.changed();
        void this.#list.load();
      }
    }
  }

  #choose(entry: PolicyEntry, choice: string): void {
    const { app } = this;
    if (choice === "rename") {
      askRename(app, entry.id, entry.name, () => void this.#list.load());
    } else if (choice === "copy") askCopy(app, entry.id, entry.name);
    else void this.#delete(entry);
  }

  render(): UiNode {
    const { value } = this.#list;
    const create = ui.button({
      name: "policies-new",
      title: "New Policy…",
      symbol: "add",
      style: "suggested",
      onActivate: () => this.app.nav.push(new NewPolicyScreen(this.app)),
    });
    return ui.page(
      {
        name: "policies",
        title: "Privacy policies",
        subtitle: "What may leave your library in an answer.",
        width: "reading",
        actions: value && value.policies.length > 0 && create,
      },
      this.#trouble.render(),
      value === undefined
        ? (this.#list.problem() ?? ui.skeleton({ shape: "rows", count: 3 }))
        : value.policies.length === 0
          ? ui.empty(
              {
                title: "No privacy policies yet",
                message: "An assistant can receive reviewed answers only once a policy exists.",
                symbol: "privacy",
              },
              create,
            )
          : ui.group(
              {
                name: "policies-list",
                description:
                  "An answer is checked against a policy before it leaves your library. An assistant’s access level names the policy it uses.",
              },
              this.#rows(value.policies, value.access),
            ),
    );
  }

  #rows(policies: readonly PolicyEntry[], access: Access): Children {
    const first = (entry: PolicyEntry): number => (entry.id === access.defaultPolicy ? 0 : 1);
    return policies
      .toSorted((left, right) => first(left) - first(right) || left.name.localeCompare(right.name))
      .map((entry) =>
        ui.row({
          name: `policy-row-${entry.id}`,
          title: entry.name.trim() || "Unnamed policy",
          subtitle: [
            usageLine(reachOf(access, entry.id)),
            `version ${entry.currentVersion}`,
            `updated ${midSentence(shortDate(this.app, entry.updatedAt) ?? "")}`,
          ].join(" · "),
          icon: { symbol: "privacy" },
          busy: this.#deleting === entry.id,
          trailing: entry.id === access.defaultPolicy && defaultBadge(),
          menu: [
            { id: "rename", title: "Rename…", symbol: "edit" },
            { id: "copy", title: "Make a Copy…", symbol: "copy" },
            ...(deletionBlocked(entry, access) === undefined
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
          onActivate: () => openPolicy(this.app, entry.id),
          onMenu: (choice) => this.#choose(entry, choice),
        }),
      );
  }
}

const templateSymbols: { readonly [id: string]: SymbolName } = {
  guarded: "lock",
  balanced: "shield",
  open: "unlock",
  unfiltered: "warning",
};

/** A new policy, started from one of the library's templates. */
class NewPolicyScreen extends Screen {
  readonly #templates;
  readonly #trouble = this.adopt(new Trouble("policy-create-failure"));
  #name = "";
  #chosen: string | undefined;
  #creating = false;

  constructor(private readonly app: App) {
    super();
    this.#templates = this.adopt(
      new Loaded("policy-templates-failure", "The starting policies could not be loaded.", () =>
        readTemplates(app.library.api),
      ),
    );
    void this.#templates.load();
  }

  async #create(templateId: string): Promise<void> {
    const { app } = this;
    this.#creating = true;
    this.#trouble.clear();
    this.changed();
    try {
      const { familyId } = await createPolicy(app.library, this.#name.trim(), templateId);
      app.nav.leave(this);
      if (familyId) openPolicy(app, familyId);
    } catch (error) {
      this.#creating = false;
      if (!this.disposed) this.#trouble.show(error, "This policy could not be created. Try again.");
    }
  }

  render(): UiNode {
    const templates = this.#templates.value;
    const template =
      templates?.find(({ id }) => id === this.#chosen) ??
      templates?.find(({ isDefault }) => isDefault) ??
      templates?.[0];
    const name = this.#name.trim();
    return ui.page(
      {
        name: "policy-new",
        title: "New privacy policy",
        subtitle: "Start from a template, then change anything you like.",
        width: "reading",
        footer:
          template &&
          ui.stack(
            { direction: "horizontal", justify: "fill", align: "center" },
            ui.text({
              name: "policy-create-hint",
              tone: "secondary",
              style: "caption",
              text: name
                ? "Nothing uses a new policy until you choose it for an access level."
                : "Name the policy to create it.",
            }),
            ui.button({
              name: "policy-create",
              title: "Create Policy",
              style: "suggested",
              busy: this.#creating,
              disabled: !name || name.length > MAX_NAME,
              onActivate: () => void this.#create(template.id),
            }),
          ),
      },
      this.#trouble.render(),
      !template || !templates
        ? templates
          ? ui.empty({ title: "Your library offers no starting policies." })
          : (this.#templates.problem() ?? ui.skeleton({ shape: "tiles", count: 4 }))
        : [
            ui.textRow({
              name: "policy-create-name",
              label: "Name",
              placeholder: "For example, Family assistants",
              value: this.#name,
              focus: true,
              disabled: this.#creating,
              ...(name.length > MAX_NAME ? { error: "This name is too long." } : {}),
              onChange: (value) => {
                this.#name = value;
                this.changed();
              },
            }),
            ui.group(
              {
                title: "Start from",
                description: "Each template is a full policy you can edit after creating it.",
              },
              ui.grid(
                { minTileWidth: 260 },
                templates.map((item) =>
                  ui.tile({
                    name: `policy-template-${item.id}`,
                    title: item.name,
                    detail: item.description,
                    icon: { symbol: templateSymbols[item.id] ?? "privacy" },
                    selected: item === template,
                    disabled: this.#creating,
                    ...(item.isDefault ? { badge: "Default" } : {}),
                    onActivate: () => {
                      this.#chosen = item.id;
                      this.changed();
                    },
                  }),
                ),
              ),
            ),
            ui.group(
              { title: `What “${template.name}” says` },
              ui.card(
                { padded: true },
                ui.richText({
                  name: "policy-template-preview",
                  blocks: markdownBlocks(template.policy),
                }),
              ),
            ),
          ],
    );
  }
}
