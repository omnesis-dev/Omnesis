// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { canFollow, canOpen, openAddress } from "../../app/web-links.js";
import { friendlyDate, friendlyDay } from "../../app/friendly-date.js";
import { sourceIdentity } from "../../library/catalog.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { openDocument, openPerson } from "../links.js";
import { TIMELINE_PICTURE, type DocumentPictures } from "../../library/document-pictures.js";
import { avatar } from "../people/avatar.js";
import {
  documentPeople,
  fileState,
  fileSymbol,
  relationship,
  resolvedDate,
  typeLabel,
  type DocumentFacts,
  type DocumentFile,
} from "./document-facts.js";
import type { RowPictures } from "../../library/pictures.js";
import type { App } from "../../app/app.js";
import type {
  Annotation,
  Connection,
  ExtractedDate,
  LibraryDocument,
  Mention,
  Paged,
  RecordRow,
  TrailEvent,
} from "./document-content.js";

export type PagedList = "annotations" | "outbound" | "inbound" | "similar";

/** What is known beside the document itself. An absent part could not be read, or not yet. */
export interface DocumentSurroundings {
  readonly people?: readonly Mention[];
  readonly dates?: readonly ExtractedDate[];
  readonly records?: readonly RecordRow[];
  readonly annotations?: Paged<Annotation>;
  readonly outbound?: Paged<Connection>;
  readonly inbound?: Paged<Connection>;
  readonly similar?: Paged<Connection>;
}

export interface InspectorState {
  readonly app: App;
  readonly document: LibraryDocument;
  readonly facts: DocumentFacts;
  readonly files: readonly DocumentFile[];
  readonly surroundings: DocumentSurroundings;
  /** The pictures of its files and connections. */
  readonly pictures: RowPictures;
  /** The pictures of the documents on the timeline. */
  readonly trailPictures: DocumentPictures;
  readonly loading: boolean;
  readonly loadingMore: ReadonlySet<PagedList>;
  readonly failedMore: ReadonlySet<PagedList>;
  readonly identifiersOpen: boolean;
  readonly sourcePeople: boolean;
  readonly view: "kinds" | "timeline";
  readonly trail: readonly TrailEvent[] | "failed" | undefined;
  readonly loadMore: (list: PagedList) => void;
  readonly toggleIdentifiers: (open: boolean) => void;
  readonly toggleSourcePeople: (open: boolean) => void;
  readonly selectView: (view: "kinds" | "timeline") => void;
  readonly showAccess: () => void;
}

/** Everything the library knows about an open document. Parts with nothing to show are left out. */
export function documentInspector(state: InspectorState): Children {
  return [
    details(state),
    tags(state),
    state.loading && ui.skeleton({ key: "surroundings", shape: "rows", count: 5 }),
    people(state),
    enrichment(state),
    connections(state),
  ];
}

const fact = (label: string, value: string): UiNode =>
  ui.row({ key: label, title: label, subtitle: value, property: true });

function details(state: InspectorState): UiNode {
  const { app, document, facts } = state;
  const { formats } = app;
  const source = sourceIdentity(app, document.source_id);
  const account = app.library.sources?.find((each) => each.id === document.source_id)?.account
    ?.label;
  const collectedOn = document.device_name?.trim();
  const type = typeLabel(facts.type, document.title);
  const moment = (label: string, value: string | null | undefined): UiNode | null =>
    value && !Number.isNaN(Date.parse(value)) ? fact(label, formats.dateTime(value)) : null;
  const address = facts.sourceUrl;
  return ui.group(
    { key: "details", name: "document-details", title: "Details" },
    ui.row({
      key: "source",
      title: "Source",
      subtitle: account && account !== source.name ? `${source.name} · ${account}` : source.name,
      icon: source.icon,
      property: true,
    }),
    type && fact("Type", type),
    moment("Created", document.source_created_at),
    document.source_updated_at !== document.source_created_at &&
      moment("Updated", document.source_updated_at),
    moment("Added to library", document.ingested_at),
    collectedOn && fact("Collected on", collectedOn),
    address &&
      ui.row({
        name: "document-address",
        title: "Address",
        subtitle: address,
        maxLines: 2,
        property: true,
        ...(canOpen(address)
          ? { external: true, onActivate: () => app.run(openAddress(app, address)) }
          : {}),
      }),
    facts.relevance !== undefined &&
      fact("Relevance", formats.number(facts.relevance, { style: "percent" })),
    facts.extras.map((extra, index) =>
      ui.row({ key: `extra-${index}`, title: extra.label, subtitle: extra.value, property: true }),
    ),
    ui.row({
      name: "document-access",
      title: "Who can read this?",
      icon: { symbol: "eye" },
      onActivate: state.showAccess,
    }),
    ui.expander(
      {
        name: "document-identifiers",
        title: "Identifiers",
        icon: { symbol: "info" },
        expanded: state.identifiersOpen,
        onToggle: state.toggleIdentifiers,
      },
      state.identifiersOpen && [
        identifier("Document", document.id),
        identifier("In its source", document.external_id),
        identifier("Parent in its source", facts.parent),
        identifier("Source and account", document.source_id),
      ],
    ),
  );
}

const tags = ({ facts }: InspectorState): Children =>
  facts.tags.length > 0 &&
  ui.group(
    { key: "tags", title: "Tags" },
    ui.chips({
      name: "document-tags",
      label: "Tags",
      items: facts.tags.map((tag) => ({ id: tag, title: tag })),
    }),
  );

const identifier = (label: string, value: string | null | undefined): UiNode | null =>
  value
    ? ui.code({ key: `id-${label}`, text: value, label: `${label} ID`, copyable: true, wrap: true })
    : null;

function people(state: InspectorState): Children {
  const { app, facts } = state;
  const known = documentPeople(state.surroundings.people ?? []);
  if (known.length === 0 && facts.listedPeople.length === 0) return null;
  return ui.group(
    { key: "people", name: "document-people", title: "People" },
    known.map((person) =>
      ui.row({
        name: `document-person-${person.id}`,
        title: person.name,
        subtitle: person.roles,
        icon: avatar(person.name),
        badge: person.isSelf ? "You" : undefined,
        onActivate: () => openPerson(app, person.id),
      }),
    ),
    facts.listedPeople.length > 0 &&
      ui.expander(
        {
          name: "document-listed-people",
          title: "As the source lists them",
          expanded: state.sourcePeople,
          onToggle: state.toggleSourcePeople,
        },
        state.sourcePeople && facts.listedPeople.map(({ label, value }) => fact(label, value)),
      ),
  );
}

export function annotationDetail(app: App, item: Annotation): string {
  const parts = [
    `${app.formats.number(item.confidence, { style: "percent" })} confident`,
    item.claimBasis && item.claimBasis.slice(0, 1).toUpperCase() + item.claimBasis.slice(1),
    item.verificationState === "verified" && "Checked against the source",
    item.verificationState === "failed" && "Not supported by the source",
    friendlyDate(app.formats, item.createdAt),
  ];
  return parts.filter(Boolean).join(" · ");
}

function enrichment(state: InspectorState): Children {
  const { app } = state;
  const dates = state.surroundings.dates ?? [];
  const annotations = state.surroundings.annotations?.items ?? [];
  if (dates.length === 0 && annotations.length === 0) return null;
  return ui.group(
    { key: "enriched", name: "document-enriched", title: "Enriched by Omnesis" },
    dates.map((date, index) =>
      ui.row({
        key: `date-${index}`,
        title: resolvedDate(date, app.formats),
        subtitle: `“${date.text}”`,
        icon: { symbol: "calendar" },
        maxLines: 2,
      }),
    ),
    annotations.map((item) =>
      ui.row({
        key: item.id,
        title: item.claimText,
        subtitle: [item.evidenceQuote && `“${item.evidenceQuote}”`, annotationDetail(app, item)]
          .filter(Boolean)
          .join("\n"),
        icon: { symbol: "sparkle" },
        maxLines: 4,
      }),
    ),
    more(state, "annotations", "Load More Observations"),
  );
}

const MORE_NAMES: Record<PagedList, string> = {
  annotations: "document-more-annotations",
  outbound: "document-more-outbound",
  inbound: "document-more-inbound",
  similar: "document-more-similar",
};

function more(state: InspectorState, list: PagedList, title: string): Children {
  if (state.surroundings[list]?.next === undefined) return null;
  return [
    state.failedMore.has(list) &&
      ui.text({ key: "failed", tone: "danger", text: "The rest could not be loaded. Try again." }),
    ui.button({
      name: MORE_NAMES[list],
      title,
      style: "link",
      busy: state.loadingMore.has(list),
      onActivate: () => state.loadMore(list),
    }),
  ];
}

function connections(state: InspectorState): Children {
  const { outbound, inbound, similar, records } = state.surroundings;
  const shown = new Set(state.files.map((file) => file.document?.id));
  // A file is already under "Contains"; the link that says so again is left out.
  const others = (list: Paged<Connection> | undefined): readonly Connection[] =>
    (list?.items ?? []).filter((each) => !each.documentId || !shown.has(each.documentId));
  const inLibrary = others(outbound).filter((each) => each.documentId);
  // A file links to the document it came with.
  const wholes = inLibrary.filter((each) => each.linkType === "contains");
  const linked = inLibrary.filter((each) => each.linkType !== "contains");
  const outside = others(outbound).filter((each) => !each.documentId);
  const linking = others(inbound);
  const alike = similar?.items ?? [];
  const kinds: Children[] = [
    (records?.length ?? 0) > 0 &&
      ui.group(
        { key: "records", title: "Same record", description: "What this document describes" },
        records!.map((record) => recordRow(state, record)),
      ),
    state.files.length > 0 &&
      ui.group(
        { key: "files", title: "Contains", description: "Its files" },
        state.files.map((file, index) => fileRow(state, file, index)),
      ),
    wholes.length > 0 &&
      ui.group(
        { key: "wholes", title: "Part of", description: "The document this file came with" },
        wholes.map((link) => connectionRow(state, "part-of", { ...link, linkType: "" })),
      ),
    linked.length > 0 &&
      ui.group(
        { key: "linked", title: "Links to", description: "Documents this one refers to" },
        linked.map((link) => connectionRow(state, "links-to", link)),
      ),
    (linking.length > 0 || inbound?.next !== undefined) &&
      ui.group(
        { key: "linking", title: "Linked from", description: "Documents that refer to this one" },
        linking.map((link) => connectionRow(state, "linked-from", link)),
        more(state, "inbound", "Load More"),
      ),
    (alike.length > 0 || similar?.next !== undefined) &&
      ui.group(
        { key: "similar", title: "Similar", description: "Almost the same text" },
        alike.map((link) => connectionRow(state, "similar", link)),
        more(state, "similar", "Load More"),
      ),
    (outside.length > 0 || outbound?.next !== undefined) &&
      ui.group(
        { key: "outside", title: "Outside links", description: "Not in your library" },
        outside.map((link) => outsideRow(state, link)),
        more(state, "outbound", "Load More Links"),
      ),
  ];
  if (!kinds.some(Boolean)) return null;
  return ui.stack(
    { key: "connections", name: "document-connections", gap: "normal" },
    ui.text({ style: "heading", text: "Connections" }),
    ui.tabs({
      name: "document-connections-view",
      style: "segments",
      selected: state.view,
      items: [
        { id: "kinds", title: "By kind" },
        { id: "timeline", title: "Timeline" },
      ],
      onSelect: (view) => state.selectView(view === "timeline" ? "timeline" : "kinds"),
    }),
    state.view === "timeline" ? timeline(state) : kinds,
  );
}

const CELL_CHARS = 28;

function recordRow(state: InspectorState, record: RecordRow): UiNode {
  const cell = (value: unknown): string => {
    const text =
      value === null || value === undefined
        ? "—"
        : Array.isArray(value)
          ? `${value.length} items`
          : typeof value === "object"
            ? `${Object.keys(value).length} fields`
            : typeof value === "number"
              ? state.app.formats.number(value)
              : String(value);
    return text.length > CELL_CHARS ? `${text.slice(0, CELL_CHARS - 1)}…` : text;
  };
  const fields = Object.entries(record.row ?? {})
    .filter(([name]) => name !== "id")
    .sort(([left], [right]) => left.localeCompare(right))
    .slice(0, 4)
    .map(([name, value]) => `${name.replaceAll("_", " ")}: ${cell(value)}`);
  return ui.row({
    key: record.id,
    title: record.tableDisplayName || (record.tableName ?? "Record").replaceAll("_", " "),
    subtitle: fields.join(" · "),
    icon: { symbol: "database" },
    maxLines: 3,
  });
}

function fileRow(state: InspectorState, file: DocumentFile, index: number): UiNode {
  const { app } = state;
  const { listed, document } = file;
  const size = listed?.size ?? document?.sizeBytes;
  const address = !document && listed?.reason === "reference-only" ? listed.url : undefined;
  return ui.row({
    name: `document-file-${index}`,
    title: listed?.name ?? document?.title ?? "Attachment",
    subtitle: [typeof size === "number" && app.formats.bytes(size), listed && fileState(listed)]
      .filter(Boolean)
      .join(" · "),
    icon: state.pictures.icon(document?.preview, {
      symbol: fileSymbol(listed?.mimeType ?? document?.mimeType),
    }),
    ...(document
      ? {
          onActivate: () =>
            openDocument(app, document.id, { title: listed?.name ?? document.title }),
        }
      : canFollow(address)
        ? { external: true, onActivate: () => app.run(openAddress(app, address)) }
        : {}),
  });
}

function connectionRow(state: InspectorState, list: string, link: Connection): UiNode {
  const { app } = state;
  const source = link.sourceId === undefined ? undefined : sourceIdentity(app, link.sourceId);
  const how =
    link.similarity === undefined
      ? relationship(link.linkType)
      : `${app.formats.number(link.similarity, { style: "percent" })} similar`;
  return ui.row({
    name: `document-connection-${list}-${link.key}`,
    title: link.title || "Untitled",
    subtitle: [source?.name, how].filter(Boolean).join(" · "),
    icon: state.pictures.icon(link.preview, source?.icon ?? { symbol: "document" }),
    onActivate: () => openDocument(app, link.documentId!, link),
  });
}

function outsideRow(state: InspectorState, link: Connection): UiNode {
  const { app } = state;
  const target = link.target ?? "";
  const isAddress = link.linkType === "" || link.linkType === "url";
  const opens = isAddress && canFollow(target);
  return ui.row({
    name: `document-outside-${link.key}`,
    title: target,
    subtitle: isAddress ? undefined : `${relationship(link.linkType)} · not in your library yet`,
    icon: { symbol: isAddress ? "globe" : "link" },
    ...(opens ? { external: true, onActivate: () => app.run(openAddress(app, target)) } : {}),
  });
}

function timeline(state: InspectorState): Children {
  const { app, trail } = state;
  if (trail === undefined) return ui.skeleton({ key: "trail", shape: "rows", count: 3 });
  if (trail === "failed") {
    return ui.statusCard({
      key: "trail-failed",
      name: "document-timeline-failed",
      kind: "failed",
      title: "The timeline could not be built.",
      actions: ui.button({
        name: "document-timeline-retry",
        title: "Try Again",
        onActivate: () => state.selectView("timeline"),
      }),
    });
  }
  if (trail.length === 0) {
    return ui.text({
      key: "trail-empty",
      tone: "secondary",
      text: "Nothing is connected to this document in time yet.",
    });
  }
  return ui.timeline(
    { key: "trail", name: "document-timeline", label: "Connected documents by date" },
    trail.map((event) => {
      const sourceId = event.doc?.sourceId ?? event.record?.sourceId ?? undefined;
      const source = sourceId === undefined ? undefined : sourceIdentity(app, sourceId);
      const opens = event.doc?.documentId ?? event.record?.boundDocumentId ?? undefined;
      const current = opens === state.document.id;
      const title = event.doc?.title || event.record?.title || "Untitled";
      return ui.timelineItem(
        {
          name: `document-timeline-${event.eventId}`,
          title,
          subtitle: [source?.name, current && "This document"].filter(Boolean).join(" · "),
          time:
            event.at && !Number.isNaN(Date.parse(event.at))
              ? app.formats.time(event.at)
              : undefined,
          group: friendlyDay(app.formats, event.at) ?? "Undated",
          icon: source?.icon ?? { symbol: "document" },
          onActivate:
            opens && !current
              ? () =>
                  openDocument(app, opens, {
                    title: event.doc?.title ?? event.record?.title,
                    sourceId,
                  })
              : undefined,
        },
        opens && state.trailPictures.draw(opens, title, TIMELINE_PICTURE),
      );
    }),
  );
}
