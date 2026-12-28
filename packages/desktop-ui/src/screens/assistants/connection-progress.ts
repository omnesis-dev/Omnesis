// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isAbort } from "../../library/api.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { Model } from "../../runtime/model.js";
import { readAccess, type Connection } from "./access.js";
import type { App } from "../../app/app.js";
import type { AgentKind } from "./agents.js";

const CHECK_MS = 3_000;
/** Checks that failed one after another, after which the page stops implying that it will know. */
const LOST_AFTER = 2;

interface Approved {
  readonly kind: AgentKind;
  /** The connection the sign-in took over, when it did. */
  readonly connectionId: string | undefined;
  /** The connections there were before, among which a new one is not. */
  readonly known: ReadonlySet<string>;
}

/** Follows one approved assistant until it has signed in and asked for something. */
export class ConnectionProgress extends Model {
  readonly #approved: Approved;
  readonly #app: App;
  readonly #since = Date.now();
  #connection: Connection | undefined;
  #failures = 0;

  constructor(app: App, approved: Approved) {
    super();
    this.#app = app;
    this.#approved = approved;
    this.every(CHECK_MS, async () => {
      if (this.#reached) return;
      try {
        const { connections } = await readAccess(app.library.api);
        if (this.disposed) return;
        const { connectionId, known } = approved;
        this.#connection = connections.find(({ id }) =>
          connectionId === undefined ? !known.has(id) : id === connectionId,
        );
        this.#failures = 0;
      } catch (error) {
        if (isAbort(error) || this.disposed) return;
        this.#failures++;
      }
      this.changed();
    });
  }

  get #signedIn(): boolean {
    const { connectionId } = this.#approved;
    return (
      this.#connection?.signIns.some(
        (signIn) =>
          signIn.status === "active" &&
          (connectionId === undefined || (signIn.createdAt ?? 0) >= this.#since - 60_000),
      ) ?? false
    );
  }

  get #reached(): boolean {
    return this.#signedIn && (this.#connection?.lastUsedAt ?? 0) >= this.#since;
  }

  /** An older library lists a sign-in without saying how far it is. */
  get #unconfirmed(): boolean {
    return (
      this.#failures >= LOST_AFTER ||
      (this.#connection?.signIns.some(({ status }) => status == null) ?? false)
    );
  }

  render(): UiNode {
    const chatgpt = this.#approved.kind === "chatgpt";
    const ask = chatgpt
      ? "In your personal plugins, choose + on Omnesis, then start a new chat and mention @Omnesis."
      : "Start a new conversation there and ask it to use Omnesis.";
    const state = this.#reached
      ? {
          kind: "ready" as const,
          title: "Connected",
          message: `It last reached your library ${this.#app.formats.dateTime(this.#connection!.lastUsedAt!)}. This confirms a connection, not an answer or that the assistant is online.`,
        }
      : this.#signedIn
        ? { kind: "ready" as const, title: "Connected", message: ask }
        : this.#unconfirmed
          ? {
              kind: "info" as const,
              title: "Permission saved",
              message: `Omnesis could not confirm whether the assistant signed in. Finish in its sign-in window if it is still open. ${ask}`,
            }
          : {
              kind: "working" as const,
              title: "Permission saved. Finish signing in from your assistant.",
              message: `Return to its sign-in window. ${ask}`,
            };
    return ui.statusCard({
      name: "assistant-connection-status",
      ...state,
      actions:
        chatgpt &&
        !this.#reached &&
        ui.button({
          name: "assistant-personal-plugins-link",
          title: "Open My ChatGPT Plugins",
          symbol: "external",
          onActivate: () =>
            this.#app.run(
              this.#app.call("openUrl", { url: "https://chatgpt.com/plugins?view=personal" }),
            ),
        }),
    });
  }
}
