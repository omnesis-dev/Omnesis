// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { isAbort } from "../../library/api.js";
import { sourceIdentity } from "../../library/catalog.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { DocumentPictures } from "../../library/document-pictures.js";
import { openDocument } from "../links.js";
import { itemTitle } from "../library/item-title.js";
import { FilterPicker } from "./filter-picker.js";
import {
  entriesOf,
  entriesProblem,
  isEditable,
  modeOf,
  newPolicyFilter,
  policyIntent,
  refKey,
  toggleRef,
  type FilterMode,
  type ScopePolicy,
  type ScopeRef,
} from "./filter-policy.js";
import {
  nounOf,
  previewFilter,
  readFilterEditor,
  readUnchecked,
  resyncForFilters,
  type FilterField,
  type FilterPreview,
  type UncheckedPage,
} from "./filters.js";
import { filterOf, readingPurpose, setFilter, type ReadingCapability } from "./rules.js";
import { Loaded, plural, sentence, Trouble } from "./shared.js";
import { accountOf, sharedTerm } from "./terms.js";
import type { App } from "../../app/app.js";
import type { LevelSource } from "./access.js";
import type { RulesForm } from "./rules-form.js";

const CHANGING_MS = 5_000;
const COUNT_DELAY_MS = 300;

/** Which content of one account a capability shares. Nothing changes until the filter is applied. */
export class SourceFilterScreen extends Screen {
  readonly #saved: ScopePolicy | undefined;
  readonly #editable: boolean;
  readonly #editor;
  readonly #resync = this.adopt(new Trouble("source-filter-resync-failure"));
  readonly #labels = new Map<string, string>();
  #resyncing = false;
  #mode: "all" | FilterMode;
  #entries: readonly ScopeRef[];
  #field: string | undefined;
  #picker: FilterPicker | undefined;
  #preview: FilterPreview | undefined;
  #counted: string | undefined;
  #countFailed = false;
  #isCounting = false;
  #counting = new AbortController();
  #unchecked: UncheckedPage | undefined;
  readonly #uncheckedTrouble = this.adopt(new Trouble("source-filter-inspect-failure"));
  #inspecting = false;
  readonly #pictures: DocumentPictures;

  constructor(
    private readonly app: App,
    private readonly form: RulesForm,
    private readonly capability: ReadingCapability,
    private readonly source: LevelSource,
  ) {
    super();
    this.#pictures = this.adopt(new DocumentPictures(app));
    const rule = form.rules[capability];
    this.#saved = rule && filterOf(rule, source.id);
    this.#editable = form.access.filters && (!this.#saved || isEditable(this.#saved));
    this.#mode = this.#saved ? modeOf(this.#saved) : "all";
    this.#entries = this.#saved ? entriesOf(this.#saved) : [];
    this.#editor = this.adopt(
      new Loaded("source-filter-failure", "The filters of this account could not be loaded.", () =>
        readFilterEditor(app.library, source.id),
      ),
    );
    this.every(CHANGING_MS, async () => {
      if (!this.#editor.value || this.#changing) await this.#editor.load();
      this.#choosePicker();
    });
    this.own(() => {
      this.#counting.abort();
      this.#picker?.dispose();
    });
    void this.#count();
  }

  get #connected(): boolean {
    return this.source.available && this.#editor.value?.connected !== false;
  }

  /** The library moves out of these states by itself, so they are worth reading again. */
  get #changing(): boolean {
    const editor = this.#editor.value;
    const states = editor?.fields.map((field) => field.state?.status) ?? [];
    return (
      this.#resyncing ||
      editor?.resync?.state === "resyncing" ||
      states.some((state) => state === "resyncing" || state === "list-pending")
    );
  }

  get #ready(): FilterField[] {
    const fields = this.#editor.value?.fields ?? [];
    // One list still being read says nothing about the account as a whole.
    if (!this.#connected || fields.some(({ state }) => state && state.status !== "ready"))
      return [];
    return fields;
  }

  #choosePicker(): void {
    const field = this.#ready.find((item) => item.field === this.#field) ?? this.#ready[0];
    if (this.#mode === "all" || !field || !this.#editable || this.disposed) {
      this.#picker?.dispose();
      this.#picker = undefined;
      return;
    }
    if (this.#picker && this.#field === field.field) return;
    this.#picker?.dispose();
    this.#field = field.field;
    this.#picker = new FilterPicker(
      this.app,
      this.source.id,
      field,
      this.#editor.value?.showDeviceLevel === true,
      (ref, label) => {
        this.#labels.set(refKey(ref), label);
        this.#set(toggleRef(this.#entries, ref));
      },
    );
    this.#picker.subscribe(() => this.changed());
    this.changed();
  }

  get #policy(): ScopePolicy | undefined {
    if (this.#mode === "all") return undefined;
    if (!this.#editable) return this.#saved;
    return newPolicyFilter(
      this.source.id,
      this.capability,
      this.#saved?.audience?.accessLevel ?? this.form.levelId,
      this.#mode,
      this.#entries,
    );
  }

  get #changed(): boolean {
    const [saved, now] = [this.#saved, this.#policy].map(
      (policy) => policy && policyIntent(policy),
    );
    return saved !== now;
  }

  async #cancel(): Promise<void> {
    const { nav } = this.app;
    const leaves =
      !this.#changed ||
      (await nav.confirm({
        name: "source-filter-discard",
        title: "Discard filter changes?",
        action: "Discard Changes",
        destructive: true,
        cancel: "Keep Editing",
      }));
    if (leaves && !this.disposed) nav.leave(this);
  }

  #set(entries: readonly ScopeRef[]): void {
    this.#entries = entries;
    this.changed();
    void this.#count();
  }

  /** Counts what the filter as it stands would share. The counts never hold back applying it. */
  async #count(): Promise<void> {
    this.#counting.abort();
    const counting = new AbortController();
    this.#counting = counting;
    const policy = this.#policy;
    this.#inspecting = false;
    this.#unchecked = undefined;
    if (!policy || !this.#connected || (this.#editable && this.#entries.length === 0)) {
      this.#preview = undefined;
      this.#isCounting = false;
      return;
    }
    this.#isCounting = true;
    this.changed();
    await new Promise((resolve) => setTimeout(resolve, COUNT_DELAY_MS));
    if (counting.signal.aborted) return;
    try {
      const preview = await previewFilter(this.app.library, policy, counting.signal);
      if (counting.signal.aborted) return;
      for (const { ref, label } of preview.items) if (label) this.#labels.set(refKey(ref), label);
      this.#preview = preview;
      this.#counted = policyIntent(policy);
      this.#countFailed = false;
    } catch (error) {
      if (counting.signal.aborted || isAbort(error)) return;
      this.#countFailed = true;
    }
    this.#isCounting = false;
    this.changed();
  }

  /** An account that is gone has nothing to choose from; its filter can only lose entries. */
  get #problem(): string | undefined {
    if (this.#mode === "all") return undefined;
    const problem = entriesProblem(this.#entries);
    if (problem || this.#connected) {
      return problem ?? (this.#ready.length === 0 && !this.#saved ? "" : undefined);
    }
    const saved = this.#saved ? entriesOf(this.#saved).length : 0;
    return this.#entries.length < saved ? undefined : "";
  }

  #apply(): void {
    const { form, capability, source } = this;
    const rule = form.rules[capability];
    if (!rule || this.#problem !== undefined) return;
    form.setRule(capability, setFilter(rule, source.id, this.#policy));
    this.app.nav.leave(this);
  }

  async #startResync(name: string): Promise<void> {
    const agreed = await this.app.nav.confirm({
      name: "source-filter-resync-confirm",
      title: `Read ${name} again?`,
      message:
        "Reading everything again can take hours, or days for a large account. You can keep using Omnesis; what you can filter by appears when it finishes.",
      action: "Start",
    });
    if (!agreed || this.disposed) return;
    this.#resyncing = true;
    this.#resync.clear();
    this.changed();
    try {
      await resyncForFilters(this.app.library, this.source.id);
      await this.#editor.load();
    } catch (error) {
      this.#resync.show(error, "The source could not be read again. Try later.");
    } finally {
      this.#resyncing = false;
      if (!this.disposed) this.changed();
    }
  }

  async #inspect(after?: string): Promise<void> {
    const policy = this.#policy;
    if (!policy) return;
    this.#inspecting = true;
    this.#uncheckedTrouble.clear();
    this.changed();
    try {
      const page = await readUnchecked(this.app.library, policy, after);
      if (this.disposed || policyIntent(policy) !== policyIntent(this.#policy ?? policy)) return;
      this.#unchecked = after
        ? { ...page, items: [...this.#unchecked!.items, ...page.items] }
        : page;
      void this.#pictures.load(page.items.map(({ id }) => id));
    } catch (error) {
      this.#uncheckedTrouble.show(error, "Hidden items could not be loaded. Try again.");
    } finally {
      this.#inspecting = false;
      if (!this.disposed) this.changed();
    }
  }

  render(): UiNode {
    const { app, source, capability } = this;
    const { name, icon } = sourceIdentity(app, source.id);
    const choosing = this.#mode !== "all";
    return ui.page(
      {
        name: "source-filter",
        title: `What to share for ${readingPurpose[capability]}`,
        subtitle: [name, accountOf(app, source)].filter(Boolean).join(" · "),
        icon,
        width: "reading",
        footer: this.#editable
          ? ui.stack(
              { direction: "horizontal", justify: "end", gap: "normal", align: "center" },
              this.#problem && ui.text({ text: this.#problem, tone: "secondary" }),
              ui.button({
                name: "source-filter-cancel",
                title: "Cancel",
                onActivate: () => void this.#cancel(),
              }),
              choosing
                ? ui.button({
                    name: "source-filter-review",
                    title: "Review Filter",
                    style: "suggested",
                    disabled: this.#problem !== undefined,
                    onActivate: () => this.#review(),
                  })
                : this.#applyButton("Done"),
            )
          : undefined,
      },
      !this.#editable &&
        ui.statusCard({
          name: "source-filter-saved",
          kind: "info",
          title: this.form.access.filters
            ? "This filter uses settings that can’t be changed here. It stays in force as saved."
            : "Filters are turned off in your library’s settings. This one stays in force as saved.",
        }),
      this.#editable && this.#modes(),
      this.#editable &&
        this.#saved &&
        !choosing &&
        ui.text({
          name: "source-filter-removes",
          tone: "warning",
          text: "This removes the saved filter. The entire account will be shared.",
        }),
      choosing && this.#editable && this.#preparation(name),
      choosing && this.#editable && this.#builder(),
      choosing && [this.#repair(), this.#selection(), !this.#editable && this.#counts()],
    );
  }

  #applyButton(title: string): UiNode {
    return ui.button({
      name: "source-filter-apply",
      title,
      style: "suggested",
      disabled: this.#problem !== undefined,
      onActivate: () => this.#apply(),
    });
  }

  #review(): void {
    this.app.nav.push(new FilterReviewScreen(this, () => this.#reviewPage()));
  }

  /** What the filter does to the account, seen once before it is applied. */
  #reviewPage(): UiNode {
    const { name, icon } = sourceIdentity(this.app, this.source.id);
    return ui.page(
      {
        name: "source-filter-review-page",
        title: "Review this filter",
        subtitle: [name, accountOf(this.app, this.source)].filter(Boolean).join(" · "),
        icon,
        width: "reading",
        footer: ui.stack(
          { direction: "horizontal", justify: "end" },
          this.#applyButton("Apply Filter"),
        ),
      },
      this.#connected && this.#counts(),
      this.#repair(),
      this.#selection(),
    );
  }

  #modes(): UiNode {
    return ui.radioGroup({
      name: "source-filter-mode",
      style: "plain",
      label: "What should be shared?",
      value: this.#mode,
      options: [
        { value: "all", title: "All content", detail: "Everything in this account." },
        {
          value: "only",
          title: "Only matching content",
          detail: "Choose what gets shared. Everything else stays hidden.",
        },
        {
          value: "except",
          title: "Everything except matching content",
          detail: "Choose what never gets shared.",
        },
      ],
      onChange: (mode) => {
        this.#mode = mode as "all" | FilterMode;
        this.changed();
        this.#choosePicker();
        void this.#count();
      },
    });
  }

  #preparation(name: string): Children {
    const editor = this.#editor.value;
    if (!editor) {
      return this.#editor.problem() ?? ui.skeleton({ shape: "rows", count: 3 });
    }
    if (editor.profileText) {
      return ui.statusCard({
        name: "source-filter-notice",
        kind: "info",
        title: editor.profileText,
      });
    }
    const waiting = editor.fields.find(({ state }) => state && state.status !== "ready")?.state;
    if (!this.#connected || !waiting) return undefined;
    if (waiting.status === "needs-resync" && !this.#resyncing) {
      return [
        ui.statusCard({
          name: "source-filter-needs-resync",
          kind: "attention",
          title: `${name} has to be read again before it can be filtered`,
          ...(waiting.text ? { message: waiting.text } : {}),
          actions: ui.button({
            name: "source-filter-resync",
            title: "Read It Again…",
            onActivate: () => void this.#startResync(name),
          }),
        }),
        this.#resync.render(),
      ];
    }
    const { processed, total } = waiting;
    return ui.progress({
      name: "source-filter-progress",
      label: waiting.text || `Reading ${name} again…`,
      ...(total
        ? {
            value: Math.min(1, (processed ?? 0) / total),
            detail: `${this.app.formats.number(processed ?? 0)} of ${this.app.formats.number(total)}`,
          }
        : {}),
    });
  }

  #builder(): Children {
    const ready = this.#ready;
    if (!this.#picker || ready.length === 0) return undefined;
    return [
      ready.length > 1 &&
        ui.tabs({
          name: "source-filter-field",
          style: "segments",
          selected: this.#field!,
          items: ready.map((field) => ({ id: field.field, title: sentence(nounOf(field, true)) })),
          onSelect: (field) => {
            this.#picker?.dispose();
            this.#picker = undefined;
            this.#field = field;
            this.#choosePicker();
          },
        }),
      this.#picker.render(this.#entries),
    ];
  }

  #typeOf(ref: ScopeRef): string {
    if (ref.capability === "person") {
      const [first, ...others] = ref.identifiers;
      const exact = others.length === 0 && first?.value === ref.label;
      return exact ? sentence(first.type) : "Person";
    }
    if (ref.id === "") return "Device";
    const field = this.#editor.value?.fields.find((item) => item.field === ref.field);
    return field ? sentence(nounOf(field)) : "Saved selection";
  }

  #selection(): Children {
    const entries = this.#editable
      ? this.#entries
      : (this.#saved?.rules.flatMap((rule) => rule.match ?? []) ?? []);
    if (entries.length === 0) return undefined;
    const counts = new Map(this.#preview?.items.map((item) => [refKey(item.ref), item]));
    const title =
      this.#mode === "only" ? "Only these are shared" : "Everything is shared except these";
    return ui.group(
      { name: "source-filter-selected", title },
      entries.map((ref) => {
        const key = refKey(ref);
        const item = counts.get(key);
        const unreadable = item?.unreadableIdentifiers ?? [];
        const label =
          this.#labels.get(key) ?? (ref.capability === "person" ? ref.label : undefined);
        const type = this.#typeOf(ref);
        const addresses =
          ref.capability === "person"
            ? ref.identifiers.map(({ value }) => value).filter((value) => value !== label)
            : [];
        return ui.row({
          name: `source-filter-entry-${key}`,
          title: label ?? (item?.missing ? "No longer in this account" : "Saved selection"),
          subtitle: [
            [type, ...addresses].join(" · "),
            unreadable.length > 0 && `Couldn’t check ${unreadable.join(", ")}.`,
          ]
            .filter(Boolean)
            .join("\n"),
          value: item?.count == null ? "" : plural(this.app, item.count, "match", "matches"),
          trailing:
            this.#editable &&
            ui.button({
              name: `source-filter-remove-${key}`,
              title: `Remove ${label ?? "this selection"}`,
              symbol: "close",
              iconOnly: true,
              style: "flat",
              onActivate: () => this.#set(toggleRef(this.#entries, ref)),
            }),
        });
      }),
    );
  }

  /** The counts of the filter as it stands, once they are known. */
  get #current(): FilterPreview | undefined {
    const policy = this.#policy;
    return policy && this.#counted === policyIntent(policy) ? this.#preview : undefined;
  }

  #repair(): Children {
    return (
      this.#current?.needsRepair &&
      ui.statusCard({
        name: "source-filter-repair",
        kind: "failed",
        title: "Remove or replace the entries that can no longer be checked",
        message: "All content of this account stays hidden until then.",
      })
    );
  }

  #counts(): Children {
    const preview = this.#current;
    if (this.#countFailed) {
      return ui.stack(
        { direction: "horizontal", gap: "normal", align: "center" },
        ui.text({ text: "The counts could not be loaded.", tone: "secondary" }),
        ui.button({
          name: "source-filter-count-again",
          title: "Try Again",
          style: "link",
          busy: this.#isCounting,
          onActivate: () => void this.#count(),
        }),
      );
    }
    if (!preview) return ui.progress({ label: "Counting what this shares…" });
    const older = preview.tooOld ?? 0;
    const unmatched = preview.unmatched ?? 0;
    return [
      ui.text({
        name: "source-filter-counts",
        text: sharedTerm(this.app, preview),
        style: "heading",
      }),
      older + unmatched > 0 && [
        ui.text({
          name: "source-filter-unchecked",
          tone: "secondary",
          text: [
            older > 0 &&
              `${plural(this.app, older, "item")} must be read again before this filter can check ${older === 1 ? "it" : "them"}, so assistants can’t see ${older === 1 ? "it" : "them"}.`,
            unmatched > 0 &&
              `Omnesis can’t tell whether ${plural(this.app, unmatched, "item")} ${unmatched === 1 ? "matches" : "match"}, so ${unmatched === 1 ? "it stays" : "they stay"} hidden.`,
            older > 0 && preview.rereadLimit,
          ]
            .filter(Boolean)
            .join(" "),
        }),
        ui.button({
          name: "source-filter-inspect",
          title: this.#unchecked ? "Close Hidden Items" : "Inspect Hidden Items",
          style: "link",
          busy: this.#inspecting && !this.#unchecked,
          onActivate: () => {
            if (!this.#unchecked) return void this.#inspect();
            this.#unchecked = undefined;
            this.changed();
          },
        }),
      ],
      this.#uncheckedTrouble.render(),
      this.#unchecked &&
        ui.group(
          { name: "source-filter-hidden" },
          this.#unchecked.items.map((item) =>
            ui.row({
              name: `source-filter-hidden-${item.id}`,
              title: itemTitle(item.title),
              subtitle: item.reason === "older" ? "Must be read again" : "Missing details",
              ...(this.app.library.imageUnderstanding && {
                icon: this.#pictures.icon(item.id, sourceIdentity(this.app, this.source.id).icon),
              }),
              onActivate: () => openDocument(this.app, item.id, item),
            }),
          ),
          this.#unchecked.nextCursor &&
            ui.button({
              name: "source-filter-hidden-more",
              title: "Show More",
              busy: this.#inspecting,
              onActivate: () => void this.#inspect(this.#unchecked?.nextCursor ?? undefined),
            }),
        ),
    ];
  }
}

/** The last step of a filter. It draws what the page behind it holds, so nothing is copied. */
class FilterReviewScreen extends Screen {
  constructor(
    filter: SourceFilterScreen,
    private readonly draw: () => UiNode,
  ) {
    super();
    this.own(filter.subscribe(() => this.changed()));
  }

  render(): UiNode {
    return this.draw();
  }
}
