// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { openAddress } from "../../app/web-links.js";
import { isRefusal } from "../../app/plain-failure.js";
import { isAbort, pathPart } from "../../library/api.js";
import { previewRef, RowPictures } from "../../library/pictures.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { Model } from "../../runtime/model.js";
import { fileSymbol } from "../library/document-facts.js";
import { itemTitle } from "../library/item-title.js";
import { openDocument } from "../links.js";
import type { App } from "../../app/app.js";
import type { Formats } from "../../app/formats.js";
import type { MenuItem, Status, SymbolName } from "../../protocol/shapes.js";
import type { NoteEntry } from "./notes-model.js";

const TICK_MS = 1000;
const PENDING_MS = 3000;
const AGAIN_MS = 10_000;
const AT_ONCE = 4;

const sharedItem = z.looseObject({
  kind: z.string(),
  name: z.string(),
  status: z.string().nullish(),
  title: z.string().nullish(),
  url: z.string().nullish(),
  mimeType: z.string().nullish(),
  size: z.number().nullish(),
  documentId: z.string().nullish(),
  enrich: z.string().nullish(),
  refreshState: z.string().nullish(),
  preview: previewRef.nullish().catch(undefined),
});
export type SharedItem = z.infer<typeof sharedItem>;

const receipt = z.looseObject({ status: z.string(), items: z.array(sharedItem) });

export const cameFromShareSheet = ({ surface }: Pick<NoteEntry, "surface">): boolean =>
  surface === "ios-share" || surface === "android-share";

/** What the owner wrote with the items. The library puts these words there when they wrote nothing. */
export const hasAnnotation = (note: Pick<NoteEntry, "surface" | "text">): boolean =>
  !cameFromShareSheet(note) || !/^(?:Shared (?:item|\d+ items))?$/u.test(note.text.trim());

/** The page a shared link leads to, when a browser can open it. */
export function sharedLink({ kind, url }: SharedItem): URL | undefined {
  const target = kind === "url" && url ? URL.parse(url) : null;
  return target && ["http:", "https:"].includes(target.protocol) ? target : undefined;
}

/** What the library did with an item. Undefined once there is nothing to say. */
export function sharedProgress({ kind, status, refreshState }: SharedItem): Status | undefined {
  if (status === "pending") {
    return { kind: "working", label: kind === "url" ? "Fetching content…" : "Processing…" };
  }
  if (refreshState === "failed") {
    return { kind: "attention", label: "Refresh failed · Saved copy kept" };
  }
  switch (status) {
    case undefined:
    case null:
    case "ready":
      if (refreshState === "updated") return { kind: "ready", label: "Updated" };
      if (refreshState === "unchanged") return { kind: "ready", label: "No changes" };
      return undefined;
    case "partial":
      return { kind: "attention", label: "Some text was unavailable" };
    case "no-text":
      return { kind: "off", label: "No text found" };
    case "unavailable":
      return { kind: "attention", label: "Text unavailable" };
    case "blocked":
      return { kind: "off", label: "Private or restricted link" };
    default:
      return { kind: "failed", label: "Couldn’t be processed" };
  }
}

/** Reading a link again, or reading more of it, in the words for what is there now. */
export function fetchTitle(item: SharedItem): string | undefined {
  if (!sharedLink(item) || item.status === "pending" || item.status === "blocked") return undefined;
  if (item.enrich === "off") return "Enrich Link";
  if (item.enrich === "metadata") return "Fetch Full Content";
  const progress = sharedProgress(item)?.kind;
  return progress === "attention" || progress === "failed" ? "Try Again" : "Refresh Content";
}

/** "example.com" for a link, "PDF · 182 kB" for a file. */
export function sharedDetail(item: SharedItem, formats: Formats): string | undefined {
  if (item.kind === "url") return sharedLink(item)?.host;
  if (item.kind === "text") return "Quotation";
  const type = /\.([^.]{1,5})$/u.exec(item.name)?.[1]?.toUpperCase();
  const size = item.size == null ? undefined : formats.bytes(item.size);
  return [type, size].filter(Boolean).join(" · ") || undefined;
}

function symbolOf({ kind, mimeType }: SharedItem): SymbolName {
  if (kind === "url") return "link";
  return kind === "text" ? "quote" : fileSymbol(mimeType);
}

interface Shared {
  readonly items?: readonly SharedItem[];
  readonly failed?: boolean;
  /** When the library is asked next. Never, once every item is settled. */
  readonly due: number;
}

/** The items that came with the notes on the page, followed while the library works on them. */
export class SharedItems extends Model {
  readonly #app: App;
  readonly #pictures: RowPictures;
  readonly #shared = new Map<string, Shared>();
  readonly #reading = new Set<string>();
  readonly #closed = new AbortController();
  #fetching: { readonly note: string; readonly index: number } | undefined;
  #failed: { readonly note: string; readonly index: number } | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
    this.#pictures = this.adopt(new RowPictures(app));
    this.own(() => this.#closed.abort());
    this.every(TICK_MS, () => Promise.resolve(this.#readDue()));
  }

  /** Says which notes are on the page. */
  follow(notes: readonly NoteEntry[]): void {
    const shown = new Set(notes.filter(cameFromShareSheet).map(({ id }) => id));
    for (const id of this.#shared.keys()) if (!shown.has(id)) this.#shared.delete(id);
    for (const id of shown) if (!this.#shared.has(id)) this.#shared.set(id, { due: 0 });
    this.#readDue();
  }

  render(note: NoteEntry): Children {
    if (!cameFromShareSheet(note)) return undefined;
    const shared = this.#shared.get(note.id);
    if (shared?.items) return shared.items.map((item, index) => this.#row(note.id, item, index));
    if (!shared?.failed) {
      return ui.row({
        key: `shared-${note.id}`,
        title: "Loading shared items…",
        icon: { symbol: "attach" },
        busy: true,
      });
    }
    return ui.row({
      key: `shared-${note.id}`,
      title: "Shared items couldn’t be loaded",
      icon: { symbol: "attach" },
      trailing: ui.button({
        name: `notes-shared-retry-${note.id}`,
        title: "Try Again",
        onActivate: () => this.#again(note.id),
      }),
    });
  }

  #row(note: string, item: SharedItem, index: number): UiNode {
    const app = this.#app;
    const isThis = (which: { note: string; index: number } | undefined): boolean =>
      which?.note === note && which.index === index;
    const status: Status | undefined = isThis(this.#fetching)
      ? { kind: "working", label: "Fetching content…" }
      : isThis(this.#failed)
        ? { kind: "failed", label: "Couldn’t be fetched" }
        : sharedProgress(item);
    const title = itemTitle(item.title, item.name);
    const detail = sharedDetail(item, app.formats);
    const link = sharedLink(item);
    const fetch = fetchTitle(item);
    const menu: MenuItem[] = link
      ? [
          { id: "open", title: "Open Link", symbol: "external" },
          ...(fetch
            ? [
                {
                  id: "fetch",
                  title: fetch,
                  symbol: "refresh" as const,
                  disabled: this.#fetching !== undefined,
                },
              ]
            : []),
        ]
      : [];
    const { documentId } = item;
    return ui.row({
      name: `notes-shared-${note}-${index}`,
      title,
      subtitle: detail === title ? undefined : detail,
      icon: this.#pictures.icon(item.preview, { symbol: symbolOf(item) }),
      status,
      onActivate: documentId ? () => openDocument(app, documentId, { title }) : undefined,
      menu: menu.length > 0 ? menu : undefined,
      onMenu: (choice) => {
        if (choice === "fetch") app.run(this.#fetch(note, index));
        else if (link) app.run(openAddress(app, link.href));
      },
    });
  }

  #again(note: string): void {
    this.#shared.set(note, { due: 0 });
    this.changed();
    this.#readDue();
  }

  /** Asks the library to read a link again, or to read all of it. */
  async #fetch(note: string, index: number): Promise<void> {
    if (this.#fetching) return;
    const here = { note, index };
    this.#fetching = here;
    this.#failed = undefined;
    this.changed();
    try {
      await this.#app.library.api.send("POST", `/notes/share/${pathPart(note)}/enrich`, {
        body: { index, enrich: "full" },
      });
      await this.#read(note);
    } catch (error) {
      if (!isAbort(error)) this.#failed = here;
    }
    this.#fetching = undefined;
    this.changed();
  }

  #readDue(): void {
    const now = Date.now();
    for (const [id, { due }] of this.#shared) {
      if (this.#reading.size >= AT_ONCE) return;
      if (due <= now && !this.#reading.has(id)) void this.#read(id).then(() => this.#readDue());
    }
  }

  async #read(id: string): Promise<void> {
    this.#reading.add(id);
    let next: Shared;
    try {
      const { status, items } = await this.#app.library.api.json(
        "GET",
        `/notes/share/${pathPart(id)}?summary=1`,
        receipt,
        { signal: this.#closed.signal },
      );
      next = { items, due: status === "pending" ? Date.now() + PENDING_MS : Infinity };
      this.#pictures.load(items.map(({ preview }) => preview));
    } catch (error) {
      // Items already shown stay: a passing failure must not replace them.
      const items = this.#shared.get(id)?.items;
      const gone = isRefusal(error, 404);
      next = { items, failed: !items, due: gone ? Infinity : Date.now() + AGAIN_MS };
    }
    this.#reading.delete(id);
    if (this.disposed || !this.#shared.has(id)) return;
    this.#shared.set(id, next);
    this.changed();
  }
}
