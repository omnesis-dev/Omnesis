// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Renders a page's blocks as markdown, and collects what the text alone does
 * not say: the pages and databases it points at, the people it mentions and
 * the files it holds.
 */

import { blockFile, isFileBlock, renderFileBlock } from "./files.js";
import type {
  BlockObjectResponse,
  RichTextItemResponse,
} from "@notionhq/client/build/src/api-endpoints.js";
import type { NotionFile } from "./files.js";

export interface BlockWithChildren {
  block: BlockObjectResponse;
  children: BlockWithChildren[];
}

export interface RenderedBlocks {
  markdown: string;
  /** External ids of the documents the page points at, each once. */
  links: string[];
  /** Notion ids of the users the page mentions, each once. */
  mentionedUserIds: string[];
  /** The files Notion hosts for the page, in reading order. */
  files: NotionFile[];
  /** Notion ids of the pages and databases on the page, which it shows by title. */
  children: string[];
}

interface References {
  links: Set<string>;
  users: Set<string>;
}

const compact = (id: string) => id.replace(/-/g, "");

/**
 * Notion names a standalone page and a database row the same way, so a
 * reference to one is recorded under both ids a page's document can have. The
 * one that does not exist never resolves.
 */
function referToPage(refs: References, pageId: string): void {
  refs.links.add(`page-${compact(pageId)}`);
  refs.links.add(`row-${compact(pageId)}`);
}

function referToDatabase(refs: References, databaseId: string): void {
  refs.links.add(`db-${compact(databaseId)}`);
}

/** Put a marker around the words only: `** word**` is not bold in markdown. */
function wrap(text: string, marker: string): string {
  const [, before, inner, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
  return inner ? `${before}${marker}${inner}${marker}${after}` : text;
}

function richText(items: readonly RichTextItemResponse[] | undefined, refs: References): string {
  return (items ?? [])
    .map((item) => {
      if (item.type === "mention") {
        const { mention } = item;
        if (mention.type === "page") referToPage(refs, mention.page.id);
        else if (mention.type === "database") referToDatabase(refs, mention.database.id);
        else if (mention.type === "user") refs.users.add(mention.user.id);
      }
      let text = item.plain_text;
      const { bold, italic, strikethrough, code } = item.annotations;
      if (code) text = wrap(text, "`");
      if (bold) text = wrap(text, "**");
      if (italic) text = wrap(text, "*");
      if (strikethrough) text = wrap(text, "~~");
      if (item.href) text = `[${text}](${item.href})`;
      return text;
    })
    .join("");
}

function indent(text: string, depth: number): string {
  if (depth === 0) return text;
  const prefix = "  ".repeat(depth);
  return text
    .split("\n")
    .map((line) => (line ? prefix + line : line))
    .join("\n");
}

const quoted = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

function link(
  label: string,
  url: string,
  caption: readonly RichTextItemResponse[] | undefined,
  refs: References,
): string {
  const text = richText(caption, refs);
  return text ? `[${label}](${url}) ${text}` : `[${label}](${url})`;
}

/** `place` is the block's number among the numbered items it stands with. */
function renderBlock(
  node: BlockWithChildren,
  depth: number,
  refs: References,
  place: number,
): string {
  const { block, children } = node;
  const line = (text: string) => `${indent(text, depth)}\n`;
  const nested = () => renderAll(children, depth + 1, refs);
  const following = () => renderAll(children, depth, refs);

  switch (block.type) {
    case "paragraph":
      return line(richText(block.paragraph.rich_text, refs)) + following();

    // A toggle heading holds its section as children.
    case "heading_1":
      return line(`# ${richText(block.heading_1.rich_text, refs)}`) + following();
    case "heading_2":
      return line(`## ${richText(block.heading_2.rich_text, refs)}`) + following();
    case "heading_3":
      return line(`### ${richText(block.heading_3.rich_text, refs)}`) + following();
    case "heading_4":
      return line(`#### ${richText(block.heading_4.rich_text, refs)}`) + following();

    case "bulleted_list_item":
      return line(`- ${richText(block.bulleted_list_item.rich_text, refs)}`) + nested();
    case "numbered_list_item":
      return line(`${place}. ${richText(block.numbered_list_item.rich_text, refs)}`) + nested();
    case "to_do": {
      const box = block.to_do.checked ? "x" : " ";
      return line(`- [${box}] ${richText(block.to_do.rich_text, refs)}`) + nested();
    }
    case "toggle":
      return line(quoted(richText(block.toggle.rich_text, refs))) + nested();

    case "code": {
      const text = block.code.rich_text.map((item) => item.plain_text).join("");
      const caption = richText(block.code.caption, refs);
      // Longer than any run of backticks in the code, which would end it early.
      const runs = (text.match(/`+/g) ?? []).map((run) => run.length);
      const fence = "`".repeat(Math.max(2, ...runs) + 1);
      const code = `${fence}${block.code.language ?? ""}\n${text}\n${fence}`;
      return line(caption ? `${code}\n${caption}` : code);
    }

    case "quote":
      return line(quoted(richText(block.quote.rich_text, refs))) + following();
    case "callout": {
      const { icon } = block.callout;
      const text = richText(block.callout.rich_text, refs);
      return (
        line(quoted(icon?.type === "emoji" ? `${icon.emoji} ${text}`.trimEnd() : text)) +
        following()
      );
    }

    case "divider":
      return line("---");

    case "image":
    case "video":
    case "audio":
    case "pdf":
    case "file":
      return line(renderFileBlock(block));

    case "bookmark":
      return line(link("bookmark", block.bookmark.url, block.bookmark.caption, refs));
    case "embed":
      return line(link("embed", block.embed.url, block.embed.caption, refs));
    case "link_preview":
      return line(link("link preview", block.link_preview.url, undefined, refs));

    case "equation":
      return line(`$$${block.equation.expression}$$`);

    case "table":
      return renderTable(children, block.table.has_column_header, depth, refs);

    // Nested pages and databases are documents of their own. Their titles are
    // named here, and the links connect the documents.
    case "child_page":
      refs.links.add(`page-${compact(block.id)}`);
      return line(`[child page: ${block.child_page.title || "Untitled"}]`);
    case "child_database":
      referToDatabase(refs, block.id);
      return line(`[child database: ${block.child_database.title || "Untitled"}]`);
    case "link_to_page": {
      const target = block.link_to_page;
      if (target.type === "page_id") referToPage(refs, target.page_id);
      else if (target.type === "database_id") referToDatabase(refs, target.database_id);
      return line("[link to page]");
    }

    // Meeting notes: the title, then the summary, notes and transcript blocks.
    case "meeting_notes":
    case "transcription": {
      const notes = block.type === "meeting_notes" ? block.meeting_notes : block.transcription;
      const title = richText(notes.title, refs);
      return (title ? line(`## ${title}`) : "") + following();
    }

    case "template":
      return line(richText(block.template.rich_text, refs)) + following();

    case "synced_block":
    case "column_list":
    case "column":
    case "tab":
      return following();

    default:
      // Breadcrumbs and tables of contents repeat what other blocks say. A
      // block the API does not describe has no text of its own, but what it
      // holds may be readable.
      return following();
  }
}

function renderAll(nodes: readonly BlockWithChildren[], depth: number, refs: References): string {
  let place = 0;
  return nodes
    .map((node) => {
      const { block } = node;
      if (block.type !== "numbered_list_item") place = 0;
      else place = block.numbered_list_item.list_start_index ?? place + 1;
      return renderBlock(node, depth, refs, place);
    })
    .join("");
}

/** Text that keeps to one cell of a markdown table. */
export function tableCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
}

function renderTable(
  rows: readonly BlockWithChildren[],
  hasColumnHeader: boolean,
  depth: number,
  refs: References,
): string {
  const lines: string[] = [];
  for (const [index, { block }] of rows.entries()) {
    if (block.type !== "table_row") continue;
    const cells = block.table_row.cells.map((cell) => tableCell(richText(cell, refs)));
    lines.push(indent(`| ${cells.join(" | ")} |`, depth));
    if (index === 0 && hasColumnHeader) {
      lines.push(indent(`| ${cells.map(() => "---").join(" | ")} |`, depth));
    }
  }
  return `${lines.join("\n")}\n`;
}

/** The Notion-hosted files anywhere in a page, in reading order. */
function collectFiles(nodes: readonly BlockWithChildren[]): NotionFile[] {
  return nodes.flatMap(({ block, children }) => {
    const file = isFileBlock(block) ? blockFile(block) : undefined;
    return [...(file ? [file] : []), ...collectFiles(children)];
  });
}

/** The pages and databases anywhere in a page. */
function collectChildren(nodes: readonly BlockWithChildren[]): string[] {
  return nodes.flatMap(({ block, children }) =>
    block.type === "child_page" || block.type === "child_database"
      ? [block.id]
      : collectChildren(children),
  );
}

export function renderBlocks(nodes: readonly BlockWithChildren[]): RenderedBlocks {
  const refs: References = { links: new Set(), users: new Set() };
  const markdown = renderAll(nodes, 0, refs).trim();
  return {
    markdown,
    links: [...refs.links],
    mentionedUserIds: [...refs.users],
    files: collectFiles(nodes),
    children: collectChildren(nodes),
  };
}
