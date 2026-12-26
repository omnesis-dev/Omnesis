// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isAbort } from "../../library/api.js";
import { ui, type Children } from "../../runtime/element.js";
import { Model } from "../../runtime/model.js";
import { readAccess, type Connection } from "./access.js";
import type { App } from "../../app/app.js";
import type { AgentKind } from "./agents.js";

const CHECK_MS = 3_000;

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
        this.changed();
      } catch (error) {
        // The steps shown stay true; the next check asks again.
        if (isAbort(error)) return;
      }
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

  render(): Children {
    const signedIn = this.#signedIn;
    const reached = this.#reached;
    const chatgpt = this.#approved.kind === "chatgpt";
    return [
      ui.steps({
        name: "assistant-connection-status",
        items: [
          { id: "permission", title: "Permission saved", state: "done" },
          {
            id: "sign-in",
            title: signedIn ? "The assistant signed in" : "Finish signing in from your assistant",
            detail: signedIn ? undefined : "Return to its sign-in window.",
            state: signedIn ? "done" : "active",
          },
          {
            id: "use",
            title: reached ? "It reached your library" : "Ask it something",
            detail: reached
              ? `Last reached it ${this.#app.formats.dateTime(this.#connection!.lastUsedAt!)}. This confirms a connection, not an answer or that the assistant is online.`
              : chatgpt
                ? "In your personal plugins, choose + on Omnesis, then start a new chat and mention @Omnesis."
                : "Start a new conversation there and ask it to use Omnesis.",
            state: reached ? "done" : signedIn ? "active" : "pending",
          },
        ],
      }),
      chatgpt &&
        !reached &&
        ui.button({
          name: "assistant-personal-plugins-link",
          title: "Open My ChatGPT Plugins",
          symbol: "external",
          style: "link",
          onActivate: () =>
            this.#app.run(
              this.#app.call("openUrl", { url: "https://chatgpt.com/plugins?view=personal" }),
            ),
        }),
    ];
  }
}
