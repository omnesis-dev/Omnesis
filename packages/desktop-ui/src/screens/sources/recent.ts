// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isAbort, pathPart, query } from "../../library/api.js";
import { Pictures, previewRef } from "../../library/pictures.js";
import { Model } from "../../runtime/model.js";
import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { openDocument } from "../links.js";
import { attachment } from "../library/document-content.js";
import { fileSymbol } from "../library/document-facts.js";
import { itemTitle } from "../library/item-title.js";
import { accountLabel, sourceIcon, sourceName } from "./identity.js";
import type { App } from "../../app/app.js";
import type { SourceRow } from "../../library/library.js";

const REFRESH_MS = 15_000;
const FEW = 5;
const MANY = 50;
/** The most tiles an item's files have in its row. With more files, the last one leads to the rest. */
const TILES = 6;
const REST = "rest";

const recent = z.object({
  // Absent for a source that keeps no documents.
  documents: z
    .array(
      z.looseObject({
        id: z.string(),
        title: z.string().nullish(),
        sourceCreatedAt: z.string().nullish(),
        sourceUpdatedAt: z.string().nullish(),
        preview: previewRef.nullish().catch(undefined),
        // Only from a library that lists an item's files with it.
        latestAt: z.string().nullish(),
        attachments: z.array(attachment).default([]).catch([]),
        attachmentCount: z.number().nullish(),
      }),
    )
    .default([]),
});

type RecentItem = z.infer<typeof recent>["documents"][number];

/** The later of two times. An item was last added to when its newest file arrived. */
function latest(
  first: string | null | undefined,
  second: string | null | undefined,
): string | undefined {
  if (!first || !second) return first || second || undefined;
  return Date.parse(second) > Date.parse(first) ? second : first;
}

/** The newest items of a source, following along while it collects. */
export class RecentItems extends Model {
  readonly #app: App;
  readonly #sourceId: string;
  readonly #pictures: Pictures;
  #failed = false;
  #items: RecentItem[] | undefined;
  #all = false;
  #reads = 0;

  constructor(app: App, sourceId: string) {
    super();
    this.#app = app;
    this.#sourceId = sourceId;
    this.#pictures = this.adopt(new Pictures(app));
    this.own(app.library.followImageUnderstanding(() => this.changed()));
    this.every(REFRESH_MS, () => this.#read());
  }

  /** Undefined until they are first read. */
  get count(): number | undefined {
    return this.#items?.length;
  }

  /** They could not be read yet. Omnesis keeps trying. */
  get failed(): boolean {
    return this.#failed;
  }

  showAll(): void {
    if (this.#all) return;
    this.#all = true;
    this.changed();
    void this.#read();
  }

  /** Nothing at all until something is known, and for a source that keeps no documents. */
  render(title?: string): Children {
    const items = this.#items;
    if (!items?.length) return null;
    const shown = this.#all ? items : items.slice(0, FEW);
    return ui.group(
      {
        title,
        actions:
          !this.#all &&
          items.length > FEW &&
          ui.button({
            name: "source-recent-more",
            title: "Show More",
            style: "link",
            onActivate: () => this.showAll(),
          }),
      },
      shown.map((item) => {
        const { preview } = item;
        const changed = latest(item.sourceUpdatedAt ?? item.sourceCreatedAt, item.latestAt);
        return ui.row(
          {
            name: `source-recent-${item.id}`,
            title: itemTitle(item.title),
            subtitle: changed ? this.#app.formats.relative(changed) : undefined,
            onActivate: () => openDocument(this.#app, item.id, item),
            trailing: this.#app.library.imageUnderstanding
              ? this.#pictures.thumbnail(preview, item.title)
              : this.#pictures.whole(preview, "", 40),
          },
          this.#files(item),
        );
      }),
    );
  }

  #files(item: RecentItem): Children {
    const count = Math.max(item.attachmentCount ?? 0, item.attachments.length);
    if (count === 0) return null;
    const files = item.attachments.slice(0, count > TILES ? TILES - 1 : TILES);
    const rest = count - files.length;
    return ui.thumbnails({
      name: `source-recent-files-${item.id}`,
      label: "Attachments",
      items: [
        ...files.map(({ id, title, preview, mimeType }) => ({
          id,
          title: itemTitle(title, "Untitled attachment"),
          asset: preview ? this.#pictures.asset(preview) : undefined,
          symbol: fileSymbol(mimeType),
        })),
        ...(rest > 0
          ? [
              {
                id: REST,
                title: rest === 1 ? "1 more attachment" : `${rest} more attachments`,
                more: `+${rest}`,
              },
            ]
          : []),
      ],
      onSelect: (id) => {
        const file = files.find((each) => each.id === id);
        if (file) openDocument(this.#app, file.id, file);
        else openDocument(this.#app, item.id, item);
      },
    });
  }

  async #read(): Promise<void> {
    const read = ++this.#reads;
    try {
      const { documents } = await this.#app.library.api.json(
        "GET",
        `/sources/${pathPart(this.#sourceId)}/recent${query({ limit: this.#all ? MANY : FEW + 1, attachments: "nested" })}`,
        recent,
      );
      // An answer to an earlier question may hold fewer items than are asked for now.
      if (this.disposed || read !== this.#reads) return;
      this.#items = documents;
      this.#pictures.load(
        documents.flatMap(({ preview, attachments }) => [
          preview,
          ...attachments.slice(0, TILES).map((file) => file.preview),
        ]),
      );
      this.#failed = false;
      this.changed();
    } catch (error) {
      if (isAbort(error) || this.disposed || read !== this.#reads) return;
      // The items already shown stay; the next read follows on its own.
      this.#failed = this.#items === undefined;
      this.changed();
    }
  }
}

/** The newest items of a source on a page of their own, for a computer that adds nothing itself. */
export class RecentItemsScreen extends Screen {
  readonly #app: App;
  readonly #source: SourceRow;
  readonly #recent: RecentItems;

  constructor(app: App, source: SourceRow) {
    super();
    this.#app = app;
    this.#source = source;
    this.#recent = this.adopt(new RecentItems(app, source.id));
    this.#recent.showAll();
  }

  render(): UiNode {
    const { count, failed } = this.#recent;
    return ui.page(
      {
        name: "source-recent",
        title: "Recent items",
        subtitle: [sourceName(this.#app, this.#source), accountLabel(this.#app, this.#source)]
          .filter(Boolean)
          .join(" · "),
        icon: sourceIcon(this.#app, this.#source),
        width: "reading",
      },
      failed
        ? ui.statusCard({
            name: "source-recent-unavailable",
            kind: "off",
            title: "Can’t reach your library right now",
            message: "Omnesis keeps trying and updates this page when it’s back.",
          })
        : count === undefined
          ? ui.skeleton({ shape: "rows", count: 4 })
          : count === 0
            ? ui.empty({
                name: "source-recent-empty",
                symbol: "source",
                title: "Nothing collected yet",
                message: "Items appear here as soon as Omnesis collects them.",
              })
            : this.#recent.render(),
    );
  }
}
