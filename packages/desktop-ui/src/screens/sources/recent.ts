// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isAbort, pathPart, query } from "../../library/api.js";
import { Model } from "../../runtime/model.js";
import { ui, type Children } from "../../runtime/element.js";
import { openDocument } from "../links.js";
import type { App } from "../../app/app.js";

const REFRESH_MS = 15_000;
const FEW = 5;
const MANY = 50;

const recent = z.object({
  documents: z.array(
    z.looseObject({
      id: z.string(),
      title: z.string().nullish(),
      contentPreview: z.string().nullish(),
      sourceCreatedAt: z.string().nullish(),
    }),
  ),
});

/** The newest items of a source, following along while it collects. */
export class RecentItems extends Model {
  readonly #app: App;
  readonly #sourceId: string;
  #items: z.infer<typeof recent>["documents"] | undefined;
  #all = false;

  constructor(app: App, sourceId: string) {
    super();
    this.#app = app;
    this.#sourceId = sourceId;
    this.every(REFRESH_MS, () => this.#read());
  }

  /** Nothing at all until something is known, and for a source that keeps no documents. */
  render(): Children {
    const items = this.#items;
    if (!items?.length) return null;
    const shown = this.#all ? items : items.slice(0, FEW);
    return ui.group(
      {
        title: "Recently collected",
        actions:
          !this.#all &&
          items.length > FEW &&
          ui.button({
            name: "source-recent-more",
            title: "Show more",
            style: "link",
            onActivate: () => {
              this.#all = true;
              this.changed();
              void this.#read();
            },
          }),
      },
      shown.map((item) =>
        ui.row({
          name: `source-recent-${item.id}`,
          title: item.title?.trim() || "Untitled",
          subtitle: item.contentPreview?.trim() || undefined,
          maxLines: 1,
          value: item.sourceCreatedAt
            ? this.#app.formats.relative(item.sourceCreatedAt)
            : undefined,
          onActivate: () => openDocument(this.#app, item.id),
        }),
      ),
    );
  }

  async #read(): Promise<void> {
    try {
      const { documents } = await this.#app.library.api.json(
        "GET",
        `/documents/recent/${pathPart(this.#sourceId)}${query({ limit: this.#all ? MANY : FEW + 1 })}`,
        recent,
      );
      if (this.disposed) return;
      this.#items = documents;
      this.changed();
    } catch (error) {
      if (isAbort(error)) return;
      // The items already shown stay; the next read follows on its own.
    }
  }
}
