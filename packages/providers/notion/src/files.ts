// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The files Notion keeps for a page: what a block or a `files` property says
 * of each, and how a page's text names them.
 *
 * Notion gives such a file a signed address that lasts an hour and differs on
 * every read, so the address only ever serves to download the file at once. It
 * is not written into a document, and a file is named by the block or property
 * that holds it.
 */

import { createHash } from "node:crypto";
import type {
  BlockObjectResponse,
  PageObjectResponse,
} from "@notionhq/client/build/src/api-endpoints.js";

export type NotionFileKind = "image" | "video" | "audio" | "pdf" | "file";

/** A file hosted by Notion, as one read of its page found it. */
export interface NotionFile {
  /** Names the file among those of its page, the same on every read. */
  key: string;
  kind: NotionFileKind;
  name: string;
  /** The signed address; good for about an hour. */
  url: string;
  /** Changes when another file takes this one's place under the same key. */
  version: string;
  caption?: string;
  /** When the block holding the file was made, ISO 8601. */
  addedAt?: string;
}

type FileBlock = Extract<BlockObjectResponse, { type: NotionFileKind }>;
/** What every kind of file block holds; only a `file` block has a name. */
type FileBlockContent = {
  name?: string;
  caption: { plain_text: string }[];
} & (
  | { type: "external"; external: { url: string } }
  | { type: "file"; file: { url: string; expiry_time: string } }
);

export function isFileBlock(block: BlockObjectResponse): block is FileBlock {
  return (
    block.type === "image" ||
    block.type === "video" ||
    block.type === "audio" ||
    block.type === "pdf" ||
    block.type === "file"
  );
}

function contentOf(block: FileBlock): FileBlockContent {
  return (block as unknown as Record<string, FileBlockContent>)[block.type]!;
}

function captionOf(content: FileBlockContent): string {
  return oneLine((content.caption ?? []).map((run) => run.plain_text).join(""));
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The file's own name at the end of its address. */
function nameInUrl(url: string): string {
  const last = pathOf(url).split("/").pop() ?? "";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function pathOf(url: string): string {
  return URL.parse(url)?.pathname ?? "";
}

/** The part of the address that stays while the file does: everything but the signature. */
function versionOf(url: string): string {
  return digest(pathOf(url));
}

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 32);
}

/** The Notion-hosted file of a block; undefined for a link to a file elsewhere. */
export function blockFile(block: FileBlock): NotionFile | undefined {
  const content = contentOf(block);
  if (content.type !== "file") return undefined;
  const { url } = content.file;
  const caption = captionOf(content);
  return {
    key: block.id.replace(/-/g, ""),
    kind: block.type,
    name: oneLine(content.name ?? "") || oneLine(nameInUrl(url)) || block.type,
    url,
    version: versionOf(url),
    ...(caption ? { caption } : {}),
    addedAt: block.created_time,
  };
}

/**
 * The line that stands for a file block in its page. A file elsewhere keeps
 * its link; one hosted by Notion is named, since its address never repeats.
 */
export function renderFileBlock(block: FileBlock): string {
  const content = contentOf(block);
  const file = blockFile(block);
  const caption = captionOf(content);
  let line: string;
  if (file) {
    line = file.name === block.type ? `[${block.type}]` : `[${block.type}: ${file.name}]`;
  } else {
    const url = content.type === "external" ? content.external.url : "";
    const label = oneLine(content.name ?? "") || block.type;
    line = `${block.type === "image" ? "!" : ""}[${label}](${url})`;
  }
  return caption ? `${line} ${caption}` : line;
}

/** The Notion-hosted files in the `files` properties of a database row. */
export function propertyFiles(page: PageObjectResponse): NotionFile[] {
  const files: NotionFile[] = [];
  for (const property of Object.values(page.properties)) {
    if (property.type !== "files") continue;
    const seen = new Map<string, number>();
    for (const entry of property.files) {
      if (entry.type !== "file") continue;
      const name = oneLine(entry.name ?? "") || oneLine(nameInUrl(entry.file.url)) || "file";
      // Twins are told apart by their order, so removing or moving another
      // file of the property leaves this one's key alone.
      const twin = seen.get(name) ?? 0;
      seen.set(name, twin + 1);
      files.push({
        key: digest(`${property.id}\n${name}\n${twin}`),
        kind: "file",
        name,
        url: entry.file.url,
        version: versionOf(entry.file.url),
      });
    }
  }
  return files;
}
