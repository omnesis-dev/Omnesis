// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import {
  NoLongerWaiting,
  type Waiting,
  type WaitingFor,
  type WaitingKind,
} from "../../library/approvals.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { Trouble } from "./shared.js";
import type { App } from "../../app/app.js";

type RequestOf<K extends WaitingKind> = Extract<Waiting, { readonly kind: K }>["request"];
const requestOf = <K extends WaitingKind>(item: WaitingFor<K>): RequestOf<K> =>
  (item as unknown as { readonly request: RequestOf<K> }).request;

/** The page that decides one request. The strip above other pages leaves its request out. */
export abstract class RequestScreen<K extends WaitingKind = WaitingKind> extends Screen {
  protected readonly trouble = this.adopt(new Trouble("decision-failure"));
  /** The request as it is shown, which a decision is bound to. */
  protected request: RequestOf<K>;
  #deciding: "approve" | "deny" | undefined;
  #done = false;

  constructor(
    protected readonly app: App,
    /** The request as it was when the page opened. */
    readonly item: WaitingFor<K>,
  ) {
    super();
    this.request = requestOf(item);
    // The time left is drawn in minutes.
    this.every(20_000, () => Promise.resolve(this.changed()));
    this.own(app.library.approvals.subscribe(() => this.changed()));
  }

  protected get deciding(): boolean {
    return this.#deciding !== undefined;
  }

  /** The request left the list: it was answered on another device, or its time ran out. */
  protected get gone(): boolean {
    const { approvals } = this.app.library;
    const { kind, key } = this.item;
    return !this.#done && !this.deciding && approvals.hasRead(kind) && !approvals.find(key);
  }

  protected abstract approve(): Promise<void>;
  protected abstract deny(): Promise<void>;
  protected abstract readonly fallback: { readonly approve: string; readonly deny: string };

  /** The request changed under the reader: show what it says now, to be read before deciding. */
  protected reread(): void {
    const now = this.app.library.approvals.find(this.item.key);
    if (now) this.request = requestOf(now as WaitingFor<K>);
  }

  protected async decide(answer: "approve" | "deny"): Promise<void> {
    if (this.deciding || this.gone) return;
    this.#deciding = answer;
    this.trouble.clear();
    this.changed();
    try {
      await (answer === "approve" ? this.approve() : this.deny());
      this.#done = true;
      this.finished(answer);
    } catch (error) {
      if (this.disposed) return;
      this.trouble.show(error, this.fallback[answer]);
      if (error instanceof NoLongerWaiting && error.reason === "changed") this.reread();
    } finally {
      this.#deciding = undefined;
      this.changed();
    }
  }

  protected finished(_answer: "approve" | "deny"): void {
    this.app.nav.leave(this);
  }

  /** What stands in place of the buttons once there is nothing left to decide. */
  protected answered(text = "This request was already answered or has expired."): UiNode {
    return ui.statusCard({ name: "request-gone", kind: "off", title: text });
  }

  protected buttons(
    name: string,
    titles: {
      readonly approve: string;
      readonly deny: string;
      /** Declining leaves something as it is, rather than refusing it. */
      readonly keeps?: boolean;
      /** The name of the button that approves, where it is not the page's own. */
      readonly approveName?: string;
    },
    ready = true,
  ): Children {
    if (this.gone) return this.answered();
    return ui.stack(
      { direction: "horizontal", justify: "end", gap: "normal" },
      ui.button({
        name: `${name}-${titles.keeps ? "keep" : "deny"}`,
        title: titles.deny,
        busy: this.#deciding === "deny",
        disabled: this.deciding,
        onActivate: () => void this.decide("deny"),
      }),
      ui.button({
        name: titles.approveName ?? `${name}-approve`,
        title: titles.approve,
        style: "suggested",
        busy: this.#deciding === "approve",
        disabled: this.deciding || !ready,
        onActivate: () => void this.decide("approve"),
      }),
    );
  }
}
