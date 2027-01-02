// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { computeContentHash } from "@omnesis/core";
import { type AnalyticsTableSchema } from "@omnesis/source-sdk";
import {
  type ProviderId,
  type SourceId,
  type DocumentInput,
  type PersonMention,
} from "@omnesis/types";
import { tableCell, type RenderedBlocks } from "./blocks.js";
import type {
  PageObjectResponse,
  DataSourceObjectResponse,
  PartialUserObjectResponse,
} from "@notionhq/client/build/src/api-endpoints.js";
import type { UserMap } from "./types.js";

// ── Helpers ────────────────────────────────────────────────────────

/**
 * Extract the title from a Notion page by finding the first property
 * with type "title" and concatenating its plain_text runs.
 */
export function extractPageTitle(page: PageObjectResponse): string {
  for (const prop of Object.values(page.properties)) {
    if (prop.type === "title") {
      const text = prop.title.map((t) => t.plain_text).join("");
      if (text) return text;
    }
  }
  return "Untitled";
}

/**
 * Extract the title from a Notion database object.
 */
function extractDatabaseTitle(database: DataSourceObjectResponse): string {
  const text = database.title.map((t) => t.plain_text).join("");
  return text || "Untitled";
}

function parentPageId(database: DataSourceObjectResponse): string | undefined {
  const parent =
    (database as unknown as { database_parent?: { type: string; page_id?: string } })
      .database_parent ??
    (database as unknown as { parent?: { type: string; page_id?: string } }).parent;
  return parent?.type === "page_id" ? parent.page_id : undefined;
}

/**
 * Extract a display name from a partial user object.
 * Notion API returns `{ id, object: "user" }` for page-level created_by /
 * last_edited_by — no name. A user nobody can name is not a person to list.
 */
function userName(user: PartialUserObjectResponse, userMap?: UserMap): string | undefined {
  // Try the user map first (resolved from /users API)
  if (userMap) {
    const resolved = userMap.get(user.id);
    if (resolved?.name) return resolved.name;
  }
  // Fall back to inline name if the API returned a full user object
  if ("name" in user && typeof user.name === "string" && user.name) {
    return user.name;
  }
  return undefined;
}

function userEmail(user: PartialUserObjectResponse, userMap?: UserMap): string | undefined {
  return userMap?.get(user.id)?.email;
}

/**
 * Build PersonMention array from the `created_by` / `last_edited_by` partial
 * user objects on a Notion page or database, and the users it mentions. Both response shapes carry the
 * same `PartialUserObjectResponse` for these fields, so one extractor handles
 * both.
 */
function extractPeople(
  source: Pick<PageObjectResponse, "created_by" | "last_edited_by">,
  userMap?: UserMap,
  mentionedUserIds: readonly string[] = [],
): PersonMention[] {
  const people: PersonMention[] = [];

  const createdBy = source.created_by;
  const author = userName(createdBy, userMap);
  const createdByEmail = userEmail(createdBy, userMap);
  if (author) {
    people.push({
      role: "author",
      name: author,
      emails: createdByEmail ? [createdByEmail] : [],
      phones: [],
    });
  }

  const editedBy = source.last_edited_by;
  const editor = userName(editedBy, userMap);
  if (editor && editedBy.id !== createdBy.id) {
    const editedByEmail = userEmail(editedBy, userMap);
    people.push({
      role: "mentioned",
      name: editor,
      emails: editedByEmail ? [editedByEmail] : [],
      phones: [],
    });
  }

  // Only the workspace's users can be named; an id alone is nobody.
  for (const id of new Set(mentionedUserIds)) {
    const user = userMap?.get(id);
    if (!user || id === createdBy.id || id === editedBy.id) continue;
    people.push({
      role: "mentioned",
      name: user.name,
      emails: user.email ? [user.email] : [],
      phones: [],
    });
  }

  return people;
}

/**
 * The loosely-typed parent every Notion object carries. A page parented by a
 * data source (API 2025-09-03 onward) names both the data source and the
 * database that holds it, so a row keeps its database whichever shape the
 * parent takes.
 */
type NotionParent = {
  type?: string;
  page_id?: string;
  database_id?: string;
  data_source_id?: string;
  block_id?: string;
};

function parentOf(source: { parent?: unknown }): NotionParent | undefined {
  return source.parent as NotionParent | undefined;
}

/**
 * The id of the database a row lives in. A `database_id` parent names it
 * directly; a `data_source_id` parent carries it beside the data source id.
 * `fallback` is the database the caller walked to reach the row, used only
 * when the parent itself does not name one.
 */
function extractParentDatabaseId(page: PageObjectResponse, fallback?: string): string | undefined {
  const parent = parentOf(page);
  if (parent?.type === "database_id" || parent?.type === "data_source_id") {
    return parent.database_id ?? fallback;
  }
  return undefined;
}

/** The data source a row lives in, from its parent or else the one the caller walked. */
function extractParentDataSourceId(
  page: PageObjectResponse,
  fallback?: string,
): string | undefined {
  const parent = parentOf(page);
  if (parent?.type === "data_source_id") return parent.data_source_id ?? fallback;
  if (parent?.type === "database_id") return fallback;
  return undefined;
}

/** The id of the object's immediate parent, whatever kind it is; absent at the workspace root. */
function immediateParentId(source: { parent?: unknown }): string | undefined {
  const parent = parentOf(source);
  switch (parent?.type) {
    case "page_id":
      return parent.page_id;
    case "database_id":
      return parent.database_id;
    case "data_source_id":
      return parent.data_source_id;
    case "block_id":
      return parent.block_id;
    default:
      return undefined;
  }
}

/**
 * The structured facts every Notion document carries beside its
 * type-specific ones: where the object sits, when and by whom it was last
 * touched, and whether it is archived or in the trash. The `*BySelf` flags are
 * present only when the integration's owner is known.
 */
function commonExtra(
  source: Pick<PageObjectResponse, "created_by" | "last_edited_by" | "last_edited_time"> & {
    parent?: unknown;
    archived?: boolean;
    is_archived?: boolean;
    in_trash?: boolean;
  },
  selfUserId?: string,
): Record<string, unknown> {
  const parentId = immediateParentId(source);
  return {
    ...(parentId ? { parentId } : {}),
    lastEditedTime: source.last_edited_time,
    archived: Boolean(source.archived ?? source.is_archived),
    inTrash: Boolean(source.in_trash),
    createdByUserId: source.created_by.id,
    lastEditedByUserId: source.last_edited_by.id,
    ...(selfUserId
      ? {
          createdBySelf: source.created_by.id === selfUserId,
          lastEditedBySelf: source.last_edited_by.id === selfUserId,
        }
      : {}),
  };
}

/** The users named in a row's people properties. */
function peopleInProperties(page: PageObjectResponse): string[] {
  return Object.values(page.properties).flatMap((property) =>
    property.type === "people" ? property.people.map((person) => person.id) : [],
  );
}

/** The rows a row's relations point at, by external id. */
function relatedRows(page: PageObjectResponse): string[] {
  return Object.values(page.properties).flatMap((property) =>
    property.type === "relation" ? property.relation.map(({ id }) => rowExternalId(id)) : [],
  );
}

// ── Public API ─────────────────────────────────────────────────────

/** What a page's blocks say, as its document needs it. */
export type PageBody = Pick<RenderedBlocks, "markdown" | "links" | "mentionedUserIds">;

/** The external id of a standalone page's document. */
export function pageExternalId(pageId: string): string {
  return `page-${pageId.replace(/-/g, "")}`;
}

/**
 * Convert a standalone Notion page into a DocumentInput.
 */
export function pageToDocument(
  page: PageObjectResponse,
  body: PageBody,
  sourceId: SourceId,
  providerId: ProviderId,
  userMap?: UserMap,
  selfUserId?: string,
): DocumentInput {
  const title = extractPageTitle(page);
  const { markdown } = body;

  const extra: Record<string, unknown> = {
    notionId: page.id,
    parentType: page.parent.type,
    ...commonExtra(page, selfUserId),
  };
  if (body.links.length > 0) extra.links = body.links;

  return {
    externalId: pageExternalId(page.id),
    title,
    content: markdown,
    contentHash: computeContentHash(markdown),
    providerId,
    sourceId,
    metadata: {
      documentType: "document",
      sourceUrl: page.url,
      people: extractPeople(page, userMap, body.mentionedUserIds),
      extra,
    },
    sourceCreatedAt: page.created_time,
    sourceUpdatedAt: page.last_edited_time,
  };
}

/** The external id of a database's summary document. */
export function databaseExternalId(databaseId: string): string {
  return `db-${databaseId.replace(/-/g, "")}`;
}

/** What a property holds: its type, the choices it offers and what its author says of it. */
function describeProperty(property: DataSourceObjectResponse["properties"][string]): string {
  const options =
    property.type === "select"
      ? property.select.options
      : property.type === "multi_select"
        ? property.multi_select.options
        : property.type === "status"
          ? property.status.options
          : [];
  const choices = options.length > 0 ? ` (${options.map(({ name }) => name).join(", ")})` : "";
  return `${property.type}${choices}${property.description ? `: ${property.description}` : ""}`;
}

/**
 * Convert a Notion database into a summary DocumentInput that makes
 * the database discoverable via search.
 */
export function databaseSummaryToDocument(
  database: DataSourceObjectResponse,
  schema: AnalyticsTableSchema,
  sourceId: SourceId,
  providerId: ProviderId,
  userMap?: UserMap,
  selfUserId?: string,
  /** The id it goes by, when it is not the database's own. */
  databaseId: string = database.parent?.database_id ?? database.id,
): DocumentInput {
  const title = extractDatabaseTitle(database);
  const description = (database.description ?? []).map((t) => t.plain_text).join("");

  // Build property table rows from the database schema definition
  const propertyRows = Object.entries(database.properties)
    .map(([name, prop]) => `| ${tableCell(name)} | ${tableCell(describeProperty(prop))} |`)
    .join("\n");

  const columnCount = Object.keys(database.properties).length;

  const content = [
    `# ${title}`,
    "",
    ...(description ? [description, ""] : []),
    `Notion database with ${columnCount} properties.`,
    "",
    "| Property | Type |",
    "|---|---|",
    propertyRows,
    "",
    `**DuckDB table:** \`${schema.tableName}\``,
    "",
    `Query with: \`omnesis sql "SELECT * FROM ${schema.tableName} LIMIT 10"\``,
  ].join("\n");

  const extra: Record<string, unknown> = {
    notionId: databaseId,
    duckdbTable: schema.tableName,
    ...commonExtra(database, selfUserId),
  };

  // When the database lives under a Notion page, emit a reference-graph link
  // to that parent page so the link extractor wires the two together.
  // Mirror the `page-{notionIdNoDashes}` shape used by `pageToDocument`.
  const pageId = parentPageId(database);
  if (pageId) {
    extra.links = [`page-${pageId.replace(/-/g, "")}`];
  }

  return {
    externalId: databaseExternalId(databaseId),
    title: `[Db] ${title}`,
    content,
    contentHash: computeContentHash(content),
    providerId,
    sourceId,
    metadata: {
      documentType: "document",
      sourceUrl: database.url,
      tags: ["notion-database"],
      people: extractPeople(database, userMap),
      extra,
    },
    sourceCreatedAt: database.created_time,
    sourceUpdatedAt: database.last_edited_time,
  };
}

/**
 * The external id of a database row's document.
 *
 * Named here, beside the document that carries it, because the snapshot has to
 * name rows the walk saw but did not ingest — a reference object with no
 * properties, a row aged out of the retention window — and a second spelling of
 * this rule would be one the snapshot and the document could disagree on.
 */
export function rowExternalId(pageId: string): string {
  return `row-${pageId.replace(/-/g, "")}`;
}

/**
 * Convert a Notion database row (page inside a database) into a DocumentInput:
 * its properties as a table, then what is written on its page.
 *
 * @param page - The page object from the Notion API
 * @param propertySummary - Pre-extracted property name→value pairs for display
 * @param dbTitle - Title of the parent database, used as a prefix
 */
export function databaseRowToDocument(
  page: PageObjectResponse,
  propertySummary: Array<{ name: string; value: string }>,
  dbTitle: string,
  sourceId: SourceId,
  providerId: ProviderId,
  userMap?: UserMap,
  /** What the caller knows beyond the row's own parent. */
  opts: { selfUserId?: string; databaseId?: string; dataSourceId?: string; body?: PageBody } = {},
): DocumentInput {
  const rowTitle = extractPageTitle(page);
  const title = `${dbTitle} > ${rowTitle}`;

  const propertyRows = propertySummary
    .map((p) => `| ${tableCell(p.name)} | ${tableCell(p.value)} |`)
    .join("\n");

  const properties = ["| Property | Value |", "|---|---|", propertyRows].join("\n");
  const content = opts.body?.markdown ? `${properties}\n\n${opts.body.markdown}` : properties;
  const links = [...new Set([...relatedRows(page), ...(opts.body?.links ?? [])])];

  return {
    externalId: rowExternalId(page.id),
    title,
    content,
    contentHash: computeContentHash(content),
    providerId,
    sourceId,
    metadata: {
      documentType: "document",
      sourceUrl: page.url,
      people: extractPeople(page, userMap, [
        ...peopleInProperties(page),
        ...(opts.body?.mentionedUserIds ?? []),
      ]),
      extra: {
        notionId: page.id,
        notionDatabaseId: extractParentDatabaseId(page, opts.databaseId),
        dataSourceId: extractParentDataSourceId(page, opts.dataSourceId),
        ...commonExtra(page, opts.selfUserId),
        ...(links.length > 0 ? { links } : {}),
      },
    },
    sourceCreatedAt: page.created_time,
    sourceUpdatedAt: page.last_edited_time,
  };
}
