// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Extracts values from Notion page properties into flat records
 * suitable for DuckDB analytics ingestion.
 */

import { mapPropertyColumns } from "./schema-mapper.js";
import type {
  PageObjectResponse,
  DataSourceObjectResponse,
} from "@notionhq/client/build/src/api-endpoints.js";
import type { AnalyticsTableSchema } from "@omnesis/source-sdk";
import type { UserMap } from "./types.js";

// ── Types ──────────────────────────────────────────────────────────────

type PageProperty = PageObjectResponse["properties"][string];

// ── Single Property Extraction ─────────────────────────────────────────

/**
 * Extract a scalar (or array) value from a single Notion page property.
 * Returns the appropriate JS primitive/array for the property type.
 */
export function extractPropertyValue(property: PageProperty, users?: UserMap): unknown {
  switch (property.type) {
    case "title":
      return property.title.map((t) => t.plain_text).join("") || null;

    case "rich_text":
      return property.rich_text.map((t) => t.plain_text).join("") || null;

    case "number":
      return property.number;

    case "checkbox":
      return property.checkbox;

    case "select":
      return property.select?.name ?? null;

    case "multi_select":
      return property.multi_select.map((s) => s.name);

    case "status":
      return property.status?.name ?? null;

    case "date":
      return property.date
        ? { start: property.date.start ?? null, end: property.date.end ?? null }
        : { start: null, end: null };

    case "people":
      return property.people.map((p) => userName(p, users));

    case "relation":
      return property.relation.map((r) => r.id.replace(/-/g, ""));

    case "url":
      return property.url;

    case "email":
      return property.email;

    case "phone_number":
      return property.phone_number;

    case "created_time":
      return property.created_time;

    case "last_edited_time":
      return property.last_edited_time;

    case "created_by":
      return userName(property.created_by, users);

    case "last_edited_by":
      return userName(property.last_edited_by, users);

    case "formula":
      return extractFormulaValue(property.formula);

    case "rollup":
      return JSON.stringify(property.rollup, withoutSignedAddress);

    case "files":
      // A file Notion hosts is given by name: its address differs on every
      // read and is dead within the hour.
      return property.files
        .map((f) => (f.type === "external" ? f.external.url : f.name))
        .filter(Boolean);

    case "unique_id": {
      const uid = property.unique_id;
      if (uid.number == null) return null;
      return uid.prefix ? `${uid.prefix}-${uid.number}` : String(uid.number);
    }

    case "place":
      return property.place
        ? [property.place.name, property.place.address].filter(Boolean).join(", ") ||
            `${property.place.lat}, ${property.place.lon}`
        : null;

    default:
      return null;
  }
}

/** Notion names some users only by id; the workspace's list knows the rest. */
function userName(user: { id: string; name?: string | null }, users?: UserMap): string {
  return user.name || users?.get(user.id)?.name || "Unknown";
}

/**
 * `JSON.stringify` replacer that leaves out the signed address of a file
 * Notion hosts, which differs on every read. The file's name stays beside it.
 */
function withoutSignedAddress(_key: string, value: unknown): unknown {
  const signed = typeof value === "object" && value !== null && "expiry_time" in value;
  return signed ? undefined : value;
}

// ── Formula Helper ─────────────────────────────────────────────────────

function extractFormulaValue(formula: {
  type: string;
  string?: string | null;
  number?: number | null;
  boolean?: boolean | null;
  date?: { start: string; end: string | null } | null;
}): string | null {
  switch (formula.type) {
    case "string":
      return formula.string ?? null;
    case "number":
      return formula.number != null ? String(formula.number) : null;
    case "boolean":
      return formula.boolean != null ? String(formula.boolean) : null;
    case "date":
      return formula.date?.start ?? null;
    default:
      return null;
  }
}

// ── Property → Column Name Map ─────────────────────────────────────────

/**
 * Build a map from Notion property name to sanitized DuckDB column name.
 * Reads the schema mapper's own column assignment, so every key a row
 * record carries is a column of the table the schema declared.
 */
export function buildPropertyColumnMap(database: DataSourceObjectResponse): Map<string, string> {
  return new Map(
    mapPropertyColumns(database).map(({ propName, mapped }) => [propName, mapped.columnName]),
  );
}

// ── Row Record Extraction ──────────────────────────────────────────────

/**
 * Extract a flat record from a Notion page, ready for DuckDB upsert.
 * System columns are always included; property columns are mapped via
 * the provided propertyColumnMap.
 */
export function extractRowRecord(
  page: PageObjectResponse,
  _schema: AnalyticsTableSchema,
  propertyColumnMap: Map<string, string>,
  users?: UserMap,
): Record<string, unknown> {
  const record: Record<string, unknown> = {
    id: page.id.replace(/-/g, ""),
    notion_url: page.url,
    created_time: page.created_time,
    last_edited_time: page.last_edited_time,
  };

  for (const [propName, property] of Object.entries(page.properties)) {
    const colName = propertyColumnMap.get(propName);
    if (!colName) continue;

    const value = extractPropertyValue(property, users);

    // Date properties split into two columns
    if (property.type === "date") {
      const dateVal = value as { start: string | null; end: string | null } | null;
      record[`${colName}_start`] = dateVal?.start ?? null;
      record[`${colName}_end`] = dateVal?.end ?? null;
    } else {
      record[colName] = value;
    }
  }

  return record;
}

// ── Human-Readable Summary ─────────────────────────────────────────────

/**
 * Produce a human-readable map of property name to string value.
 * Useful for building searchable document content from page properties.
 */
export function summarizeProperties(
  page: PageObjectResponse,
  names: KnownNames = {},
): Record<string, string> {
  const summary: Record<string, string> = {};

  for (const [propName, property] of Object.entries(page.properties)) {
    const str = stringifyValue(property, names);
    if (str) summary[propName] = str;
  }

  return summary;
}

// ── Stringify Helper ───────────────────────────────────────────────────

/** Names for what Notion gives as an id. */
export interface KnownNames {
  users?: UserMap;
  /** Titles of other pages, by id without hyphens. */
  titles?: ReadonlyMap<string, string>;
}

function stringifyValue(property: PageProperty, names: KnownNames): string {
  if (property.type === "relation") {
    return property.relation
      .map(({ id }) => names.titles?.get(id.replace(/-/g, "")) || id.replace(/-/g, ""))
      .join(", ");
  }
  if (property.type === "rollup") return stringifyRollup(property.rollup, names);

  if (property.type === "files") {
    return property.files
      .map((f) => {
        if (f.type !== "external") return f.name;
        const { url } = f.external;
        return f.name && f.name !== url ? `[${f.name}](${url})` : url;
      })
      .filter(Boolean)
      .join(", ");
  }

  const value = extractPropertyValue(property, names.users);
  if (value == null) return "";

  if (Array.isArray(value)) {
    return value.length > 0 ? value.join(", ") : "";
  }

  if (property.type === "date") {
    const d = value as { start: string | null; end: string | null };
    if (!d.start) return "";
    return d.end ? `${d.start} - ${d.end}` : d.start;
  }

  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }

  return String(value);
}

function stringifyRollup(
  rollup: Extract<PageProperty, { type: "rollup" }>["rollup"],
  names: KnownNames,
): string {
  switch (rollup.type) {
    case "number":
      return rollup.number == null ? "" : String(rollup.number);
    case "date": {
      const { start, end } = rollup.date ?? {};
      return [start, end].filter(Boolean).join(" - ");
    }
    case "array":
      return rollup.array
        .map((item) => stringifyValue(item as PageProperty, names))
        .filter(Boolean)
        .join(", ");
    default:
      return "";
  }
}
