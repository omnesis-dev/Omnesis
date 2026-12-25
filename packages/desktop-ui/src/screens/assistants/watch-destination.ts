// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { withPasskey } from "../../library/step-up.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { passkeyPrompt } from "../passkey.js";
import { sentence, Trouble } from "./shared.js";
import { watchPath, type WatchHook } from "./watches.js";
import type { App } from "../../app/app.js";

/** `app` is the assistant that asked for the watch, which matches go to without a hook. */
type Format = "app" | "signed" | "claude_task";

interface Destination {
  readonly watchId: string;
  readonly hook: WatchHook | undefined;
  /** The connection that keeps the watch. */
  readonly grantId: string;
  /** Its name. */
  readonly keeper: string;
  readonly connections: readonly { readonly grantId: string; readonly name: string }[];
  readonly saved: () => void;
}

/** Where one watch's matches go: to the assistant that asked, or to an address of the owner's. */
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
    this.#format = !from.hook
      ? "app"
      : from.hook.format === "claude_task"
        ? "claude_task"
        : "signed";
    this.#url = from.hook?.url ?? "";
    this.#ask = from.hook?.askGrantId ?? from.grantId;
  }

  get #ready(): boolean {
    if (this.#format === "app") return this.from.hook !== undefined;
    return this.#url.trim() !== "" && (this.#format === "signed" || this.#token.trim() !== "");
  }

  async #save(): Promise<void> {
    if (this.#saving || !this.#ready) return;
    if (this.#format === "app") return this.#returnToKeeper();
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

  /** Matches go to the assistant that asked again, once the owner agreed to end the other way. */
  async #returnToKeeper(): Promise<void> {
    const { app } = this;
    const agreed = await app.nav.confirm({
      name: "watch-hook-remove-confirm",
      title: `Send matches to ${this.from.keeper} again?`,
      message: "They no longer go to the address you chose, and its secret stops working.",
      action: "Change Destination",
    });
    if (!agreed || this.disposed) return;
    this.#saving = true;
    this.#trouble.clear();
    this.changed();
    try {
      await app.library.api.send("DELETE", `${watchPath(this.from.watchId)}/hook`);
      this.from.saved();
      app.nav.leave(this);
    } catch (error) {
      if (!this.disposed) this.#trouble.show(error, "This destination could not be changed.");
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
    const toKeeper = this.#format === "app";
    const task = this.#format === "claude_task";
    return ui.dialog(
      {
        name: "watch-destination",
        title: "Where matches go",
        subtitle: toKeeper
          ? undefined
          : `Matches then go only there, no longer to ${this.from.keeper}.`,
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
            value: "app",
            title: sentence(this.from.keeper),
            detail: "The assistant that asked for this watch.",
          },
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
      !toKeeper &&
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
