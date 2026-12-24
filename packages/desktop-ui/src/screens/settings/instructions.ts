// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { isRefusal } from "../../app/plain-failure.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { unavailable, Work } from "./shared.js";
import type { App } from "../../app/app.js";

const PATH = "/admin/instructions";
const instructions = z.looseObject({
  content: z.string(),
  updatedAt: z.number().nullable(),
  problem: z.string().nullish(),
  maxBytes: z.number(),
});
type Instructions = z.infer<typeof instructions>;

/** What Omnesis reads before every answer. */
export class InstructionsScreen extends Screen {
  readonly #app: App;
  readonly #work = this.adopt(new Work());
  #saved: Instructions | undefined;
  #text = "";
  #unreadable = false;
  #conflict = false;
  #done = false;

  constructor(app: App) {
    super();
    this.#app = app;
    void this.#load();
  }

  async #load(): Promise<void> {
    this.#unreadable = false;
    this.changed();
    try {
      const saved = await this.#app.library.api.json("GET", PATH, instructions);
      if (this.disposed) return;
      this.#saved = saved;
      this.#text = saved.content;
    } catch {
      if (this.disposed) return;
      this.#unreadable = true;
    }
    this.changed();
  }

  render(): UiNode {
    const saved = this.#saved;
    const size = Buffer.byteLength(this.#text);
    const tooLong = saved !== undefined && size > saved.maxBytes;
    const changed = saved !== undefined && this.#text !== saved.content;
    const { formats } = this.#app;
    return ui.page(
      {
        title: "Standing instructions",
        subtitle:
          "Omnesis reads these before every answer. Write in plain sentences, for example “I live in Lisbon” or “Keep answers short”.",
        width: "reading",
        footer:
          saved &&
          ui.stack(
            { direction: "horizontal", justify: "end", align: "center", gap: "normal", wrap: true },
            this.#done &&
              !changed &&
              ui.text({
                name: "instructions-saved",
                tone: "secondary",
                text: "Saved. Omnesis uses these from the next answer.",
              }),
            ui.button({
              name: "instructions-save",
              title: "Save",
              style: "suggested",
              busy: this.#work.is("save"),
              disabled: !changed || tooLong,
              onActivate: () => void this.#save(),
            }),
          ),
      },
      this.#work.card(),
      this.#conflict &&
        unavailable(
          "instructions-conflict",
          "These instructions changed somewhere else. Your text is kept here; save again to replace them.",
        ),
      this.#unreadable &&
        ui.statusCard({
          name: "instructions-unreadable",
          kind: "attention",
          title: "Omnesis couldn’t open your standing instructions.",
          actions: ui.button({
            name: "instructions-retry",
            title: "Try Again",
            onActivate: () => void this.#load(),
          }),
        }),
      saved
        ? ui.textRow({
            name: "instructions-editor",
            label: "Instructions",
            input: "multiline",
            value: this.#text,
            ...(tooLong
              ? {
                  error: `This is too long. Shorten it by about ${formats.number(size - saved.maxBytes)} characters.`,
                }
              : {}),
            onChange: (value) => {
              this.#text = value;
              this.#done = false;
              this.changed();
            },
          })
        : !this.#unreadable && ui.skeleton({ shape: "text", count: 6 }),
    );
  }

  async #save(): Promise<void> {
    const saved = this.#saved!;
    const content = this.#text;
    const { api } = this.#app.library;
    const expectedUpdatedAt = saved.updatedAt;
    this.#conflict = false;
    this.#done = await this.#work.run(
      "save",
      "Omnesis couldn’t save your instructions. Try again.",
      async () => {
        const empty = content.trim() === "";
        try {
          this.#saved = await (empty
            ? api
                .send("DELETE", PATH, { body: { expectedUpdatedAt } })
                .then(() => ({ ...saved, content: "", updatedAt: null }))
            : api.json("PUT", PATH, instructions, { body: { content, expectedUpdatedAt } }));
          if (empty && this.#text === content) this.#text = "";
        } catch (error) {
          if (!isRefusal(error, 409)) throw error;
          // Saving again replaces the newer text, now that the owner knows about it.
          this.#saved = await api.json("GET", PATH, instructions);
          this.#conflict = true;
        }
      },
    );
    if (this.#conflict) this.#done = false;
    this.changed();
  }
}
