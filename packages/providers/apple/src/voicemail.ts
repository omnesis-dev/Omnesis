// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  computeContentHash,
  countryNameToISO2,
  createLogger,
  normalizeEmail,
  normalizePhone,
} from "@omnesis/core";
import {
  DOCUMENT_ITEM_LIMITS,
  ItemizedText,
  parseSourceId,
  ProviderId,
  SourceId,
} from "@omnesis/types";
import { z } from "zod";
import { VOICEMAIL_FILTER } from "./db-helpers/voicemail-db.js";
import { coreDataToISO, isoToCoreData } from "./epoch.js";
import { decodeVoicemailTranscript } from "./voicemail-transcript.js";
import { validateAppleVoicemailSyncCursor } from "./types.js";
import { throwOnOpenFailure } from "./db-helpers/internal.js";
import { unavailableStorePage } from "./store-unavailable.js";
import type { AppleProvider } from "./provider.js";
import type { AppleVoicemailSyncCursor, RawVoicemailRecord } from "./types.js";
import type { SyncCursor, SyncResult } from "@omnesis/source-sdk";
import type { DocumentInput, ItemWriter, PersonIdentifier, PersonMention } from "@omnesis/types";

const log = createLogger("source:apple-voicemail");

const voicemailRowSchema = z.object({
  pk: z.number().int(),
  isRead: z.number().int(),
  dateCreated: z.number().finite(),
  dateModified: z.number().finite(),
  duration: z.number().finite().nonnegative(),
  caller: z.string().nullable(),
  recordUuid: z.instanceof(Buffer),
  transcriptData: z.instanceof(Buffer).nullable(),
});

const ROW_SELECT = `
  SELECT
    Z_PK AS pk,
    COALESCE(ZISREAD, 0) AS isRead,
    ZDATECREATED AS dateCreated,
    COALESCE(ZDATEMODIFIED, ZDATECREATED) AS dateModified,
    COALESCE(ZDURATION, 0) AS duration,
    ZFROM AS caller,
    ZRECORDUUID AS recordUuid,
    ZTRANSCRIPTDATA AS transcriptData
  FROM ZSTOREDMESSAGE
`;

function uuidFromBytes(bytes: Buffer): string | undefined {
  if (bytes.length !== 16) return undefined;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const remainder = total % 60;
  return remainder > 0 ? `${minutes}m ${remainder}s` : `${minutes}m`;
}

function callerMention(caller: string | null, phoneRegion?: string): PersonMention | undefined {
  const value = caller?.trim();
  if (!value) return undefined;
  if (value.includes("@")) {
    return { role: "participant", emails: [normalizeEmail(value)] };
  }
  const phone = normalizePhone(
    value,
    [countryNameToISO2(phoneRegion)].filter(
      (region): region is NonNullable<typeof region> => region !== undefined,
    ),
  );
  return phone ? { role: "participant", phones: [phone] } : undefined;
}

/** A writer for text that belongs to the body and to no item. */
function outside(out: ItemizedText): ItemWriter {
  const writer: ItemWriter = {
    append: (text) => {
      out.append(text);
      return writer;
    },
    text: (text) => {
      out.append(text);
      return writer;
    },
  };
  return writer;
}

function voicemailDate(row: RawVoicemailRecord): string {
  return coreDataToISO(row.dateCreated).slice(0, 10);
}

/**
 * Reads carrier voicemail synchronized by macOS 26's Phone app and emits one
 * rolling day document. Caller identifiers are structured participant
 * mentions, allowing the people graph to join them to Contacts and Call Log.
 */
export class AppleVoicemailSource {
  readonly id: SourceId;
  readonly providerId: ProviderId;
  readonly watchPaths: string[];
  readonly dataCutoff?: string;
  private readonly selfEmail?: string;

  constructor(
    private readonly provider: AppleProvider,
    private readonly opts: {
      sourceId: string;
      providerId: string;
      dataCutoff?: string;
      phoneRegion?: string;
    },
  ) {
    this.id = SourceId(opts.sourceId);
    this.providerId = ProviderId(opts.providerId);
    this.dataCutoff = opts.dataCutoff;
    const dbPath = provider.voicemailDbFilePath;
    this.watchPaths = [dbPath, `${dbPath}-wal`];
    const { accountId } = parseSourceId(this.id);
    this.selfEmail = accountId.includes("@") ? normalizeEmail(accountId) : undefined;
  }

  async sync(cursor: SyncCursor | null): Promise<SyncResult> {
    const db = this.provider.getVoicemailDb();
    if (!db) {
      throwOnOpenFailure(this.provider.getVoicemailOpenFailure());
      return unavailableStorePage(cursor ?? { daySignatures: {} });
    }

    const cutoff = this.dataCutoff ? isoToCoreData(this.dataCutoff) : undefined;
    const cutoffClause = cutoff === undefined ? "" : " AND ZDATECREATED >= ?";
    const rawRows = db
      .prepare(`${ROW_SELECT} WHERE ${VOICEMAIL_FILTER}${cutoffClause} ORDER BY ZDATECREATED, Z_PK`)
      .all(...(cutoff === undefined ? [] : [cutoff]));
    const parsedRows = z.array(voicemailRowSchema).safeParse(rawRows);
    if (!parsedRows.success) {
      const issue = parsedRows.error.issues[0];
      const path = issue?.path.join(".") || "row";
      throw new Error(`Apple Voicemail database returned malformed data at ${path}`);
    }
    const rows: RawVoicemailRecord[] = parsedRows.data;

    const byDate = new Map<string, RawVoicemailRecord[]>();
    for (const row of rows) {
      const bucket = byDate.get(voicemailDate(row)) ?? [];
      bucket.push(row);
      byDate.set(voicemailDate(row), bucket);
    }

    const documents = Array.from(byDate, ([date, dayRows]) => this.buildDayDocument(date, dayRows));
    const presentExternalIds = documents.map((document) => document.externalId);
    const state = validateAppleVoicemailSyncCursor(cursor);
    const daySignatures = Object.fromEntries(
      documents.map((document) => [
        document.externalId,
        computeContentHash(JSON.stringify(document)),
      ]),
    );
    const changedDocuments = documents.filter(
      (document) =>
        state?.daySignatures[document.externalId] !== daySignatures[document.externalId],
    );

    log.info(
      `Sync produced ${changedDocuments.length} voicemail day document(s) from ${rows.length} voicemail(s)`,
    );
    return {
      documents: changedDocuments,
      deletedExternalIds: [],
      presentExternalIds,
      issues: [],
      cursor: { daySignatures } satisfies AppleVoicemailSyncCursor,
      hasMore: false,
      progress:
        rows.length > 0
          ? {
              phase: state ? "incremental" : "bootstrap",
              processed: rows.length,
              total: rows.length,
            }
          : undefined,
    };
  }

  private buildDayDocument(date: string, rows: RawVoicemailRecord[]): DocumentInput {
    const people: PersonMention[] = [];
    const seenPeople = new Set<string>();
    if (this.selfEmail) {
      people.push({ role: "participant", emails: [this.selfEmail] });
      seenPeople.add(`email:${this.selfEmail}`);
    }

    let totalDuration = 0;
    let transcriptCount = 0;
    const voicemailMetadata: Record<string, unknown>[] = [];

    // The total is written above the voicemails, so every voicemail is
    // worked out before any of the body is.
    const entries = rows.map((row) => {
      const mention = callerMention(row.caller, this.opts.phoneRegion);
      const identity = mention?.phones?.[0]
        ? `phone:${mention.phones[0]}`
        : mention?.emails?.[0]
          ? `email:${mention.emails[0]}`
          : undefined;
      if (mention && identity && !seenPeople.has(identity)) {
        people.push(mention);
        seenPeople.add(identity);
      }

      let transcript: string | undefined;
      try {
        transcript = decodeVoicemailTranscript(row.transcriptData);
      } catch (error) {
        log.warn(
          `Could not decode voicemail transcript for row ${row.pk}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (transcript) transcriptCount++;

      const createdAt = coreDataToISO(row.dateCreated);
      const caller =
        mention?.phones?.[0] ?? mention?.emails?.[0] ?? (row.caller?.trim() || "Unknown caller");
      const duration = Math.max(0, row.duration ?? 0);
      totalDuration += duration;
      const id = uuidFromBytes(row.recordUuid);

      voicemailMetadata.push({
        id,
        time: createdAt,
        caller: mention?.phones?.[0] ?? mention?.emails?.[0] ?? null,
        durationSeconds: duration,
        isRead: row.isRead === 1,
        hasTranscript: transcript !== undefined,
      });

      // An address longer than an identifier may be names nobody here; the
      // participant entry still carries it.
      const identifiers = [
        ...(mention?.emails ?? []).map((value): PersonIdentifier => ({
          kind: "email" as const,
          value,
        })),
        ...(mention?.phones ?? []).map((value): PersonIdentifier => ({
          kind: "phone" as const,
          value,
        })),
      ].filter(({ value }) => value.length <= DOCUMENT_ITEM_LIMITS.identifierChars);
      if (id === undefined) {
        log.warn(
          `Voicemail row ${row.pk} has no readable record identifier; it is written without an item`,
        );
      }
      return {
        id,
        at: createdAt,
        // The caller is named by the identifiers their participant entry carries.
        author: identifiers.length > 0 ? { identifiers } : undefined,
        // See #406 — planned: write clock times with a zone.
        heading: `## ${createdAt.slice(11, 16)} — ${caller} (${formatDuration(duration)})`,
        transcript,
      };
    });

    const out = new ItemizedText();
    out.append(
      `# Voicemail — ${date}\n\n**Total:** ${rows.length} voicemail${rows.length === 1 ? "" : "s"}, ${formatDuration(totalDuration)}`,
    );
    const declaresItems = entries.length <= DOCUMENT_ITEM_LIMITS.items;
    const declared = new Set<string>();
    for (const { id, at, author, heading, transcript } of entries) {
      out.append("\n\n");
      const write = (writer: ItemWriter): void => {
        writer.append(`${heading}\n`);
        if (transcript === undefined) writer.append("_Transcript not available._");
        else writer.text(transcript);
      };
      // A voicemail whose record identifier is unreadable, or already seen
      // this day, is written without being declared.
      if (!declaresItems || id === undefined || declared.has(id)) {
        write(outside(out));
        continue;
      }
      declared.add(id);
      out.item({ id, at, ...(author ? { author } : {}) }, write);
    }
    const { content, items } = out.finish();

    return {
      providerId: this.providerId,
      sourceId: this.id,
      externalId: `voicemail:${date}`,
      title: `Voicemail — ${date}`,
      content,
      contentHash: computeContentHash(content),
      ...(declaresItems ? { items } : {}),
      metadata: {
        documentType: "voicemail",
        rollingAggregate: true,
        people: people.length > 0 ? people : undefined,
        tags: [],
        extra: {
          date,
          voicemailCount: rows.length,
          totalDurationSeconds: totalDuration,
          transcriptCount,
          voicemails: voicemailMetadata,
        },
      },
      sourceCreatedAt: coreDataToISO(Math.min(...rows.map((row) => row.dateCreated))),
      sourceUpdatedAt: coreDataToISO(Math.max(...rows.map((row) => row.dateModified))),
    };
  }
}
