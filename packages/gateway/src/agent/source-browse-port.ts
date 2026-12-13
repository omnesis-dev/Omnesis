// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { setImmediate as yieldToLoop } from "node:timers/promises";
import { filterFieldsFor } from "../access/filter-fields.js";
import { listSources } from "../data/repositories/SourceRepository.js";
import {
  getFilterListVersion,
  listFilterListDigests,
} from "../data/repositories/SourceFilterListRepository.js";
import { serializeCorpusAuthorization } from "../access/corpus-authorization.js";
import { directReadPort } from "../scheduler/read-port.js";
import {
  SOURCE_BROWSE_READS,
  type SourceBrowseDocument,
  type SourceBrowseName,
  type SourceBrowseReads,
} from "./source-browse-reads.js";
import type { SourceBrowsePort } from "@omnesis/agent";
import type { CorpusAuthorization } from "../access/corpus-authorization.js";
import type { AnswerScopeReadObserver } from "../privacy/answer-scope.js";
import type { Db } from "../data/types.js";

const SCAN_PAGE = 200;
/** Folder names and membership belong to source declarations, never to document search. */
export function createGatewaySourceBrowsePort(
  db: Db,
  authorization?: CorpusAuthorization,
  observer?: AnswerScopeReadObserver,
  reads: SourceBrowseReads = directReadPort(SOURCE_BROWSE_READS, db),
): SourceBrowsePort {
  const serializedAuthorization = authorization
    ? serializeCorpusAuthorization(authorization)
    : undefined;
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
      const version = getFilterListVersion(db, key);
      if (!version)
        return {
          status: "unavailable",
          reason: "The container listing is unavailable. Start this listing again.",
        };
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
      let membershipIncomplete = false;
      const scan = async (
        start: number,
        visit: (document: SourceBrowseDocument, memberships: string[]) => boolean,
        visitNames?: (entries: SourceBrowseName[]) => void,
      ): Promise<{ exhausted: boolean; last: number }> => {
        let last = start;
        for (;;) {
          signal?.throwIfAborted();
          const page = await reads.sourceBrowseDocumentPage({
            key,
            after: last,
            minVersion: declaration.minVersion,
            valueType: declaration.valueType,
            ...(serializedAuthorization ? { authorization: serializedAuthorization } : {}),
            ...(visitNames
              ? {
                  names: {
                    after: after as string,
                    query: input.query?.trim().toLowerCase() ?? "",
                    limit: input.limit,
                  },
                }
              : {}),
          });
          signal?.throwIfAborted();
          membershipIncomplete ||= page.membershipIncomplete;
          visitNames?.(page.candidates);
          for (const row of page.documents) {
            if (!visit(row, row.memberships)) return { exhausted: false, last: row.seq };
          }
          last = page.last;
          if (page.exhausted) return { exhausted: true, last };
          await yieldToLoop(undefined, { signal });
          if (!unchanged()) return { exhausted: false, last };
        }
      };
      const restrictedUnavailable = () => ({
        status: "unavailable",
        reason: "That container is unavailable.",
      });
      if (input.containerId) {
        const { container, descendants } = await reads.sourceBrowseContainer(
          key,
          input.containerId,
          input.includeDescendants,
        );
        signal?.throwIfAborted();
        if (!container && authorization?.restricted) return restrictedUnavailable();
        if (!container && !descendants.truncated)
          return {
            status: "unavailable",
            reason: "That container is not in the source's current published list.",
          };
        if (descendants.truncated && authorization?.restricted) return restrictedUnavailable();
        if (descendants.truncated)
          return {
            status: "unavailable",
            reason:
              "This tree is too large for one browse. Choose a narrower container or set includeDescendants to false.",
          };
        const accepted = new Set([input.containerId, ...descendants.ids]);
        const documents: Array<{
          seq: number;
          documentId: string;
          title?: string;
          timestamp?: string;
        }> = [];
        await scan(after as number, (document, memberships) => {
          if (!memberships.some((id) => accepted.has(id))) return true;
          documents.push({
            seq: document.seq,
            documentId: document.documentId,
            ...(document.title ? { title: document.title } : {}),
            ...(document.timestamp ? { timestamp: document.timestamp } : {}),
          });
          return documents.length <= input.limit;
        });
        if (!unchanged())
          return {
            status: "unavailable",
            reason: "The container listing changed. Start this listing again.",
          };
        if (authorization?.restricted && documents.length === 0) return restrictedUnavailable();
        // One additional authorized match proves a continuation exists; an exhausted
        // final page has no cursor, even when many unreadable rows follow it.
        const page = documents.slice(0, input.limit);
        observer?.recordDocuments(page.map((document) => document.documentId));
        return {
          ...key,
          container,
          documents: page.map(({ seq: _seq, ...document }) => document),
          membershipIncomplete,
          ...(documents.length > input.limit ? { nextAfter: cursor(page.at(-1)!.seq) } : {}),
        };
      }

      const query = input.query?.trim().toLowerCase() ?? "";
      if (authorization?.restricted) {
        const visible = new Map<string, SourceBrowseName>();
        await scan(
          0,
          () => true,
          (entries) => {
            for (const entry of entries) {
              if (!visible.has(entry.id)) visible.set(entry.id, entry);
              if (visible.size > input.limit + 1)
                visible.delete([...visible.keys()].sort().at(-1)!);
            }
          },
        );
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
