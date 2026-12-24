// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { withPasskey } from "../../library/step-up.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { passkeyPrompt } from "../passkey.js";
import { Trouble } from "./shared.js";
import { watchPath, type WatchHook } from "./watches.js";
import type { App } from "../../app/app.js";

type Format = "signed" | "claude_task";

interface Destination {
  readonly watchId: string;
  readonly hook: WatchHook | undefined;
  /** The connection that keeps the watch. */
  readonly grantId: string;
  readonly connections: readonly { readonly grantId: string; readonly name: string }[];
  readonly saved: () => void;
}

/** Sends one watch's matches to an address of the owner's instead of the assistant that asked. */
export class WatchDestinationScreen extends Screen {
  readonly #trouble = this.adopt(new Trouble("watch-destination-failure"));
  #format: Format;
  #url: string;
  #token = "";
  #ask: string;
  #saving = false;
  /** Shown once: the library never gives it again. */
  #secret: string | undefined;

  constructor(
    private readonly app: App,
    private readonly from: Destination,
  ) {
    super();
    this.#format = from.hook?.format === "claude_task" ? "claude_task" : "signed";
    this.#url = from.hook?.url ?? "";
    this.#ask = from.hook?.askGrantId ?? from.grantId;
  }

  get #ready(): boolean {
    return this.#url.trim() !== "" && (this.#format === "signed" || this.#token.trim() !== "");
  }

  async #save(): Promise<void> {
    if (this.#saving || !this.#ready) return;
    const { app } = this;
    const { owner, api } = app.library;
    const url = this.#url.trim();
    const change = {
      method: "PUT",
      path: `${watchPath(this.from.watchId)}/hook`,
      body:
        this.#format === "signed"
          ? { format: "signed", url }
          : { format: "claude_task", url, token: this.#token.trim(), askGrantId: this.#ask },
    };
    this.#saving = true;
    this.#trouble.clear();
    this.changed();
    try {
      const { secret } = await withPasskey(api, change, passkeyPrompt(app), (headers) =>
        owner.json(change.method, change.path, z.looseObject({ secret: z.string().nullish() }), {
          body: change.body,
          headers,
        }),
      );
      this.from.saved();
      this.#token = "";
      if (secret) this.#secret = secret;
      else app.nav.leave(this);
    } catch (error) {
      if (!this.disposed) this.#trouble.show(error, "This destination could not be saved.");
    } finally {
      this.#saving = false;
      if (!this.disposed) this.changed();
    }
  }

  #set(work: () => void): void {
    work();
    this.changed();
  }

  render(): UiNode {
    const { app } = this;
    const close = (): void => app.nav.leave(this);
    const secret = this.#secret;
    if (secret !== undefined) {
      return ui.dialog(
        {
          name: "watch-destination",
          title: "Give this secret to the receiver now",
          subtitle: "It checks each match with it. Omnesis does not show it again.",
          size: "medium",
          onClose: close,
          actions: ui.button({
            name: "watch-destination-done",
            title: "Done",
            style: "suggested",
            onActivate: close,
          }),
        },
        ui.code({
          name: "watch-destination-secret",
          label: "Signing secret",
          text: secret,
          wrap: true,
          copyable: true,
          onCopy: () => app.run(app.call("copyText", { text: secret, sensitive: true })),
        }),
      );
    }
    const task = this.#format === "claude_task";
    return ui.dialog(
      {
        name: "watch-destination",
        title: "Send matches somewhere else",
        subtitle: "Matches then go only there, no longer to the assistant that asked.",
        size: "medium",
        onClose: close,
        actions: [
          ui.button({ name: "watch-destination-cancel", title: "Cancel", onActivate: close }),
          ui.button({
            name: "watch-destination-save",
            title: "Save",
            style: "suggested",
            isDefault: true,
            busy: this.#saving,
            disabled: !this.#ready,
            onActivate: () => void this.#save(),
          }),
        ],
      },
      this.#trouble.render(),
      ui.radioGroup({
        name: "watch-destination-format",
        label: "Send matches to",
        value: this.#format,
        disabled: this.#saving,
        options: [
          {
            value: "signed",
            title: "A signed webhook",
            detail: "Any address of yours. A private one may use plain http.",
          },
          {
            value: "claude_task",
            title: "A Claude scheduled task",
            detail: "The task learns what the watch saw by asking Omnesis.",
          },
        ],
        onChange: (value) => this.#set(() => (this.#format = value as Format)),
      }),
      ui.textRow({
        name: "watch-destination-url",
        label: task ? "API trigger address" : "Address",
        input: "url",
        value: this.#url,
        disabled: this.#saving,
        onChange: (value) => this.#set(() => (this.#url = value)),
      }),
      task && [
        ui.textRow({
          name: "watch-destination-token",
          label: "API token",
          input: "secret",
          value: this.#token,
          disabled: this.#saving,
          onChange: (value) => this.#set(() => (this.#token = value)),
        }),
        ui.selectRow({
          name: "watch-destination-ask",
          title: "It asks Omnesis through",
          value: this.#ask,
          disabled: this.#saving,
          options: this.from.connections.map(({ grantId, name }) => ({
            value: grantId,
            title: name,
          })),
          onChange: (value) => this.#set(() => (this.#ask = value)),
        }),
      ],
    );
  }
}
