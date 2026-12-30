// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { inlineSpans, markdownBlocks } from "../../app/markdown.js";
import { Screen } from "../../app/navigator.js";
import { plainFailure } from "../../app/plain-failure.js";
import { canFollow, openAddress, originalAddresses } from "../../app/web-links.js";
import { isAbort } from "../../library/api.js";
import { sourceIdentity } from "../../library/catalog.js";
import { DocumentPictures } from "../../library/document-pictures.js";
import { captionNote } from "../../library/picture-caption.js";
import { Pictures, RowPictures, type PreviewRef } from "../../library/pictures.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { DeveloperNote } from "../developer-note.js";
import { openDocument, openPerson, showNotes } from "../links.js";
import { SECONDARY_ICON } from "../ask/turns-view.js";
import { DocumentAccess } from "./document-access.js";
import {
  deleteDocument,
  partWithItem,
  readAnnotations,
  readAttachments,
  readDates,
  readDocument,
  readInbound,
  readOutbound,
  readPeople,
  readRecords,
  readSimilar,
  readTrail,
  type Connection,
  type LibraryDocument,
  type Paged,
  type TrailEvent,
} from "./document-content.js";
import {
  documentFacts,
  documentFiles,
  fileSymbol,
  typeLabel,
  type DocumentFacts,
  type DocumentFile,
} from "./document-facts.js";
import {
  documentInspector,
  type DocumentSurroundings,
  type PagedList,
} from "./document-inspector.js";
import {
  authorName,
  documentSegments,
  itemNoun,
  itemNouns,
  replyTitle,
  type Segment,
} from "./document-items.js";
import { itemTitle } from "./item-title.js";
import type { App } from "../../app/app.js";
import type { Block, MenuItem, Span } from "../../protocol/shapes.js";

/** Omnesis writes these documents itself, from the notes the owner manages in their own place. */
const NOTES_SOURCE = "omnesis-notes";

/** How much of a long document is drawn before the reader comes near its end. */
const SEGMENTS_AT_ONCE = 80;
const BLOCKS_AT_ONCE = 250;

const libraryStatus = z.looseObject({ developer: z.boolean().nullish() });

/** What is known of a document before it is read. */
export interface KnownDocument {
  readonly title?: string | null | undefined;
  readonly sourceId?: string | null | undefined;
  /** The message or other item in it to start at. */
  readonly item?: string | undefined;
}

interface Loaded {
  readonly document: LibraryDocument;
  readonly facts: DocumentFacts;
  /** The body cut along its items, or else whole. */
  readonly segments: readonly Segment[] | undefined;
  readonly blocks: readonly Block[];
}

/** The page already shows the title that many sources also write above the text. */
function withoutTitle(blocks: Block[], title: string): Block[] {
  const [first] = blocks;
  const heading = first?.kind === "heading" && first.spans?.map((span) => span.text).join("");
  return heading === title ? blocks.slice(1) : blocks;
}

function withoutTitleSegment(
  segments: readonly Segment[] | undefined,
  title: string,
): readonly Segment[] | undefined {
  const [first] = segments ?? [];
  if (first?.kind !== "text") return segments;
  return withoutTitle(markdownBlocks(first.text), title).length === 0
    ? segments!.slice(1)
    : segments;
}

/** One document: its text and pictures, and beside them everything known about it. */
export class DocumentScreen extends Screen {
  readonly #app: App;
  readonly #pictures: Pictures;
  readonly #rowPictures: RowPictures;
  readonly #trailPictures: DocumentPictures;
  readonly #segmentNodes = new WeakMap<Segment, UiNode>();
  #id: string;
  #itemId: string | undefined;
  #known: KnownDocument;
  #request = new AbortController();
  #loaded: Loaded | undefined;
  #files: readonly DocumentFile[] = [];
  #surroundings: DocumentSurroundings = {};
  #pending = 0;
  #failure: string | undefined;
  #developer = false;
  #deleting = false;
  #deleteFailure: string | undefined;
  #from = 0;
  #count = SEGMENTS_AT_ONCE;
  #blockCount = BLOCKS_AT_ONCE;
  #view: "kinds" | "timeline" = "kinds";
  #trail: readonly TrailEvent[] | "failed" | undefined;
  readonly #loadingMore = new Set<PagedList>();
  readonly #failedMore = new Set<PagedList>();

  constructor(app: App, id: string, known: KnownDocument = {}) {
    super();
    this.#app = app;
    this.#id = id;
    this.#known = known;
    this.#itemId = known.item;
    this.#pictures = this.adopt(new Pictures(app));
    this.#rowPictures = this.adopt(new RowPictures(app));
    this.#trailPictures = this.adopt(new DocumentPictures(app));
    this.own(app.library.subscribe(() => this.changed()));
    this.own(() => this.#request.abort());
    void this.#load();
    void this.#readDeveloper();
  }

  async #readDeveloper(): Promise<void> {
    try {
      const { developer } = await this.#app.library.api.json("GET", "/status", libraryStatus);
      if (this.disposed || !developer) return;
      this.#developer = true;
      this.changed();
    } catch {
      // Without an answer the developer's own menu item stays away.
    }
  }

  /** Reads the document, then everything beside it. The text shows as soon as it is there. */
  async #load(): Promise<void> {
    this.#request.abort();
    this.#request = new AbortController();
    const { signal } = this.#request;
    this.#failure = undefined;
    this.#loaded = undefined;
    this.#files = [];
    this.#surroundings = {};
    this.#trail = undefined;
    this.#view = "kinds";
    this.#loadingMore.clear();
    this.#failedMore.clear();
    this.#from = 0;
    this.#count = SEGMENTS_AT_ONCE;
    this.#blockCount = BLOCKS_AT_ONCE;
    this.changed();
    const { api } = this.#app.library;
    try {
      let document = await readDocument(api, this.#id, signal);
      if (this.#itemId) document = await partWithItem(api, document, this.#itemId, signal);
      if (signal.aborted) return;
      this.#id = document.id;
      this.#accept(document);
    } catch (error) {
      if (isAbort(error) || signal.aborted) return;
      this.#failure = plainFailure(
        error,
        "This document could not be opened. It may have been removed.",
      );
      this.changed();
      return;
    }
    this.#readSurroundings(signal);
  }

  #accept(document: LibraryDocument): void {
    const segments = withoutTitleSegment(documentSegments(document), document.title);
    this.#loaded = {
      document,
      facts: documentFacts(document, this.#app.formats),
      segments,
      blocks: segments ? [] : withoutTitle(markdownBlocks(document.content), document.title),
    };
    this.#files = documentFiles(this.#loaded.facts.files, []);
    this.#pictures.load([document.preview]);
    if (this.#itemId) this.#showFrom(this.#itemId);
    this.changed();
  }

  /** Each part is optional: one the library can't give leaves its section out. */
  #readSurroundings(signal: AbortSignal): void {
    const { api } = this.#app.library;
    const id = this.#id;
    const read = async <T>(work: Promise<T>, accept: (value: T) => void): Promise<void> => {
      this.#pending++;
      try {
        const value = await work;
        if (!signal.aborted) accept(value);
      } catch {
        // The section stays out of the page.
      }
      this.#pending--;
      if (!signal.aborted) this.changed();
    };
    const keep =
      <K extends keyof DocumentSurroundings>(name: K) =>
      (value: DocumentSurroundings[K]): void => {
        this.#surroundings = { ...this.#surroundings, [name]: value };
      };
    void read(readAttachments(api, id), (attachments) => {
      this.#files = documentFiles(this.#loaded!.facts.files, attachments);
      this.#pictures.load(attachments.map((each) => each.preview));
    });
    void read(readPeople(api, id), keep("people"));
    void read(readDates(api, id), keep("dates"));
    void read(readAnnotations(api, id), keep("annotations"));
    const connections = (name: "outbound" | "inbound" | "similar") => {
      const accept = keep(name);
      return (page: Paged<Connection>): void => {
        this.#rowPictures.load(page.items.map((each) => each.preview));
        accept(page);
      };
    };
    void read(readOutbound(api, id), connections("outbound"));
    void read(readInbound(api, id), connections("inbound"));
    void read(readSimilar(api, id), connections("similar"));
    void read(readRecords(api, id), keep("records"));
  }

  async #loadMore(list: PagedList): Promise<void> {
    const current = this.#surroundings[list];
    if (!current?.next || this.#loadingMore.has(list)) return;
    const { signal } = this.#request;
    const { api } = this.#app.library;
    const readers = {
      annotations: readAnnotations,
      outbound: readOutbound,
      inbound: readInbound,
      similar: readSimilar,
    } as const;
    this.#loadingMore.add(list);
    this.#failedMore.delete(list);
    this.changed();
    try {
      const page = await readers[list](api, this.#id, current.next);
      if (signal.aborted) return;
      const identity = (item: object): string =>
        "key" in item ? String(item.key) : String((item as { id: string }).id);
      this.#rowPictures.load(
        (page.items as readonly { preview?: PreviewRef | null }[]).map((item) => item.preview),
      );
      const known = new Set((current.items as readonly object[]).map(identity));
      const added = (page.items as readonly object[]).filter((item) => !known.has(identity(item)));
      this.#surroundings = {
        ...this.#surroundings,
        [list]: { items: [...current.items, ...added], next: page.next },
      };
    } catch (error) {
      if (signal.aborted) return;
      if (!isAbort(error)) this.#failedMore.add(list);
    }
    this.#loadingMore.delete(list);
    this.changed();
  }

  async #selectView(view: "kinds" | "timeline"): Promise<void> {
    this.#view = view;
    if (view === "timeline" && !Array.isArray(this.#trail)) {
      this.#trail = undefined;
      this.changed();
      const { signal } = this.#request;
      try {
        const trail = await readTrail(this.#app.library.api, this.#id);
        await this.#trailPictures.load(
          trail.flatMap((event) => event.doc?.documentId ?? event.record?.boundDocumentId ?? []),
        );
        if (signal.aborted) return;
        this.#trail = trail;
      } catch (error) {
        if (signal.aborted || isAbort(error)) return;
        this.#trail = "failed";
      }
    }
    this.changed();
  }

  /** Starts the body at one item. What comes before it is one click away. */
  #showFrom(itemId: string): void {
    const index = this.#loaded?.segments?.findIndex(
      (segment) => segment.kind === "item" && segment.item.id === itemId,
    );
    this.#itemId = itemId;
    this.#from = index === undefined || index < 0 ? 0 : index;
    this.#count = SEGMENTS_AT_ONCE;
    this.changed();
  }

  #reachEnd(): void {
    const loaded = this.#loaded;
    if (!loaded) return;
    if (loaded.segments && this.#from + this.#count < loaded.segments.length) {
      this.#count += SEGMENTS_AT_ONCE;
      this.changed();
    } else if (this.#blockCount < loaded.blocks.length) {
      this.#blockCount += BLOCKS_AT_ONCE;
      this.changed();
    }
  }

  /** Another part of the same document takes this page's place. */
  #openPart(id: string): void {
    this.#id = id;
    this.#known = {
      title: this.#loaded?.document.title,
      sourceId: this.#loaded?.document.source_id,
    };
    this.#itemId = undefined;
    void this.#load();
  }

  /** A link opens the document it leads to when the library has it, and its address otherwise. */
  #follow(link: string): void {
    const known = this.#surroundings.outbound?.items.find(
      (each) => each.documentId && each.target === link,
    );
    if (known?.documentId) openDocument(this.#app, known.documentId, known);
    else if (canFollow(link)) this.#app.run(openAddress(this.#app, link));
  }

  async #delete(): Promise<void> {
    const document = this.#loaded?.document;
    if (!document || this.#deleting) return;
    const choice = await this.#app.nav.alert(
      `Delete “${document.title || "Untitled"}”?`,
      "“For good” keeps it from coming back the next time this source updates. " +
        "“Only this copy” removes it now, but it may come back.",
      [
        { id: "cancel", title: "Cancel", style: "cancel" },
        { id: "copy", title: "Delete Only This Copy", style: "destructive" },
        { id: "good", title: "Delete for Good", style: "destructive" },
      ],
      "document-delete-question",
    );
    if (choice === "cancel" || this.disposed) return;
    this.#deleting = true;
    this.#deleteFailure = undefined;
    this.changed();
    try {
      await deleteDocument(this.#app.library.api, document.id, choice === "copy");
      if (this.disposed) return;
      this.#app.library.forgetDocument(document.id);
      this.#app.run(this.#app.call("toast", { text: "Document deleted" }));
      this.#app.nav.leave(this);
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#deleting = false;
      this.#deleteFailure = plainFailure(error, "This document could not be deleted. Try again.");
      this.changed();
    }
  }

  #copyId(): void {
    this.#app.run(
      this.#app
        .call("copyText", { text: this.#loaded!.document.id })
        .then(() => this.#app.call("toast", { text: "Document ID copied" })),
    );
  }

  #choose(action: string): void {
    const document = this.#loaded!.document;
    switch (action) {
      case "copy":
        return this.#copyId();
      case "flag":
        return this.#app.nav.present(
          new DeveloperNote(this.#app, {
            type: "document",
            id: document.id,
            label: document.title || "Untitled",
          }),
        );
      case "notes":
        return showNotes(this.#app);
      case "delete":
        return this.#app.run(this.#delete());
    }
  }

  render(): UiNode {
    const loaded = this.#loaded;
    if (!loaded) {
      const { title, sourceId } = this.#known;
      return ui.page(
        {
          title: title || "Document",
          icon: sourceId ? sourceIdentity(this.#app, sourceId).icon : { symbol: "document" },
          width: "wide",
        },
        this.#failure
          ? ui.statusCard({
              name: "chat-document-error",
              kind: "attention",
              title: this.#failure,
              actions: ui.button({
                name: "document-retry",
                title: "Try Again",
                onActivate: () => void this.#load(),
              }),
            })
          : [
              ui.skeleton({
                key: "loading",
                name: "chat-document-loading",
                shape: "text",
                count: 3,
              }),
              ui.skeleton({ key: "loading-more", shape: "text", count: 3 }),
            ],
      );
    }
    const { document, facts } = loaded;
    const source = sourceIdentity(this.#app, document.source_id);
    const created = document.source_created_at;
    const subtitle = [
      source.name,
      typeLabel(facts.type, document.title),
      created && !Number.isNaN(Date.parse(created)) && this.#app.formats.dateTime(created),
    ];
    return ui.page(
      {
        title: document.title || "Untitled",
        subtitle: subtitle.filter(Boolean).join(" · "),
        icon: source.icon,
        width: "wide",
        onReachEnd: () => this.#reachEnd(),
        actions: this.#actions(loaded, source.name),
        banner:
          this.#deleteFailure &&
          ui.statusCard({
            name: "document-delete-failed",
            kind: "failed",
            title: this.#deleteFailure,
            onClose: () => {
              this.#deleteFailure = undefined;
              this.changed();
            },
          }),
      },
      ui.split(
        {
          key: document.id,
          ratio: 0.68,
          secondary: documentInspector({
            app: this.#app,
            document,
            facts,
            files: this.#files,
            surroundings: this.#surroundings,
            pictures: this.#rowPictures,
            trailPictures: this.#trailPictures,
            loading: this.#pending > 0,
            loadingMore: this.#loadingMore,
            failedMore: this.#failedMore,
            view: this.#view,
            trail: this.#trail,
            loadMore: (list) => void this.#loadMore(list),
            selectView: (view) => void this.#selectView(view),
            showAccess: () => this.#app.nav.push(new DocumentAccess(this.#app, document.id)),
            copyId: () => this.#copyId(),
          }),
        },
        ui.stack(
          { gap: "loose" },
          this.#preview(document),
          captionNote(document.caption),
          this.#attachmentTiles(loaded),
          this.#body(loaded),
        ),
      ),
    );
  }

  #actions({ document, facts }: Loaded, sourceName: string): Children {
    const original = originalAddresses(facts.appUrl, facts.sourceUrl);
    const isNotes = document.source_id === NOTES_SOURCE;
    const items: MenuItem[] = [
      { id: "copy", title: "Copy Document ID", symbol: "copy" },
      ...(this.#developer
        ? [{ id: "flag", title: "Flag for the Developer…", symbol: "tools" } as const]
        : []),
      ...(isNotes
        ? [{ id: "notes", title: "Manage Notes", symbol: "note", sectionStart: true } as const]
        : document.internal
          ? []
          : [
              {
                id: "delete",
                title: "Delete…",
                symbol: "delete",
                destructive: true,
                sectionStart: true,
              } as const,
            ]),
    ];
    return [
      original.length > 0 &&
        ui.button({
          name: "chat-document-original",
          title: `Open in ${sourceName}`,
          symbol: "external",
          iconOnly: true,
          style: "flat",
          tooltip: `Open in ${sourceName}`,
          onActivate: () => this.#app.run(openAddress(this.#app, ...original)),
        }),
      ui.menuButton({
        name: "document-more",
        title: "More actions",
        symbol: "more",
        iconOnly: true,
        busy: this.#deleting,
        items,
        onChoose: (action) => this.#choose(action),
      }),
    ];
  }

  #preview(document: LibraryDocument): Children {
    const { preview } = document;
    const picture = preview ? this.#pictures.asset(preview) : undefined;
    // Its room is kept while it loads only when the size it will have is known.
    const sized = preview?.width && preview.height;
    if (!preview || this.#pictures.failed(preview) || !(picture || sized)) return null;
    const captured = preview.capturedAt;
    return ui.stack(
      { key: "preview", gap: "tight" },
      ui.image({
        name: "document-preview",
        asset: picture,
        description: `Preview of ${document.title || "this document"}`,
        ...(sized ? { aspectRatio: preview.width! / preview.height! } : {}),
        maxHeight: 480,
        rounded: true,
      }),
      captured &&
        !Number.isNaN(Date.parse(captured)) &&
        ui.text({
          style: "caption",
          tone: "secondary",
          text: `Preview captured ${this.#app.formats.dateTime(captured)}`,
        }),
    );
  }

  /** The files that became documents, as pictures where there is one. */
  #attachmentTiles(loaded: Loaded): Children {
    const files = this.#files.flatMap(({ document }) => document ?? []);
    if (files.length === 0) return null;
    const { formats } = this.#app;
    return ui.grid(
      { key: "attachments", name: "document-attachments", minTileWidth: 150, maxColumns: 4 },
      files.map((file) => {
        const { preview } = file;
        const picture = preview && this.#pictures.asset(preview);
        const original = originalAddresses(file.appUrl, file.sourceUrl);
        const detail = [
          typeLabel("attachment", file.title),
          file.pages && (file.pages === 1 ? "1 page" : `${formats.number(file.pages)} pages`),
          typeof file.sizeBytes === "number" && formats.bytes(file.sizeBytes),
        ];
        return ui.tile(
          {
            name: `document-attachment-${file.id}`,
            title: itemTitle(file.title, "Untitled attachment"),
            detail: detail.filter(Boolean).join(" · "),
            icon: { symbol: fileSymbol(file.mimeType) },
            onActivate: () =>
              openDocument(this.#app, file.id, {
                title: file.title,
                sourceId: loaded.document.source_id,
              }),
            ...(original.length > 0
              ? {
                  menu: [{ id: "original", title: "Open Original", symbol: "external" }],
                  onMenu: () => this.#app.run(openAddress(this.#app, ...original)),
                }
              : {}),
          },
          picture &&
            ui.image({
              asset: picture,
              description: `Preview of ${file.title}`,
              ...(preview?.width && preview.height
                ? { aspectRatio: preview.width / preview.height }
                : {}),
              maxHeight: 140,
              rounded: true,
            }),
        );
      }),
    );
  }

  #body(loaded: Loaded): Children {
    const { document, segments, blocks } = loaded;
    if (!segments) {
      return [
        this.#parts(document, "start"),
        this.#missingItem(document),
        blocks.length === 0
          ? ui.text({ key: "no-text", tone: "secondary", text: "This document has no text." })
          : ui.richText({
              key: "body",
              name: "chat-document-content",
              blocks: blocks.slice(0, this.#blockCount),
              onLink: (link) => this.#follow(link),
            }),
        this.#parts(document, "end"),
      ];
    }
    const nouns = itemNouns(document.itemNoun);
    const end = this.#from + this.#count;
    return [
      this.#from === 0 && this.#parts(document, "start"),
      this.#missingItem(document),
      this.#from > 0 &&
        ui.button({
          name: "document-earlier",
          title: `Show Earlier ${nouns.slice(0, 1).toUpperCase()}${nouns.slice(1)}`,
          symbol: "history",
          style: "link",
          onActivate: () => {
            const first = Math.max(0, this.#from - SEGMENTS_AT_ONCE);
            this.#count += this.#from - first;
            this.#from = first;
            this.changed();
          },
        }),
      ui.stack(
        { key: "body", name: "chat-document-content", gap: "normal" },
        segments
          .slice(this.#from, end)
          .map((segment, index) => this.#segment(document, segment, this.#from + index)),
      ),
      end >= segments.length && this.#parts(document, "end"),
    ];
  }

  #missingItem(document: LibraryDocument): Children {
    if (!this.#itemId || document.items?.some((item) => item.id === this.#itemId)) return null;
    return ui.text({
      key: "missing-item",
      tone: "secondary",
      text: `The original ${itemNoun(document.itemNoun)} isn’t available here.`,
    });
  }

  /** Where this part stands in a document that was too long for one. */
  #parts(document: LibraryDocument, place: "start" | "end"): Children {
    const series = document.continuation;
    if (!series || series.parts < 2 || series.part < 1 || series.part > series.parts) return null;
    const link = (part: number, title: string, name: string): Children => {
      const target = series.documents.find((each) => each.part === part);
      return (
        target &&
        ui.button({
          name: place === "start" ? name : `${name}-end`,
          title,
          onActivate: () => this.#openPart(target.id),
        })
      );
    };
    return ui.stack(
      { key: `parts-${place}`, direction: "horizontal", gap: "normal", align: "center" },
      link(series.part - 1, "Previous Part", "document-previous-part"),
      ui.text({ tone: "secondary", text: `Part ${series.part} of ${series.parts}` }),
      link(series.part + 1, "Next Part", "document-next-part"),
    );
  }

  /** An unchanged segment keeps its node, so a long document costs nothing to draw again. */
  #segment(document: LibraryDocument, segment: Segment, index: number): UiNode {
    const linked = segment.kind === "item" && segment.item.id === this.#itemId;
    const known = linked ? undefined : this.#segmentNodes.get(segment);
    if (known) return known;
    const rich = (key: string, text: string, compact = false): UiNode =>
      ui.richText({
        key,
        blocks: markdownBlocks(text),
        compact,
        onLink: (link) => this.#follow(link),
      });
    if (segment.kind === "text") {
      const blocks = markdownBlocks(segment.text);
      const node = ui.richText({
        key: `text-${index}`,
        blocks: index === 0 ? withoutTitle(blocks, document.title) : blocks,
        onLink: (link) => this.#follow(link),
      });
      this.#segmentNodes.set(segment, node);
      return node;
    }
    const { content, reply } = segment;
    const lines: Children = [
      this.#byline(segment, index),
      reply &&
        ui.text({
          key: "reply",
          name:
            reply.kind === "here"
              ? `document-item-reply-${index}`
              : `document-item-other-reply-${index}`,
          style: "caption",
          maxLines: 2,
          spans: this.#replySpans(document, segment),
          onLink: () => {
            if (reply.kind === "here") this.#showFrom(reply.item.id);
            else if (reply.kind === "elsewhere") {
              openDocument(this.#app, reply.documentId, {
                sourceId: document.source_id,
                item: reply.itemId,
              });
            }
          },
        }),
      content.kind === "whole"
        ? rich("text", content.text)
        : content.literal
          ? ui.code({ key: "text", text: content.words, wrap: true })
          : rich("text", content.words),
      content.kind === "words" && content.trail !== "" && rich("trail", content.trail, true),
    ];
    if (linked) {
      const name = "document-linked-item";
      return ui.card(
        { key: `item-${index}`, name, selected: true, padded: true },
        ui.stack({ gap: "tight" }, lines),
      );
    }
    const node = ui.stack({ key: `item-${index}`, gap: "tight" }, lines);
    this.#segmentNodes.set(segment, node);
    return node;
  }

  #byline({ item, content }: Segment & { kind: "item" }, index: number): UiNode {
    const { formats } = this.#app;
    const flags = item.flags ?? [];
    const name = content.kind === "words" ? authorName(item) : undefined;
    const person = item.author?.personId;
    const notes = [
      !Number.isNaN(Date.parse(item.at)) &&
        (this.#singleDay ? formats.time(item.at) : formats.dateTime(item.at)),
      // A source that writes something after the words says there that they were edited.
      flags.includes("edited") && content.kind === "words" && !content.trail && "Edited",
      flags.includes("mentionsSelf") && "Mentions you",
      flags.includes("automated") && "Automated",
    ].filter(Boolean);
    const author: Span[] = name
      ? [
          person
            ? { text: name, bold: true, tone: "normal", link: person, tooltip: `Open ${name}` }
            : { text: name, bold: true },
          { text: "  " },
        ]
      : [];
    const line = ui.text({
      key: "byline",
      name: `document-item-author-${index}`,
      spans: [...author, { text: notes.join(" · "), tone: "secondary" }],
      onLink: person ? (id) => openPerson(this.#app, id, name) : undefined,
    });
    if (!item.transcribed || content.kind !== "words") return line;
    return ui.stack(
      { key: "byline", direction: "horizontal", gap: "tight", align: "center" },
      line,
      ui.icon({
        name: `document-item-voice-note-${index}`,
        icon: { symbol: "microphone", color: SECONDARY_ICON },
        size: 14,
        description: "Voice note",
      }),
    );
  }

  /** Times alone are clear when everything was written on one day. */
  get #singleDay(): boolean {
    const items = this.#loaded?.document.items ?? [];
    const first = items[0];
    const last = items.at(-1);
    if (!first || !last) return true;
    const day = (at: string): string =>
      Number.isNaN(Date.parse(at)) ? "" : this.#app.formats.date(at);
    return day(first.at) === day(last.at);
  }

  #replySpans(document: LibraryDocument, { item, reply }: Segment & { kind: "item" }): Span[] {
    const title = replyTitle(item, reply!, document.itemNoun);
    if (reply!.kind === "unavailable") return [{ text: title, tone: "secondary" }];
    const excerpt = reply!.kind === "here" ? reply!.excerpt : "";
    const plain = inlineSpans(excerpt)
      .map((span) => span.text)
      .join("");
    return [
      { text: title, link: "reply" },
      ...(plain ? [{ text: ` · ${plain}`, tone: "secondary" as const }] : []),
    ];
  }
}
