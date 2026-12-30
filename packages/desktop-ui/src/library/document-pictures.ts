// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Model } from "../runtime/model.js";
import { ui, type Children } from "../runtime/element.js";
import { isAbort } from "./api.js";
import { pictureCaption, smallCaptionNote, type PictureCaption } from "./picture-caption.js";
import { previewRef, RowPictures, type PreviewRef } from "./pictures.js";
import type { App } from "../app/app.js";
import type { Icon } from "../protocol/shapes.js";

/** The most documents the library describes at once. */
const AT_ONCE = 100;

/** How tall a picture is under an item of a timeline that is not about pictures. */
export const TIMELINE_PICTURE = 72;

const summaries = z.looseObject({
  docs: z.record(z.string(), z.looseObject({ preview: previewRef.nullish() })),
});
const described = z.looseObject({
  docs: z.record(z.string(), z.looseObject({ caption: pictureCaption.nullish() })),
});

/**
 * The small pictures of documents a page only names: what an answer cites, a watch found or an
 * assistant asked for arrives as an identifier and a title. A page says which documents it shows
 * with `load`, and draws each with `icon` or `draw`. One without a picture keeps its icon, and so
 * does every one while Image Understanding is off.
 */
export class DocumentPictures extends Model {
  readonly #app: App;
  readonly #pictures: RowPictures;
  readonly #descriptions: boolean;
  readonly #named = new Set<string>();
  readonly #asked = new Set<string>();
  readonly #previews = new Map<string, PreviewRef>();
  readonly #captions = new Map<string, PictureCaption>();
  readonly #closed = new AbortController();

  /** `descriptions`: also read what a model wrote about each picture, for `draw`. */
  constructor(app: App, { descriptions = false } = {}) {
    super();
    this.#app = app;
    this.#descriptions = descriptions;
    this.#pictures = this.adopt(new RowPictures(app));
    this.own(() => this.#closed.abort());
    this.own(app.library.followImageUnderstanding(() => void this.load([...this.#named])));
  }

  /**
   * Looks up the documents not seen before. Settles once it is known which have a picture, so a
   * list that waits for it keeps its height while the pictures themselves arrive.
   */
  async load(documentIds: readonly string[]): Promise<void> {
    for (const id of documentIds) this.#named.add(id);
    if (!this.#app.library.imageUnderstanding) return;
    const fresh = [...new Set(documentIds)].filter((id) => !this.#asked.has(id));
    for (const id of fresh) this.#asked.add(id);
    const requests: Promise<void>[] = [];
    for (let start = 0; start < fresh.length; start += AT_ONCE) {
      requests.push(this.#read(fresh.slice(start, start + AT_ONCE)));
    }
    await Promise.all(requests);
  }

  /** The picture in the place of the icon of a row, once it is there. */
  icon(documentId: string, otherwise: Icon): Icon {
    return this.#pictures.icon(this.#previews.get(documentId), otherwise);
  }

  /** The picture of a document below its title, with its description. */
  draw(documentId: string, title: string, maxHeight = 140): Children {
    if (!this.#app.library.imageUnderstanding) return undefined;
    const preview = this.#previews.get(documentId);
    if (!preview || this.#pictures.failed(preview)) return undefined;
    return [
      ui.image({
        key: "picture",
        asset: this.#pictures.asset(preview),
        description: `Preview of ${title}`,
        ...(preview.width && preview.height ? { aspectRatio: preview.width / preview.height } : {}),
        maxHeight,
        rounded: true,
      }),
      smallCaptionNote(this.#captions.get(documentId)),
    ];
  }

  async #read(ids: readonly string[]): Promise<void> {
    try {
      const { docs } = await this.#bulk({ ids, summary: true }, summaries);
      if (this.disposed) return;
      const found = Object.entries(docs).flatMap(([id, { preview }]) =>
        preview ? [[id, preview] as const] : [],
      );
      if (found.length === 0) return;
      for (const [id, preview] of found) this.#previews.set(id, preview);
      this.#pictures.load(found.map(([, preview]) => preview));
      this.changed();
      if (this.#descriptions) void this.#describe(found.map(([id]) => id));
    } catch (error) {
      // The page reads well without pictures, and the next look asks for these again.
      if (!isAbort(error)) for (const id of ids) this.#asked.delete(id);
    }
  }

  /** A description comes with the whole text of its document, so only pictures are asked about. */
  async #describe(ids: readonly string[]): Promise<void> {
    try {
      const { docs } = await this.#bulk({ ids }, described);
      if (this.disposed) return;
      for (const [id, { caption }] of Object.entries(docs)) {
        if (caption) this.#captions.set(id, caption);
      }
      if (this.#captions.size > 0) this.changed();
    } catch {
      // The pictures show without their descriptions.
    }
  }

  #bulk<T>(body: object, schema: z.ZodType<T>): Promise<T> {
    return this.#app.library.api.json("POST", "/documents/bulk", schema, {
      body,
      signal: this.#closed.signal,
    });
  }
}
