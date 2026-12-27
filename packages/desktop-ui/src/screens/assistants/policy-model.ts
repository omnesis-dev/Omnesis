// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { friendlyDate } from "../../app/friendly-date.js";
import { isAbort } from "../../library/api.js";
import { Model } from "../../runtime/model.js";
import {
  deletionBlocked,
  listPolicies,
  MAX_POLICY,
  PolicyMoved,
  readHistory,
  readPolicy,
  restorePolicy,
  savePolicy,
  type PolicyEntry,
  type PolicyText,
  type PolicyVersion,
} from "./policies.js";
import { readAccess, type Access } from "./access.js";
import { Loaded, OwnerMessage } from "./shared.js";
import type { App } from "../../app/app.js";
import type { Library } from "../../library/library.js";

interface Draft {
  readonly text: string;
  /** The text the draft was written from. */
  readonly revision: string;
}

/** Unsaved text, kept while the library is open so that leaving the page does not lose it. */
const drafts = new WeakMap<Library, Map<string, Draft>>();

export function draftsOf(library: Library): Map<string, Draft> {
  const kept = drafts.get(library) ?? new Map<string, Draft>();
  drafts.set(library, kept);
  return kept;
}

const changeWords: { readonly [action: string]: string } = {
  bootstrap: "Initial version",
  edit: "Edited",
  revert: "Restored an earlier version",
  restore: "Restored an earlier version",
  fork: "Copied from another policy",
  template: "Created from a template",
};

const instant = (value: number | null | undefined): string | undefined =>
  value == null ? undefined : new Date(value).toISOString();

export const shortDate = (app: App, value: number | null | undefined): string | undefined =>
  friendlyDate(app.formats, instant(value));

export const versionLine = (app: App, version: PolicyVersion): string =>
  [
    version.restoredFrom === undefined
      ? (changeWords[version.action] ?? "Policy changed")
      : `Restored version ${version.restoredFrom}`,
    shortDate(app, version.createdAt),
  ]
    .filter(Boolean)
    .join(" · ");

/** Who a policy reaches, and whether it can be deleted. */
export interface PolicyUse {
  readonly entry: PolicyEntry | undefined;
  readonly access: Access;
}

const REFRESH_MS = 30_000;

/** One policy open for reading and writing: its text, the draft, its history and its use. */
export class PolicyModel extends Model {
  readonly document: Loaded<PolicyText>;
  readonly history: Loaded<{ versions: readonly PolicyVersion[]; next: number | undefined }>;
  readonly use: Loaded<PolicyUse>;
  #draft: string | undefined;
  #notice: string | undefined;

  constructor(
    readonly app: App,
    readonly id: string,
  ) {
    super();
    const { api } = app.library;
    this.document = this.adopt(
      new Loaded("policy-failure", "This policy could not be opened.", () => readPolicy(api, id)),
    );
    this.history = this.adopt(
      new Loaded("policy-history-failure", "The version history could not be read.", () =>
        readHistory(api, id),
      ),
    );
    this.use = this.adopt(
      new Loaded(
        "policy-use-failure",
        "Omnesis couldn’t read which assistants use this policy.",
        async () => {
          const [entries, access] = await Promise.all([listPolicies(api), readAccess(api)]);
          return { entry: entries.find((entry) => entry.id === id), access };
        },
      ),
    );
    this.#draft = draftsOf(app.library).get(id)?.text;
    this.every(REFRESH_MS, () => this.#refresh());
  }

  get name(): string {
    const { use, document } = this;
    return use.value?.entry?.name || document.value?.familyName || "Privacy policy";
  }

  get draft(): string {
    return this.#draft ?? this.document.value?.policy ?? "";
  }

  get dirty(): boolean {
    return this.document.value !== undefined && this.draft !== this.document.value.policy;
  }

  /** What the owner should know about the draft. */
  get notice(): string | undefined {
    return this.#notice;
  }

  get isDefault(): boolean {
    return this.use.value?.access.defaultPolicy === this.id;
  }

  /** Why the draft cannot be saved as it is. */
  get problem(): string | undefined {
    if (!this.draft.trim()) return "A policy can’t be empty.";
    if (this.draft.length > MAX_POLICY) {
      return `A policy can be at most ${this.app.formats.number(MAX_POLICY)} characters.`;
    }
    return undefined;
  }

  get deletionBlocked(): string | undefined {
    return deletionBlocked(this.use.value?.entry, this.use.value?.access);
  }

  edit(text: string): void {
    const current = this.document.value;
    if (!current) return;
    this.#draft = text;
    if (this.dirty) {
      const kept = draftsOf(this.app.library);
      // A draft stays tied to the text it began from, however long it is worked on.
      kept.set(this.id, { text, revision: kept.get(this.id)?.revision ?? current.revision });
      this.changed();
    } else this.discard();
  }

  discard(): void {
    this.#draft = undefined;
    this.#notice = undefined;
    draftsOf(this.app.library).delete(this.id);
    this.changed();
  }

  async #refresh(): Promise<void> {
    const before = this.document.value?.revision;
    if (!(await this.document.load())) return;
    this.#follow();
    if (before === this.document.value?.revision) return;
    await Promise.all([this.history.load(), this.use.load()]);
  }

  /** A draft written from an older text has to be compared with the text there is now. */
  #follow(): void {
    const kept = draftsOf(this.app.library);
    const draft = kept.get(this.id);
    const now = this.document.value;
    if (!draft || !now || draft.revision === now.revision) return;
    if (draft.text === now.policy) return this.discard();
    kept.set(this.id, { ...draft, revision: now.revision });
    this.#notice =
      "The policy changed elsewhere since you began. Your changes are kept; compare them with the latest version before you save.";
    this.changed();
  }

  async loadOlder(): Promise<void> {
    const { value } = this.history;
    if (value?.next === undefined) return;
    try {
      const { versions, next } = await readHistory(this.app.library.api, this.id, value.next);
      if (this.disposed || this.history.value !== value) return;
      const known = new Set(value.versions.map(({ number }) => number));
      const older = versions.filter(({ number }) => !known.has(number));
      this.history.set({ versions: [...value.versions, ...older], next });
    } catch (error) {
      if (!isAbort(error) && !this.disposed) {
        this.history.trouble.show(error, "Older versions could not be read. Try again.");
      }
    }
  }

  /** Saves exactly the text that was compared with `shown`, and nothing if that has moved. */
  async save(shown: PolicyText, text: string): Promise<void> {
    if (shown.version === undefined) throw new Error("This policy has no version to save from.");
    await this.#change(
      () => savePolicy(this.app.library, this.id, text, shown.version!),
      "The policy changed elsewhere. This now compares your text with the latest version. Check it, then save again.",
      "Privacy policy saved",
    );
  }

  async restore(shown: PolicyText, version: PolicyVersion): Promise<void> {
    await this.#change(
      () => restorePolicy(this.app.library, this.id, version.number, shown.revision),
      "The policy changed before it could be restored. This now compares with the latest version. Check it, then try again.",
      `Version ${version.number} restored`,
    );
  }

  async #change(work: () => Promise<PolicyText>, moved: string, done: string): Promise<void> {
    try {
      this.document.set(await work());
    } catch (error) {
      if (!(error instanceof PolicyMoved)) throw error;
      if (await this.document.load()) this.#follow();
      void this.history.load();
      throw new OwnerMessage(moved);
    }
    this.discard();
    this.app.run(this.app.call("toast", { text: done }));
    void this.history.load();
    void this.use.load();
  }
}
