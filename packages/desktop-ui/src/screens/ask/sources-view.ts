// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { linkedSpans } from "../../app/text-links.js";
import { canOpen } from "../../app/web-links.js";
import { bareIcon, sourceIdentity } from "../../library/catalog.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { openDocument } from "../links.js";
import { fileSymbol } from "../library/document-facts.js";
import { itemTitle } from "../library/item-title.js";
import type { DocumentPictures } from "../../library/document-pictures.js";
import type { App } from "../../app/app.js";
import type { Evidence, Quote } from "./evidence.js";

/** One quiet colour for each author, in the order they appear: on a light surface, then on a dark one. */
const AUTHOR_COLOURS = [
  { authorColor: "#2A627F", authorDarkColor: "#7AAFCB" },
  { authorColor: "#725727", authorDarkColor: "#C4A46C" },
  { authorColor: "#8F472C", authorDarkColor: "#CB8A72" },
  { authorColor: "#426433", authorDarkColor: "#8BB47A" },
  { authorColor: "#724A94", authorDarkColor: "#A78BBF" },
  { authorColor: "#266659", authorDarkColor: "#6BBFAE" },
  { authorColor: "#8A456A", authorDarkColor: "#BF8BA7" },
  { authorColor: "#5B602E", authorDarkColor: "#A0A85C" },
];

/** A file says what sort of file it is; a message or an event is told by its source. */
const isFile = (documentType: string | undefined): boolean =>
  documentType === "file" || documentType === "attachment";

const fieldValue = (value: unknown): string =>
  value === null || value === undefined || value === "" ? "—" : String(value);

/** What the conversation cites, in the order it happened, with the words that were quoted. */
export function sourcesView(
  app: App,
  evidence: readonly Evidence[],
  pictures: DocumentPictures,
): UiNode {
  const authors = new Map<string, (typeof AUTHOR_COLOURS)[number]>();
  const colours = (author: string | undefined): Partial<(typeof AUTHOR_COLOURS)[number]> => {
    if (!author) return {};
    const known = authors.get(author);
    if (known) return known;
    const next = AUTHOR_COLOURS[authors.size % AUTHOR_COLOURS.length]!;
    authors.set(author, next);
    return next;
  };
  const onLink = (url: string): void => app.run(app.call("openUrl", { url }));
  const quotation = (quote: Quote, index: number, spoken: boolean): UiNode =>
    ui.quotation({
      key: `quote-${index}`,
      text: quote.text,
      spans: linkedSpans(quote.text),
      author: quote.author,
      ...colours(quote.author),
      own: quote.own,
      spoken,
      note: quote.note,
      noteSpans: quote.note === undefined ? undefined : linkedSpans(quote.note),
      onLink,
    });
  return ui.trail(
    { name: "chat-sources", label: "Sources" },
    evidence.map((item) => {
      const { formats } = app;
      const when = {
        ...(item.at === undefined
          ? { group: "No date" }
          : {
              group: `${formats.date(item.at, { weekday: "short" })} · ${formats.date(item.at, {
                day: "numeric",
                month: "short",
                year: "numeric",
              })}`,
            }),
      };
      const time =
        item.at === undefined
          ? undefined
          : formats.date(item.at, { hour: "2-digit", minute: "2-digit" });
      if ("record" in item) {
        const { record } = item;
        const source = record.sourceId ? sourceIdentity(app, record.sourceId) : undefined;
        const document = record.boundDocumentId;
        const table = record.tableDisplayName;
        const title = itemTitle(record.title, table || "Record");
        return ui.trailItem(
          {
            key: `record-${item.key}`,
            name: `chat-document-${item.key}`,
            title,
            kind: "database",
            subtitle: [time, record.title && table].filter(Boolean).join(" · ") || undefined,
            icon: source ? bareIcon(source.icon) : { symbol: "database" },
            ...when,
            ...(document ? { onActivate: () => openDocument(app, document, record) } : {}),
          },
          document && pictures.draw(document, title),
          record.keyFields?.map((field, index) =>
            ui.text({
              key: `field-${index}`,
              style: "caption",
              spans: [
                { text: `${field.label}  `, tone: "tertiary" },
                ...linkedSpans(fieldValue(field.value)),
              ],
              onLink,
            }),
          ),
        );
      }
      const { ref, note, quotes } = item.document;
      const source = ref.sourceId ? sourceIdentity(app, ref.sourceId) : undefined;
      const original = [ref.url, ref.appUrl].find(canOpen);
      const title = itemTitle(ref.title);
      const spoken = ref.documentType === "conversation";
      return ui.trailItem(
        {
          key: `document-${item.key}`,
          name: `chat-document-${item.key}`,
          title,
          kind: isFile(ref.documentType) ? fileSymbol(ref.mimeType) : undefined,
          subtitle: time,
          icon: source ? bareIcon(source.icon) : { symbol: "document" },
          ...when,
          onActivate: () => openDocument(app, ref.documentId, ref),
          actions:
            original !== undefined &&
            ui.button({
              name: `chat-document-source-${item.key}`,
              title: source ? `Open in ${source.name}` : "Open the original",
              tooltip: source ? `Open in ${source.name}` : "Open the original",
              symbol: "external",
              style: "flat",
              iconOnly: true,
              onActivate: () => app.run(app.call("openUrl", { url: original })),
            }),
        },
        pictures.draw(ref.documentId, title),
        note && ui.remark({ key: "note", text: note, spans: linkedSpans(note), onLink }),
        quotes.map((quote, index) => quotation(quote, index, spoken)),
      );
    }),
  );
}
