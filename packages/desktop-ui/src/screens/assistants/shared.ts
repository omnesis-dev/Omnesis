// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { plainFailure } from "../../app/plain-failure.js";
import { isAbort, LibraryRefusal } from "../../library/api.js";
import { NoLongerWaiting } from "../../library/approvals.js";
import { PasskeyError } from "../../library/step-up.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { Model } from "../../runtime/model.js";
import type { App } from "../../app/app.js";
import type { StatusKind } from "../../protocol/shapes.js";

/** A failure whose message is already written for the owner. */
export class OwnerMessage extends Error {}

export function explain(error: unknown, fallback: string): string {
  const spoken = [OwnerMessage, NoLongerWaiting, PasskeyError].some(
    (type) => error instanceof type,
  );
  return spoken ? (error as Error).message : plainFailure(error, fallback);
}

/** The refusal's machine reason, for the few a page explains itself. */
export const refusalCode = (error: unknown): string | undefined =>
  error instanceof LibraryRefusal ? error.code : undefined;

/** The last thing that went wrong on a page: one line, with what the library said behind it. */
export class Trouble extends Model {
  readonly #name: string;
  #title: string | undefined;
  #detail: string | undefined;
  #kind: StatusKind = "failed";
  #expanded = false;

  constructor(name: string) {
    super();
    this.#name = name;
  }

  get title(): string | undefined {
    return this.#title;
  }

  show(error: unknown, fallback: string): void {
    if (isAbort(error)) return;
    this.#kind = error instanceof PasskeyError && error.reason !== "locked" ? "info" : "failed";
    this.#title = explain(error, fallback);
    const detail = error instanceof Error ? error.message : String(error);
    this.#detail = detail === this.#title ? undefined : detail;
    this.#expanded = false;
    this.changed();
  }

  clear(): void {
    if (this.#title === undefined) return;
    this.#title = undefined;
    this.changed();
  }

  render(actions?: Children): UiNode | undefined {
    if (this.#title === undefined) return undefined;
    return ui.statusCard({
      name: this.#name,
      kind: this.#kind,
      title: this.#title,
      ...(this.#detail === undefined
        ? {}
        : {
            detailsTitle: "Details",
            expanded: this.#expanded,
            details: ui.text({ text: this.#detail, tone: "secondary", selectable: true }),
            onToggle: (expanded: boolean) => {
              this.#expanded = expanded;
              this.changed();
            },
          }),
      ...(actions ? { actions } : {}),
      onClose: () => this.clear(),
    });
  }
}

/** Something read from the library, kept while it is read again. The newest read wins. */
export class Loaded<T> extends Model {
  readonly trouble: Trouble;
  readonly #read: () => Promise<T>;
  readonly #fallback: string;
  #value: T | undefined;
  #turn = 0;
  #reading = 0;

  constructor(name: string, fallback: string, read: () => Promise<T>) {
    super();
    this.trouble = this.adopt(new Trouble(name));
    this.#fallback = fallback;
    this.#read = read;
  }

  get value(): T | undefined {
    return this.#value;
  }

  /** Replaces the value with one that a change returned, dropping a read that began before it. */
  set(value: T | undefined): void {
    this.#turn++;
    this.#value = value;
    this.changed();
  }

  /** Nothing to show yet and nothing went wrong: the page draws an outline. */
  get waiting(): boolean {
    return this.#value === undefined && this.trouble.title === undefined;
  }

  get busy(): boolean {
    return this.#reading > 0;
  }

  /** Resolves to whether this read's answer is what now shows. */
  async load(): Promise<boolean> {
    const turn = ++this.#turn;
    this.#reading++;
    try {
      const value = await this.#read();
      if (this.disposed || turn !== this.#turn) return false;
      this.#value = value;
      this.trouble.clear();
      return true;
    } catch (error) {
      if (!this.disposed && turn === this.#turn) this.trouble.show(error, this.#fallback);
      return false;
    } finally {
      this.#reading--;
      if (!this.disposed) this.changed();
    }
  }

  /** The failure with a way to ask again, for a page that has nothing else to show. */
  problem(): UiNode | undefined {
    return this.trouble.render(
      ui.button({
        name: "try-again",
        title: "Try Again",
        busy: this.busy,
        onActivate: () => void this.load(),
      }),
    );
  }
}

export const sentence = (text: string): string => text.slice(0, 1).toUpperCase() + text.slice(1);

export const plural = (app: App, count: number, one: string, many = `${one}s`): string =>
  `${app.formats.number(count)} ${count === 1 ? one : many}`;

/** Another party's own words, set apart from ours and never read as formatting. */
export const quoted = (name: string, text: string): UiNode =>
  ui.card({ padded: true }, ui.text({ name, text, selectable: true }));

export const facts = (
  name: string,
  title: string | undefined,
  list: readonly (readonly [label: string, value: string] | undefined)[],
): UiNode =>
  ui.group(
    { name, ...(title === undefined ? {} : { title }) },
    list.map((fact) => fact && ui.row({ key: fact[0], title: fact[0], value: fact[1] })),
  );

/** The same facts in a few tight lines, for a place inside something else. */
export const labelled = (
  name: string,
  list: readonly (readonly [label: string, value: string] | undefined)[],
): UiNode =>
  ui.stack(
    { name, gap: "tight" },
    list.map(
      (fact) =>
        fact &&
        ui.text({
          key: fact[0],
          selectable: true,
          spans: [{ text: `${fact[0]}: `, tone: "secondary" }, { text: fact[1] }],
        }),
    ),
  );

/** "expires in 12 min" */
export function expiry(expiresAt: number, now: number = Date.now()): string {
  const minutes = Math.floor((expiresAt - now) / 60_000);
  if (minutes < 1) return "expires in a moment";
  if (minutes < 60) return `expires in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours === 1 ? "expires in 1 hour" : `expires in ${hours} hours`;
}
