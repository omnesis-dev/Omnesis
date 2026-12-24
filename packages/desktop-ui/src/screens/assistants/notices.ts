// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../../runtime/element.js";
import { ApprovalsScreen, isAbout, openRequest, type ShowsRequests } from "./approvals-page.js";
import { RequestScreen } from "./waiting.js";
import type { App } from "../../app/app.js";
import type { Approvals, Waiting, WaitingKind } from "../../library/approvals.js";

/** Says what kind of decision waits, never who asked or for what: it can show on a locked screen. */
const notices: { readonly [K in WaitingKind]: string } = {
  answer: "An assistant is waiting for your approval to receive an answer.",
  connection: "An assistant is asking to connect to your library.",
  device: "A device is asking to use your library.",
  join: "A device is asking to use your library.",
  watchRequest: "An assistant is asking to watch for something in your library.",
  watchChange: "An assistant is asking to change what one of its watches does.",
};
const PREFIX = "omnesis.approval.";
const kinds = Object.keys(notices) as WaitingKind[];

/**
 * Tells the owner about requests as they arrive, with or without a window, and takes each
 * notification away once its request stops waiting, whichever device answered it.
 */
export class ApprovalNotices {
  readonly #app: App;
  readonly #disposers: (() => void)[];
  #approvals: Approvals | undefined;
  /** Requests already known, by key: each is told once. */
  #known = new Set<string>();
  readonly #posted = new Set<string>();
  /** What waited when a list was first read has waited before, so it is not news. */
  #read = new Set<WaitingKind>();
  /** The request a notification asks to open, until its list is known. */
  #opening: string | undefined;
  /** A sign-in whose page opened by itself: its notification stays for an owner looking elsewhere. */
  #offered: string | undefined;
  #focused: boolean;

  constructor(app: App) {
    this.#app = app;
    this.#focused = app.hello.hidden !== true;
    const { runtime } = app;
    const refresh = (): void => void this.#approvals?.refresh();
    this.#disposers = [
      app.session.subscribe(() => this.#follow()),
      app.nav.subscribe(() => this.#answering()),
      runtime.on("focus", (focused) => void (this.#focused = focused)),
      runtime.on("resume", refresh),
      runtime.on("network", (available) => available && refresh()),
      runtime.on("notification", (id) => {
        if (!id.startsWith(PREFIX)) return;
        this.#opening = id.slice(PREFIX.length);
        app.run(app.call("presentWindow", {}));
        refresh();
        this.#open();
      }),
    ];
    this.#follow();
  }

  dispose(): void {
    for (const dispose of this.#disposers) dispose();
  }

  #follow(): void {
    const approvals = this.#app.session.library?.approvals;
    if (approvals !== this.#approvals) {
      this.#approvals = approvals;
      this.#known = new Set();
      this.#read = new Set();
      for (const key of [...this.#posted]) this.#withdraw(key);
    }
    if (!approvals) return;
    const { waiting } = approvals;
    const keys = new Set(waiting.map(({ key }) => key));
    for (const key of [...this.#posted]) if (!keys.has(key)) this.#withdraw(key);
    const fresh = waiting.filter((item) => this.#read.has(item.kind) && !this.#known.has(item.key));
    for (const key of keys) this.#known.add(key);
    for (const kind of kinds) if (approvals.hasRead(kind)) this.#read.add(kind);
    for (const item of fresh) this.#tell(item);
    this.#open();
  }

  #tell(item: Waiting): void {
    const app = this.#app;
    // The window in front shows what arrived by itself. An assistant that waits for an answer or a
    // sign-in is the exception: its owner is usually looking at the assistant.
    const waits = item.kind === "answer" || item.kind === "connection";
    if (this.#focused && !waits) {
      app.run(app.call("announce", { text: notices[item.kind] }));
      return;
    }
    this.#posted.add(item.key);
    app.run(
      app.call("notify", {
        notification: {
          id: PREFIX + item.key,
          title: notices[item.kind],
          urgent: waits,
        },
      }),
    );
    // The owner started this sign-in a moment ago, so its page opens unless another is in use.
    const free = app.nav.overlays().length === 0 && !(app.nav.top instanceof RequestScreen);
    if (item.kind === "connection" && this.#focused && free) {
      this.#offered = item.key;
      openRequest(app, item);
    }
  }

  /** A request the owner opened needs its notification no longer. */
  #answering(): void {
    const { top } = this.#app.nav;
    if (!(top instanceof RequestScreen)) return;
    const { key } = top.item;
    if (this.#posted.has(key) && key !== this.#offered) this.#withdraw(key);
  }

  #withdraw(key: string): void {
    this.#posted.delete(key);
    const app = this.#app;
    app.run(app.call("withdrawNotification", { id: PREFIX + key }));
  }

  #open(): void {
    const key = this.#opening;
    const kind = key?.split(":", 1)[0] as WaitingKind | undefined;
    if (!key || !kind || !this.#approvals?.hasRead(kind)) return;
    this.#opening = undefined;
    const app = this.#app;
    const { top } = app.nav;
    if (top instanceof RequestScreen && top.item.key === key) return;
    const item = this.#approvals.find(key);
    if (item) openRequest(app, item);
    else {
      app.run(app.call("toast", { text: "That request was already answered or has expired." }));
    }
  }
}

/** Whether the owner is already answering a request, or the page in front lists it. */
function isShown(app: App, item: Waiting): boolean {
  const { top, stack } = app.nav;
  if (stack.some((page) => page instanceof RequestScreen && page.item.key === item.key))
    return true;
  if (top === undefined || top instanceof RequestScreen) return false;
  return isAbout(item, (top as Partial<ShowsRequests>).showsRequests);
}

/** The strip above every page while something waits that the page in front does not show. */
export function approvalStrip(app: App): UiNode | undefined {
  const approvals = app.session.library?.approvals;
  if (!approvals) return undefined;
  const waiting = approvals.waiting.filter((item) => !isShown(app, item));
  const [first] = waiting;
  if (!first) return undefined;
  const single = waiting.length === 1;
  return ui.statusCard({
    key: "approval-strip",
    name: "approval-strip",
    kind: "attention",
    title: single
      ? notices[first.kind]
      : `${app.formats.number(waiting.length)} requests are waiting for your approval.`,
    actions: ui.button({
      name: "approval-strip-review",
      title: "Review",
      style: "suggested",
      onActivate: () => (single ? openRequest(app, first) : app.nav.push(new ApprovalsScreen(app))),
    }),
  });
}
