// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { calendarDate } from "../../app/friendly-date.js";
import type { Formats } from "../../app/formats.js";
import type { SymbolName } from "../../protocol/shapes.js";
import type {
  DocumentAttachment,
  ExtractedDate,
  LibraryDocument,
  Mention,
} from "./document-content.js";

type Values = Readonly<Record<string, unknown>>;

/** One file a document lists, with whether Omnesis could read it. */
export interface ListedFile {
  readonly name: string;
  readonly mimeType: string | undefined;
  readonly size: number | undefined;
  readonly extracted: boolean;
  readonly reason: string | undefined;
  readonly attachmentId: string | undefined;
  readonly url: string | undefined;
}

export interface Fact {
  readonly label: string;
  readonly value: string;
}

export interface DocumentFacts {
  readonly type: string | undefined;
  readonly sourceUrl: string | undefined;
  readonly appUrl: string | undefined;
  readonly relevance: number | undefined;
  readonly tags: readonly string[];
  readonly files: readonly ListedFile[];
  /** Who is on the document as its source writes them, by role. */
  readonly listedPeople: readonly Fact[];
  readonly extras: readonly Fact[];
  readonly parent: string | undefined;
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;
const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : [];
const values = (value: unknown): Values =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Values) : {};
const number = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

export function parseMetadata(metadata: string | null | undefined): Values {
  try {
    return values(JSON.parse(metadata ?? "{}"));
  } catch {
    return {};
  }
}

const sentenceCase = (words: string): string => words.slice(0, 1).toUpperCase() + words.slice(1);

/** "browsing-history" as "Browsing history", and a file by its extension: "PDF". */
export function typeLabel(type: string | null | undefined, title: string): string | undefined {
  if (!type) return undefined;
  if (type === "attachment" || type === "file") {
    const extension = /\.([A-Za-z0-9]{1,5})$/.exec(title)?.[1];
    if (extension) return extension.toUpperCase();
  }
  return sentenceCase(type.replace(/[_-]/g, " "));
}

const extraLabel = (path: string): string =>
  path
    .split(".")
    .map((part) =>
      sentenceCase(
        part
          .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
          .replaceAll("_", " ")
          .toLowerCase(),
      ),
    )
    .join(" › ");

function flatten(value: unknown, path: string, into: Fact[]): void {
  if (Array.isArray(value)) {
    const plain = value.every((each) => typeof each !== "object" || each === null);
    if (value.length > 0) {
      into.push({ label: path, value: plain ? value.join(", ") : `${value.length} items` });
    }
  } else if (typeof value === "object" && value !== null) {
    for (const key of Object.keys(value).sort()) {
      flatten((value as Values)[key], `${path}.${key}`, into);
    }
  } else if (value !== null && value !== undefined && value !== "") {
    into.push({
      label: path,
      value: typeof value === "boolean" ? (value ? "Yes" : "No") : String(value),
    });
  }
}

function extraFacts(extra: Values, formats: Formats): Fact[] {
  const flat: Fact[] = [];
  for (const key of Object.keys(extra).sort()) {
    if (key !== "attachments" && key !== "parentExternalId") flatten(extra[key], key, flat);
  }
  return flat.map(({ label, value }) => {
    if (label === "mimeType") return { label: "Media type", value };
    if (label === "originalFilename") return { label: "Original filename", value };
    if (label === "sizeBytes" && Number(value) >= 0) {
      return { label: "Size", value: formats.bytes(Number(value)) };
    }
    return { label: extraLabel(label), value };
  });
}

function listedPeople(people: unknown): Fact[] {
  const byRole = new Map<string, string[]>();
  for (const person of Array.isArray(people) ? people.map(values) : []) {
    const role = text(person.role) ?? "mentioned";
    const emails = texts(person.emails);
    const label = [
      text(person.name),
      emails.length > 0 && `<${emails.join(", ")}>`,
      texts(person.phones).join(", "),
    ];
    byRole.set(role, [...(byRole.get(role) ?? []), label.filter(Boolean).join(" ") || "Unknown"]);
  }
  return [...byRole]
    .sort(([left], [right]) => compareRoles(left, right))
    .map(([role, names]) => ({ label: roleGroup(role), value: names.join("\n") }));
}

export function documentFacts(document: LibraryDocument, formats: Formats): DocumentFacts {
  const metadata = parseMetadata(document.metadata);
  const extra = values(metadata.extra);
  return {
    type: text(metadata.documentType),
    sourceUrl: text(metadata.sourceUrl),
    appUrl: text(metadata.appUrl),
    relevance: number(metadata.relevanceScore),
    // A file has the name of each folder above it, and two of them can be alike.
    tags: [...new Set(texts(metadata.tags))],
    files: (Array.isArray(extra.attachments) ? extra.attachments.map(values) : []).map((file) => ({
      name: text(file.filename) ?? "Attachment",
      mimeType: text(file.mimeType),
      size: number(file.size),
      extracted: file.extracted === true,
      reason: text(file.reason),
      attachmentId: text(file.attachmentId),
      url: text(file.url),
    })),
    listedPeople: listedPeople(metadata.people),
    extras: extraFacts(extra, formats),
    parent: text(extra.parentExternalId),
  };
}

const FILE_STATES: Readonly<Record<string, string>> = {
  "type-excluded": "Type not indexed",
  "size-unknown": "Size unknown",
  "too-large": "Too large",
  encrypted: "Encrypted",
  "no-text": "No text found",
  "extraction-failed": "Extraction failed",
  "download-failed": "Download failed",
  "reference-only": "Link only",
  "unsupported-type": "Unsupported type",
  skipped: "Skipped",
};

/** Whether a file's text can be searched, on its own when it became a document, and why not. */
export const fileState = (file: ListedFile, hasDocument: boolean): string =>
  file.extracted
    ? hasDocument
      ? "Indexed"
      : "Extracted"
    : (FILE_STATES[file.reason ?? "skipped"] ?? "Not indexed");

export interface DocumentFile {
  readonly listed: ListedFile | undefined;
  /** The document the file became, when it has one. */
  readonly document: DocumentAttachment | undefined;
}

/**
 * Every file of a document in the order it lists them, each with the document it became: matched by
 * its identifier, then by its name, and each document used once.
 */
export function documentFiles(
  listed: readonly ListedFile[],
  documents: readonly DocumentAttachment[],
): DocumentFile[] {
  const free = new Set(documents);
  const take = (matching: (document: DocumentAttachment) => boolean) => {
    const found = [...free].find(matching);
    if (found) free.delete(found);
    return found;
  };
  const byId = listed.map((file) =>
    file.attachmentId ? take((each) => each.attachmentId === file.attachmentId) : undefined,
  );
  const files: DocumentFile[] = listed.map((file, index) => ({
    listed: file,
    document: byId[index] ?? take((each) => each.title === file.name),
  }));
  return [...files, ...[...free].map((document) => ({ listed: undefined, document }))];
}

export function fileSymbol(mimeType: string | null | undefined): SymbolName {
  if (mimeType?.startsWith("image/")) return "image";
  if (mimeType?.startsWith("video/")) return "video";
  if (mimeType?.startsWith("audio/")) return "microphone";
  if (mimeType === "text/calendar") return "calendar";
  return "document";
}

const ROLES = [
  "sender",
  "author",
  "organizer",
  "from",
  "recipient",
  "to",
  "cc",
  "attendee",
  "participant",
  "owner",
  "contact",
  "mentioned",
];

export const compareRoles = (left: string, right: string): number => {
  const place = (role: string): number => {
    const index = ROLES.indexOf(role);
    return index < 0 ? ROLES.length : index;
  };
  return place(left) - place(right) || left.localeCompare(right);
};

/** What one person was on a document. */
export function roleLabel(role: string): string {
  if (role === "from") return "Sender";
  if (role === "to") return "Recipient";
  return sentenceCase(role);
}

const roleGroup = (role: string): string => {
  const label = roleLabel(role);
  return ["Recipient", "Attendee", "Participant"].includes(label) ? `${label}s` : label;
};

export interface DocumentPerson {
  readonly id: string;
  readonly name: string;
  readonly isSelf: boolean;
  readonly roles: string;
}

/** One entry for each person, with everything they were on the document. */
export function documentPeople(mentions: readonly Mention[]): DocumentPerson[] {
  const people = new Map<string, { mention: Mention; roles: Set<string> }>();
  for (const mention of mentions) {
    const known = people.get(mention.personId) ?? { mention, roles: new Set<string>() };
    known.roles.add(mention.role);
    people.set(mention.personId, known);
  }
  return [...people.values()].map(({ mention, roles }) => ({
    id: mention.personId,
    name: mention.canonicalName || "Unnamed person",
    isSelf: mention.isSelf === true,
    roles: [...new Set([...roles].sort(compareRoles).map(roleLabel))].join(" · "),
  }));
}

/** "14 Aug 2026", "Aug 2026 – Sep 2026" or "before Aug 2026", as precise as it was written. */
export function resolvedDate(date: ExtractedDate, formats: Formats): string {
  const { resolvedStart: start, resolvedEnd: end, mod } = date;
  if (date.kind === "range" && start && end) {
    return `${calendarDate(formats, start)} – ${calendarDate(formats, end)}`;
  }
  const only = calendarDate(formats, start ?? end ?? "");
  return date.kind === "range" && mod ? `${sentenceCase(mod)} ${only}` : only;
}

/** How a link came to be, when that says more than "links to". */
export const relationship = (linkType: string): string | undefined =>
  linkType === "" || linkType === "references" || linkType === "url"
    ? undefined
    : sentenceCase(linkType.replace(/[_-]/g, " "));
