// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Published membership and folder options, including explicit equivalence groups. */
import { escapeLike } from "../data/repositories/person-match.js";
import { getFilterListAncestors, getFilterListItems } from "./filter-lists.js";
import { compileFieldProbe, type FieldDetail } from "./filter-sql.js";
import { SOURCE_FILTER_MAX_ENTRIES } from "./scope-policy.js";
import {
  FILTER_OPTIONS_PAGE,
  type FilterOptionsRequest,
  type FilterOptionsCursor as Cursor,
  type FilterOptionsPage as OptionsPage,
} from "./filter-picker-types.js";
import type { SourceFilterFields } from "./filter-fields.js";
import type { Db } from "../data/types.js";
import type { FilterRef } from "@omnesis/types";

interface ItemRow {
  device: string;
  id: string;
  label: string;
  parentId: string | null;
  parentLabel: string | null;
  children: number;
  equivalentTo: string | null;
}

/**
 * The last part of a name whose beginning is the name of the node above it:
 * `~/work/atlas-api` under `~/work` is `atlas-api`. A name that does not
 * continue its parent's with a separator is shown whole.
 */
export function shortFilterLabel(label: string, parentLabel: string | undefined): string {
  if (!parentLabel || !label.startsWith(parentLabel)) return label;
  const rest = label.slice(parentLabel.length);
  const trimmed = rest.replace(/^[/\\:]+/, "");
  return trimmed !== "" && trimmed !== rest ? trimmed : label;
}

export function deviceNames(db: Db, ids: readonly string[]): Map<string, string> {
  const names = new Map<string, string>();
  const read = db.prepare<[string], { name: string }>("SELECT name FROM devices WHERE id = ?");
  for (const id of ids) names.set(id, read.get(id)?.name ?? id);
  return names;
}

export function fieldOptions(
  db: Db,
  request: FilterOptionsRequest,
  fields: SourceFilterFields,
  after: Cursor | null,
): OptionsPage | null {
  const probe = compileFieldProbe(request.sourceId, fields, request.field);
  if (probe.unusable !== null) return null;
  const detail = probe.details[0] as FieldDetail;
  const capability = detail.spec.capability;
  // A picker that saves one ref needs separate choices with counts for that ref alone.
  const groupEquivalents = capability === "membership" && request.includeRelatedRefs === true;
  const tree = capability === "tree";
  const deviceScoped = detail.spec.scope === "device";
  const query = (request.q ?? "").trim();

  let device = deviceScoped ? request.device : "";
  if (deviceScoped && device === undefined) {
    const listed = db
      .prepare<[string, string], { device_id: string }>(
        `SELECT device_id FROM source_filter_lists
          WHERE source_id = ? AND field = ? AND generation > 0 ORDER BY device_id`,
      )
      .all(request.sourceId, request.field)
      .map((row) => row.device_id);
    if (listed.length === 1) {
      // One device: its level is not shown, and every entry still names it.
      device = listed[0];
    } else if (query === "" && request.parentId === undefined) {
      // The devices are the top level.
      const names = deviceNames(db, listed);
      const rows = listed
        .map((id) => ({ id, label: names.get(id) ?? id }))
        .sort(
          (a, b) =>
            a.label.localeCompare(b.label, "en", { sensitivity: "base" }) || (a.id < b.id ? -1 : 1),
        )
        .filter(
          (row) =>
            !after || row.label > after.label || (row.label === after.label && row.id > after.id),
        );
      const shown = rows.slice(0, FILTER_OPTIONS_PAGE);
      const last = shown[shown.length - 1];
      return {
        items: shown.map((row) => ({
          ref: { capability, field: request.field, id: "", device: row.id },
          label: row.label,
          shortLabel: row.label,
          count: 0,
          ...(tree ? { hasChildren: true, depth: 0 } : {}),
        })),
        ...(rows.length > FILTER_OPTIONS_PAGE && last
          ? { next: { label: last.label, device: "", id: last.id } }
          : {}),
      };
    }
  }

  const params: Record<string, string | number | null> = {
    sourceId: request.sourceId,
    field: request.field,
    device: device ?? null,
    pattern: `%${escapeLike(query.toLowerCase())}%`,
    parentId: request.parentId ?? null,
    afterLabel: after?.label ?? null,
    afterDevice: after?.device ?? "",
    afterId: after?.id ?? "",
    limit: FILTER_OPTIONS_PAGE + 1,
  };
  // Browsing a tree lists one level; a search, and a plain list, read the whole list.
  const level =
    tree && query === ""
      ? request.parentId === undefined
        ? `AND (i.parent_id IS NULL OR NOT EXISTS (
             SELECT 1 FROM source_filter_items p
              WHERE p.source_id = i.source_id AND p.field = i.field AND p.device_id = i.device_id
                AND p.generation = i.generation AND p.item_id = i.parent_id))`
        : "AND i.parent_id = @parentId"
      : "";
  const equivalent = groupEquivalents
    ? `AND (i.equivalent_to IS NULL OR NOT EXISTS (
    SELECT 1 FROM source_filter_items target
     WHERE target.source_id = i.source_id AND target.field = i.field AND target.device_id = i.device_id
       AND target.generation = i.generation AND target.item_id = i.equivalent_to
       AND target.equivalent_to IS NULL
       AND NOT EXISTS (SELECT 1 FROM source_filter_items child
         WHERE child.source_id = i.source_id AND child.field = i.field AND child.device_id = i.device_id
           AND child.generation = i.generation AND child.equivalent_to = i.item_id)
       AND (SELECT count(*) FROM (SELECT 1 FROM source_filter_items sibling
             WHERE sibling.source_id = target.source_id AND sibling.field = target.field
               AND sibling.device_id = target.device_id AND sibling.generation = target.generation
               AND sibling.equivalent_to = target.item_id LIMIT ${SOURCE_FILTER_MAX_ENTRIES})) < ${SOURCE_FILTER_MAX_ENTRIES}
  ))`
    : "";
  const rows = db
    .prepare<[typeof params], ItemRow>(
      `SELECT i.device_id AS device, i.item_id AS id, i.label AS label, i.parent_id AS parentId,
              (SELECT p.label FROM source_filter_items p
                WHERE p.source_id = i.source_id AND p.field = i.field AND p.device_id = i.device_id
                  AND p.generation = i.generation AND p.item_id = i.parent_id) AS parentLabel, i.equivalent_to AS equivalentTo,
              EXISTS (SELECT 1 FROM source_filter_items c INDEXED BY idx_source_filter_items_parent
                       WHERE c.source_id = i.source_id AND c.field = i.field AND c.device_id = i.device_id
                         AND c.generation = i.generation AND c.parent_id = i.item_id) AS children
         FROM source_filter_lists l
         JOIN source_filter_items i
           ON i.source_id = l.source_id AND i.field = l.field AND i.device_id = l.device_id
          AND i.generation = l.generation
        WHERE l.source_id = @sourceId AND l.field = @field AND l.generation > 0
          AND (@device IS NULL OR l.device_id = @device)
          AND (lower(i.label) LIKE @pattern ESCAPE '\\'
            ${
              groupEquivalents
                ? `OR EXISTS (SELECT 1 FROM source_filter_items alias
               WHERE alias.source_id = i.source_id AND alias.field = i.field AND alias.device_id = i.device_id
                 AND alias.generation = i.generation AND alias.equivalent_to = i.item_id
                 AND lower(alias.label) LIKE @pattern ESCAPE '\\')`
                : ""
            })
          ${level}
          ${equivalent}
          AND (@afterLabel IS NULL
               OR i.label COLLATE NOCASE > @afterLabel
               OR (i.label COLLATE NOCASE = @afterLabel
                   AND (i.device_id > @afterDevice
                        OR (i.device_id = @afterDevice AND i.item_id > @afterId))))
        ORDER BY i.label COLLATE NOCASE, i.device_id, i.item_id
        LIMIT @limit`,
    )
    .all(params);
  const shown = rows.slice(0, FILTER_OPTIONS_PAGE);
  const last = shown[shown.length - 1];
  const browsing = tree && query === "";
  return {
    items: shown.map((row) => {
      const key = { sourceId: request.sourceId, field: request.field, deviceId: row.device };
      const ancestors = tree ? getFilterListAncestors(db, key, row.id).ids : [];
      const parents = tree ? getFilterListItems(db, key, ancestors) : new Map();
      const path = [...ancestors].reverse().map((id) => parents.get(id)?.label ?? id);
      if (tree) path.push(row.label);
      const equivalents =
        groupEquivalents && row.equivalentTo === null
          ? db
              .prepare<[string, string, string, string, number], { id: string }>(
                `SELECT e.item_id AS id FROM source_filter_lists l
           JOIN source_filter_items e ON e.source_id = l.source_id AND e.field = l.field
             AND e.device_id = l.device_id AND e.generation = l.generation
          WHERE l.source_id = ? AND l.field = ? AND l.device_id = ? AND e.equivalent_to = ? AND e.item_id <> e.equivalent_to
            AND NOT EXISTS (SELECT 1 FROM source_filter_items child
              WHERE child.source_id = e.source_id AND child.field = e.field AND child.device_id = e.device_id
                AND child.generation = e.generation AND child.equivalent_to = e.item_id)
          ORDER BY e.item_id LIMIT ?`,
              )
              .all(request.sourceId, request.field, row.device, row.id, SOURCE_FILTER_MAX_ENTRIES)
          : [];
      const relatedRefs: FilterRef[] =
        equivalents.length < SOURCE_FILTER_MAX_ENTRIES
          ? equivalents.map((entry) => ({
              capability,
              field: request.field,
              id: entry.id,
              ...(deviceScoped ? { device: row.device } : {}),
            }))
          : [];
      return {
        ref: {
          capability,
          field: request.field,
          id: row.id,
          ...(deviceScoped ? { device: row.device } : {}),
        },
        ...(relatedRefs.length ? { relatedRefs } : {}),
        label: row.label,
        // Under its parent in the picker a row needs only its own name; a
        // search result stands alone and keeps the whole one.
        shortLabel: browsing
          ? shortFilterLabel(row.label, row.parentLabel ?? undefined)
          : row.label,
        count: 0,
        ...(row.parentId !== null && row.parentLabel !== null ? { parentId: row.parentId } : {}),
        ...(tree
          ? {
              hasChildren: row.children === 1,
              depth: ancestors.length,
              path,
            }
          : {}),
      };
    }),
    ...(rows.length > FILTER_OPTIONS_PAGE && last
      ? { next: { label: last.label, device: last.device, id: last.id } }
      : {}),
  };
}
