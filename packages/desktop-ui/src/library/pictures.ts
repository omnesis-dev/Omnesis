// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { ui, type UiNode } from "../runtime/element.js";
import { Model } from "../runtime/model.js";
import { isAbort } from "./api.js";
import type { App } from "../app/app.js";
import type { Icon } from "../protocol/shapes.js";

export const previewRef = z.looseObject({
  url: z.string(),
  width: z.number().nullish(),
  height: z.number().nullish(),
  capturedAt: z.string().nullish(),
});
export type PreviewRef = z.infer<typeof previewRef>;

const PREVIEW_PATH = /^\/documents\/[A-Za-z0-9_-]+\/preview$/;
const MAX_PREVIEW_BYTES = 8 * 1024 * 1024;
const AT_ONCE = 4;

const identifier = (preview: PreviewRef): string =>
  `preview:${preview.url}:${preview.capturedAt ?? ""}`;

/** Loads the pictures a page shows, a few at a time, and sends each to the application once. */
export class Pictures extends Model {
  readonly #app: App;
  readonly #waiting: PreviewRef[] = [];
  readonly #asked = new Set<string>();
  readonly #failed = new Set<string>();
  readonly #closed = new AbortController();
  #running = 0;

  constructor(app: App) {
    super();
    this.#app = app;
    this.own(() => this.#closed.abort());
  }

  load(previews: readonly (PreviewRef | null | undefined)[]): void {
    for (const preview of previews) {
      if (!preview) continue;
      const id = identifier(preview);
      if (this.#app.runtime.hasAsset(id) || this.#asked.has(id) || this.#failed.has(id)) continue;
      if (!PREVIEW_PATH.test(preview.url)) {
        this.#failed.add(id);
        continue;
      }
      this.#asked.add(id);
      this.#waiting.push(preview);
    }
    while (this.#running < AT_ONCE && this.#waiting.length > 0) void this.#work();
  }

  /** Undefined while the picture loads. */
  asset(preview: PreviewRef): string | undefined {
    const id = identifier(preview);
    return this.#app.runtime.hasAsset(id) ? id : undefined;
  }

  failed(preview: PreviewRef): boolean {
    return this.#failed.has(identifier(preview));
  }

  /** The picture in the place of a row's icon, once it is there, so the row keeps its height. */
  icon(preview: PreviewRef | null | undefined, otherwise: Icon): Icon {
    const asset = preview ? this.asset(preview) : undefined;
    return asset === undefined ? otherwise : { asset, symbol: otherwise.symbol ?? "image" };
  }

  /**
   * The picture at the end of an item's row. Undefined for an item without one and until the
   * picture is there: a row says nothing of one that is missing.
   */
  thumbnail(
    preview: PreviewRef | null | undefined,
    title: string | null | undefined,
    maxHeight = 40,
  ): UiNode | undefined {
    const asset = preview && this.asset(preview);
    if (!asset) return undefined;
    return ui.image({
      asset,
      description: `Preview of ${title?.trim() || "this item"}`,
      aspectRatio: 4 / 3,
      maxHeight,
      rounded: true,
    });
  }

  /** The same place, with the picture in its own shape. */
  whole(
    preview: PreviewRef | null | undefined,
    description: string,
    maxHeight: number,
  ): UiNode | undefined {
    const asset = preview && this.asset(preview);
    if (!asset) return undefined;
    return ui.image({
      asset,
      description,
      ...(preview.width && preview.height ? { aspectRatio: preview.width / preview.height } : {}),
      maxHeight,
      rounded: true,
    });
  }

  async #work(): Promise<void> {
    this.#running++;
    for (let next = this.#waiting.shift(); next && !this.disposed; next = this.#waiting.shift()) {
      try {
        const { mime, data } = await this.#app.library.api.file(next.url, {
          signal: this.#closed.signal,
          maxBytes: MAX_PREVIEW_BYTES,
        });
        if (this.disposed) return;
        if (mime.startsWith("image/")) this.#app.runtime.picture(mime, data, identifier(next));
        else this.#failed.add(identifier(next));
      } catch (error) {
        if (isAbort(error) || this.disposed) return;
        this.#failed.add(identifier(next));
      } finally {
        this.#asked.delete(identifier(next));
      }
      this.changed();
    }
    this.#running--;
  }
}

/**
 * Pictures beside rows that name a document, which are part of Image Understanding. While the owner
 * has it off, none is fetched and every row looks as it does without one.
 */
export class RowPictures extends Pictures {
  readonly #app: App;
  readonly #named = new Map<string, PreviewRef>();

  constructor(app: App) {
    super(app);
    this.#app = app;
    this.own(
      app.library.followImageUnderstanding((on) => {
        if (on) super.load([...this.#named.values()]);
        this.changed();
      }),
    );
  }

  override load(previews: readonly (PreviewRef | null | undefined)[]): void {
    for (const preview of previews) if (preview) this.#named.set(identifier(preview), preview);
    if (this.#app.library.imageUnderstanding) super.load(previews);
  }

  override icon(preview: PreviewRef | null | undefined, otherwise: Icon): Icon {
    return this.#app.library.imageUnderstanding ? super.icon(preview, otherwise) : otherwise;
  }

  override thumbnail(
    ...picture: Parameters<Pictures["thumbnail"]>
  ): ReturnType<Pictures["thumbnail"]> {
    return this.#app.library.imageUnderstanding ? super.thumbnail(...picture) : undefined;
  }
}
