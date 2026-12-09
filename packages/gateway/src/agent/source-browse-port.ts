// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { setImmediate as yieldToLoop } from "node:timers/promises";
import { filterFieldsFor } from "../access/filter-fields.js";
import { documentAccessGrant } from "../access/document-inclusion.js";
import { filterReadableDocumentIds } from "../access/filter-decision.js";
import { listSources } from "../data/repositories/SourceRepository.js";
import {
  getFilterListAncestors,
  getFilterListDescendants,
  getFilterListItems,
  getFilterListVersion,
  listFilterListDigests,
} from "../data/repositories/SourceFilterListRepository.js";
import type { SourceBrowseInput, SourceBrowsePort } from "@omnesis/agent";
import type { CorpusAuthorization } from "../access/corpus-authorization.js";
import type { AnswerScopeReadObserver } from "../privacy/answer-scope.js";
import type { Db } from "../data/types.js";

const SCAN_PAGE = 200;
const DESCENDANT_LIMIT = 10_000;
interface BrowseDocument {
  seq: number;
  documentId: string;
  title: string | null;
  timestamp: string | null;
  metadata: string;
  streamId: string;
  sourceVersion: number;
}

/** Folder names and membership belong to source declarations, never to document search. */
export function createGatewaySourceBrowsePort(
  db: Db,
  authorization?: CorpusAuthorization,
  observer?: AnswerScopeReadObserver,
): SourceBrowsePort {
  const sources = () =>
    listSources(db).filter((source) => !authorization || authorization.allowsSource(source.id));
  return {
    async browse(input, signal) {
      signal?.throwIfAborted();
      const declarations = sources().flatMap((source) => {
        const profile = filterFieldsFor(db, source.type);
        if (profile.state !== "declared") return [];
        return profile.fields.flatMap((field) => {
          if (field.state !== "ready" || field.filter.capability !== "tree") return [];
          const lists = listFilterListDigests(db, source.id).filter(
            (list) => list.field === field.path,
          );
          return lists.map((list) => ({
            sourceId: source.id,
            sourceType: source.type,
            field: field.path,
            deviceId: list.deviceId,
            noun: field.filter.noun,
            minVersion: field.filter.minVersion,
            valueType: field.type,
          }));
        });
      });
      if (!input.sourceId)
        return {
          sources: declarations.map(
            ({ minVersion: _minVersion, valueType: _valueType, ...entry }) => entry,
          ),
        };
      const matches = declarations.filter(
        (entry) =>
          entry.sourceId === input.sourceId &&
          (input.field === undefined || entry.field === input.field) &&
          (input.deviceId === undefined || entry.deviceId === input.deviceId),
      );
      if (matches.length !== 1)
        return {
          status: "unavailable",
          reason: "Choose one published source, field and device from browse_source discovery.",
          sources: matches,
        };
      const declaration = matches[0]!;
      const key = {
        sourceId: declaration.sourceId,
        field: declaration.field,
        deviceId: declaration.deviceId,
      };
      const version = getFilterListVersion(db, key)!;
      let after: string | number = input.containerId ? 0 : "";
      if (input.after) {
        try {
          const parsed: unknown = JSON.parse(
            Buffer.from(input.after, "base64url").toString("utf8"),
          );
          if (
            !Array.isArray(parsed) ||
            parsed.length !== 8 ||
            parsed[0] !== key.sourceId ||
            parsed[1] !== key.field ||
            parsed[2] !== key.deviceId ||
            parsed[3] !== version.digest ||
            parsed[4] !== (input.containerId ?? null) ||
            parsed[5] !== (input.includeDescendants ? 1 : 0) ||
            parsed[7] !== (input.query?.trim().toLowerCase() ?? "") ||
            (input.containerId
              ? !Number.isSafeInteger(parsed[6]) || parsed[6] < 0
              : typeof parsed[6] !== "string")
          )
            throw new Error("invalid cursor");
          after = parsed[6] as string | number;
        } catch {
          return {
            status: "unavailable",
            reason:
              "The container listing changed or the cursor belongs to another request. Start this listing again without after.",
          };
        }
      }
      const cursor = (last: string | number) =>
        Buffer.from(
          JSON.stringify([
            key.sourceId,
            key.field,
            key.deviceId,
            version.digest,
            input.containerId ?? null,
            input.includeDescendants ? 1 : 0,
            last,
            input.query?.trim().toLowerCase() ?? "",
          ]),
        ).toString("base64url");
      const unchanged = () => getFilterListVersion(db, key)?.digest === version.digest;
      const grant = authorization ? documentAccessGrant(db, authorization) : null;
      let membershipIncomplete = false;
      const scan = async (
        start: number,
        visit: (document: BrowseDocument, memberships: string[]) => boolean,
      ): Promise<{ exhausted: boolean; last: number }> => {
        let last = start;
        for (;;) {
          signal?.throwIfAborted();
          const rows = db
            .prepare<[string, number, number], BrowseDocument>(
              `SELECT rowid AS seq, id AS documentId, title, source_created_at AS timestamp, metadata, stream_id AS streamId, source_version AS sourceVersion
               FROM documents WHERE source_id = ? AND rowid > ? ORDER BY rowid LIMIT ?`,
            )
            .all(key.sourceId, last, SCAN_PAGE);
          const readable = grant
            ? filterReadableDocumentIds(
                db,
                grant,
                rows.map((row) => row.documentId),
              )
            : null;
          for (const row of rows) {
            last = row.seq;
            if (readable && !readable.has(row.documentId)) continue;
            if (key.deviceId && row.streamId !== key.deviceId) continue;
            if (row.sourceVersion < declaration.minVersion) {
              membershipIncomplete = true;
              continue;
            }
            let value: unknown;
            try {
              value = JSON.parse(row.metadata);
              for (const part of key.field.split("."))
                value =
                  value && typeof value === "object"
                    ? (value as Record<string, unknown>)[part]
                    : undefined;
            } catch {
              membershipIncomplete = true;
              continue;
            }
            const ids =
              declaration.valueType === "string"
                ? typeof value === "string"
                  ? [value]
                  : null
                : Array.isArray(value) && value.every((id) => typeof id === "string")
                  ? (value as string[])
                  : null;
            if (!ids) {
              membershipIncomplete = true;
              continue;
            }
            if (!visit(row, ids)) return { exhausted: false, last };
          }
          if (rows.length < SCAN_PAGE) return { exhausted: true, last };
          await yieldToLoop(undefined, { signal });
          if (!unchanged()) return { exhausted: false, last };
        }
      };
      if (input.containerId) {
        const container = getFilterListItems(db, key, [input.containerId]).get(input.containerId);
        if (!container && authorization?.restricted)
          return { ...key, documents: [], membershipIncomplete: false };
        if (!container)
          return {
            status: "unavailable",
            reason: "That container is not in the source's current published list.",
          };
        const descendants = input.includeDescendants
          ? getFilterListDescendants(db, key, input.containerId, DESCENDANT_LIMIT)
          : { ids: [], truncated: false };
        if (descendants.truncated)
          return {
            status: "unavailable",
            reason:
              "This tree is too large for one browse. Choose a narrower container or set includeDescendants to false.",
          };
        const accepted = new Set([input.containerId, ...descendants.ids]);
        const documents: Array<{ documentId: string; title?: string; timestamp?: string }> = [];
        const result = await scan(after as number, (document, memberships) => {
          if (!memberships.some((id) => accepted.has(id))) return true;
          observer?.recordDocuments([document.documentId]);
          documents.push({
            documentId: document.documentId,
            ...(document.title ? { title: document.title } : {}),
            ...(document.timestamp ? { timestamp: document.timestamp } : {}),
          });
          return documents.length < input.limit;
        });
        if (!unchanged())
          return {
            status: "unavailable",
            reason: "The container listing changed. Start this listing again.",
          };
        return {
          ...key,
          ...(!authorization?.restricted || documents.length > 0 ? { container } : {}),
          documents,
          membershipIncomplete,
          ...(result.exhausted ? {} : { nextAfter: cursor(result.last) }),
        };
      }
      const query = input.query?.trim().toLowerCase() ?? "";
      if (authorization?.restricted) {
        type VisibleContainer = {
          id: string;
          label: string;
          parentId: string | null;
          witness: string;
        };
        const visible = new Map<string, VisibleContainer>();
        const cache = new Map<
          string,
          Array<{ id: string; label: string; parentId: string | null }>
        >();
        await scan(0, (document, memberships) => {
          for (const id of memberships) {
            let lineage = cache.get(id);
            if (!lineage) {
              const ancestors = getFilterListAncestors(db, key, id);
              if (!ancestors.complete) membershipIncomplete = true;
              lineage = [...getFilterListItems(db, key, [id, ...ancestors.ids]).values()];
              cache.set(id, lineage);
              if (cache.size > 512) cache.delete(cache.keys().next().value!);
            }
            for (const entry of lineage) {
              if (entry.id <= (after as string) || !entry.label.toLowerCase().includes(query))
                continue;
              if (!visible.has(entry.id))
                visible.set(entry.id, { ...entry, witness: document.documentId });
              if (visible.size > input.limit + 1)
                visible.delete([...visible.keys()].sort().at(-1)!);
            }
          }
          return true;
        });
        if (!unchanged())
          return {
            status: "unavailable",
            reason: "The container listing changed. Start this listing again.",
          };
        const ordered = [...visible.values()].sort((left, right) =>
          left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
        );
        const page = ordered.slice(0, input.limit);
        observer?.recordDocuments(page.map((entry) => entry.witness));
        return {
          ...key,
          containers: page.map(({ witness: _witness, ...entry }) => entry),
          membershipIncomplete,
          ...(ordered.length > input.limit ? { nextAfter: cursor(page.at(-1)!.id) } : {}),
        };
      }
      const containers: Array<{ id: string; label: string; parentId: string | null }> = [];
      let scannedAfter = after as string;
      const readContainers = db.prepare<
        [string, string, string, string, number],
        { id: string; label: string; parentId: string | null }
      >(
        `SELECT i.item_id AS id, i.label, i.parent_id AS parentId FROM source_filter_lists l JOIN source_filter_items i
           ON i.source_id = l.source_id AND i.field = l.field AND i.device_id = l.device_id AND i.generation = l.generation
          WHERE l.source_id = ? AND l.field = ? AND l.device_id = ? AND i.item_id > ?
          ORDER BY i.item_id LIMIT ?`,
      );
      for (;;) {
        signal?.throwIfAborted();
        const rows = readContainers.all(
          key.sourceId,
          key.field,
          key.deviceId,
          scannedAfter,
          SCAN_PAGE,
        );
        for (const row of rows) {
          scannedAfter = row.id;
          if (row.label.toLowerCase().includes(query)) containers.push(row);
          if (containers.length > input.limit) break;
        }
        if (containers.length > input.limit || rows.length < SCAN_PAGE) break;
        await yieldToLoop(undefined, { signal });
        if (!unchanged())
          return {
            status: "unavailable",
            reason: "The container listing changed. Start this listing again.",
          };
      }
      const more = containers.length > input.limit;
      const page = containers.slice(0, input.limit);
      if (!unchanged())
        return {
          status: "unavailable",
          reason: "The container listing changed. Start this listing again.",
        };
      return {
        ...key,
        containers: page,
        membershipIncomplete,
        ...(more && page.length ? { nextAfter: cursor(page.at(-1)!.id) } : {}),
      };
    },
  };
}
