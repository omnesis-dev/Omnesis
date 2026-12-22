// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../runtime/element.js";
import { disposeAll, Model } from "../runtime/model.js";
import type { ValueOf } from "../protocol/schema.js";
import type { alertAction } from "../protocol/shapes.js";

export const places = [
  "ask",
  "search",
  "sources",
  "people",
  "notes",
  "devices",
  "assistants",
  "audit",
  "setup",
  "settings",
] as const;
export type Place = (typeof places)[number];

/** One page with the state behind it. Disposed when it leaves the stack. */
export abstract class Screen extends Model {
  /** Draws the page. The result is a `page` node, or a `dialog` node for a screen shown as one. */
  abstract render(): UiNode;

  /** The page came to the front, for the first time or again. */
  shown(): void {}
}

export interface Question {
  readonly title: string;
  readonly message?: string;
  readonly action: string;
  readonly destructive?: boolean;
  readonly cancel?: string;
  readonly name?: string;
}

interface OpenAlert {
  readonly id: number;
  readonly node: UiNode;
  readonly answer: (choice: string) => void;
}

type AlertActions = readonly ValueOf<typeof alertAction>[];

/**
 * Which place is in front, the pages opened from it, and the dialogs over them. Before a library
 * opens there is no place, and pages open over the setup page instead.
 */
export class Navigator extends Model {
  readonly #create: (place: Place) => Screen;
  readonly #keys = new WeakMap<Screen, number>();
  #nextKey = 1;
  #place: Place = "ask";
  #rooted = false;
  #stack: Screen[] = [];
  #dialogs: Screen[] = [];
  #alerts: OpenAlert[] = [];

  constructor(create: (place: Place) => Screen) {
    super();
    this.#create = create;
  }

  get place(): Place {
    return this.#place;
  }

  get root(): Screen | undefined {
    return this.#stack[0];
  }

  /** The open pages, the one in front last. */
  get stack(): readonly Screen[] {
    return this.#stack;
  }

  get top(): Screen | undefined {
    return this.#stack.at(-1);
  }

  /** Goes to a place, starting it fresh: at its first page, or at the one given. */
  show(place: Place, first: Screen = this.#create(place)): void {
    this.#clear();
    this.#place = place;
    this.#rooted = true;
    this.#open(this.#stack, first);
  }

  push(screen: Screen): void {
    this.#open(this.#stack, screen);
  }

  back(): void {
    if (this.#stack.length <= this.#base) return;
    this.#stack.pop()!.dispose();
    this.changed();
    this.top?.shown();
  }

  /** Leaves a page and everything opened from it, whether or not it is in front. */
  leave(screen: Screen): void {
    const dialog = this.#dialogs.indexOf(screen);
    if (dialog >= 0) {
      for (const closed of this.#dialogs.splice(dialog)) closed.dispose();
      this.changed();
      return;
    }
    const index = this.#stack.indexOf(screen);
    if (index < this.#base) return;
    for (const closed of this.#stack.splice(index)) closed.dispose();
    this.changed();
    this.top?.shown();
  }

  /** Takes a page off the stack without ending it, for the application to show by itself. */
  detach(screen: Screen): void {
    this.#stack = this.#stack.filter((open) => open !== screen);
    this.changed();
  }

  present(screen: Screen): void {
    this.#open(this.#dialogs, screen);
  }

  /** Asks before doing something, and resolves to whether the owner agreed. */
  async confirm(question: Question): Promise<boolean> {
    const choice = await this.alert(
      question.title,
      question.message,
      [
        { id: "cancel", title: question.cancel ?? "Cancel", style: "cancel" },
        {
          id: "confirm",
          title: question.action,
          style: question.destructive ? "destructive" : "suggested",
        },
      ],
      question.name,
    );
    return choice === "confirm";
  }

  /** Resolves to the chosen action, or to "cancel" when the question went away. */
  alert(
    title: string,
    message: string | undefined,
    actions: AlertActions,
    name?: string,
  ): Promise<string> {
    const id = this.#nextKey++;
    return new Promise((resolve) => {
      const node = ui.alert({
        key: id,
        ...(name === undefined ? {} : { name }),
        title,
        message,
        actions,
        onChoose: (choice) => {
          this.#alerts = this.#alerts.filter((open) => open.id !== id);
          this.changed();
          resolve(choice);
        },
      });
      this.#alerts.push({ id, node, answer: resolve });
      this.changed();
    });
  }

  pages(): UiNode[] {
    return this.#stack.map((screen) => this.#keyed(screen));
  }

  overlays(): UiNode[] {
    return [
      ...this.#dialogs.map((screen) => this.#keyed(screen)),
      ...this.#alerts.map((open) => open.node),
    ];
  }

  /** Drops every page, when the library they belong to closes. */
  close(): void {
    this.#clear();
    this.#rooted = false;
    this.changed();
  }

  override dispose(): void {
    this.#clear();
    super.dispose();
  }

  /** Pages at the bottom of the stack that stay there. */
  get #base(): number {
    return this.#rooted ? 1 : 0;
  }

  #open(into: Screen[], screen: Screen): void {
    this.#keys.set(screen, this.#nextKey++);
    screen.subscribe(() => this.changed());
    into.push(screen);
    this.changed();
    screen.shown();
  }

  #clear(): void {
    const screens = [...this.#dialogs, ...this.#stack];
    const alerts = this.#alerts;
    this.#dialogs = [];
    this.#stack = [];
    this.#alerts = [];
    // What asked is going away, so nobody is left to agree.
    for (const { answer } of alerts) answer("cancel");
    disposeAll(screens.map((screen) => () => screen.dispose()));
  }

  #keyed(screen: Screen): UiNode {
    return { ...screen.render(), key: `screen-${this.#keys.get(screen)}` };
  }
}
