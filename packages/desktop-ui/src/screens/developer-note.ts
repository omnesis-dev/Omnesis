// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../app/navigator.js";
import { plainFailure } from "../app/plain-failure.js";
import { isAbort } from "../library/api.js";
import { ui, type UiNode } from "../runtime/element.js";
import type { App } from "../app/app.js";

export interface NoteTarget {
  readonly type: "document" | "person";
  readonly id: string;
  readonly label: string;
}

/** Tells the developers of Omnesis what is wrong with an item. Only offered by a developer library. */
export class DeveloperNote extends Screen {
  #note = "";
  #saving = false;
  #failure: string | undefined;

  constructor(
    private readonly app: App,
    private readonly target: NoteTarget,
  ) {
    super();
  }

  async #save(): Promise<void> {
    const note = this.#note.trim();
    if (!note || this.#saving) return;
    this.#saving = true;
    this.#failure = undefined;
    this.changed();
    const { hello } = this.app;
    try {
      await this.app.library.api.send("POST", "/dev/annotations", {
        body: {
          targetType: this.target.type,
          targetId: this.target.id,
          note,
          context: {
            platform: hello.platform,
            label: this.target.label,
            appVersion: hello.appVersion,
          },
        },
      });
      if (this.disposed) return;
      this.app.nav.leave(this);
      this.app.run(this.app.call("toast", { text: "Note saved" }));
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#saving = false;
      this.#failure = plainFailure(error, "The note could not be saved. Try again.");
      this.changed();
    }
  }

  render(): UiNode {
    const close = (): void => this.app.nav.leave(this);
    return ui.dialog(
      {
        name: "developer-note",
        title: "Flag for the developer",
        subtitle: this.target.label,
        size: "small",
        onClose: close,
        actions: [
          ui.button({ name: "developer-note-cancel", title: "Cancel", onActivate: close }),
          ui.button({
            name: "developer-note-save",
            title: "Save Note",
            style: "suggested",
            busy: this.#saving,
            disabled: this.#note.trim() === "",
            onActivate: () => void this.#save(),
          }),
        ],
      },
      ui.textRow({
        name: "developer-note-text",
        label: "What is wrong?",
        value: this.#note,
        input: "multiline",
        focus: true,
        onChange: (value) => {
          this.#note = value;
          this.changed();
        },
      }),
      this.#failure &&
        ui.statusCard({ name: "developer-note-failed", kind: "failed", title: this.#failure }),
    );
  }
}
