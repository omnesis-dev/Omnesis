// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isAbort } from "../../library/api.js";
import { Pictures, previewRef, type PreviewRef } from "../../library/pictures.js";
import { Model } from "../../runtime/model.js";
import { ui, type UiNode } from "../../runtime/element.js";
import type { App } from "../../app/app.js";

/** The most documents the library describes at once. */
const AT_ONCE = 100;

const summaries = z.looseObject({
  docs: z.record(z.string(), z.looseObject({ preview: previewRef.nullish() })),
});

/** The small pictures of the documents a conversation cites, for those that have one. */
export class CitedPictures extends Model {
  readonly #app: App;
  readonly #pictures: Pictures;
  readonly #asked = new Set<string>();
  readonly #previews = new Map<string, PreviewRef>();
  readonly #closed = new AbortController();

  constructor(app: App) {
    super();
    this.#app = app;
    this.#pictures = this.adopt(new Pictures(app));
    this.own(() => this.#closed.abort());
  }

  /** Looks up the documents not seen before. One that has no picture is drawn without one. */
  load(documentIds: readonly string[]): void {
    const fresh = [...new Set(documentIds)].filter((id) => !this.#asked.has(id));
    for (const id of fresh) this.#asked.add(id);
    for (let start = 0; start < fresh.length; start += AT_ONCE) {
      void this.#read(fresh.slice(start, start + AT_ONCE));
    }
  }

  draw(documentId: string, title: string): UiNode | undefined {
    const preview = this.#previews.get(documentId);
    if (!preview || this.#pictures.failed(preview)) return undefined;
    return ui.image({
      key: "picture",
      asset: this.#pictures.asset(preview),
      description: `Preview of ${title}`,
      ...(preview.width && preview.height ? { aspectRatio: preview.width / preview.height } : {}),
      maxHeight: 140,
      rounded: true,
    });
  }

  async #read(ids: readonly string[]): Promise<void> {
    try {
      const { docs } = await this.#app.library.api.json("POST", "/documents/bulk", summaries, {
        body: { ids, summary: true },
        signal: this.#closed.signal,
      });
      if (this.disposed) return;
      const found = Object.entries(docs).flatMap(([id, { preview }]) =>
        preview ? [[id, preview] as const] : [],
      );
      if (found.length === 0) return;
      for (const [id, preview] of found) this.#previews.set(id, preview);
      this.#pictures.load(found.map(([, preview]) => preview));
      this.changed();
    } catch (error) {
      // The sources read well without pictures, and the next answer asks for these again.
      if (!isAbort(error)) for (const id of ids) this.#asked.delete(id);
    }
  }
}
