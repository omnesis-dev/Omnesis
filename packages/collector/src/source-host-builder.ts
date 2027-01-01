// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Building the services a source is lent.
 *
 * The shape is declared in `@omnesis/source-sdk` (`source-host.ts`); this is
 * the collector's implementation of it. Kept apart from the instantiator
 * because it is the one place the collector decides what a source may reach,
 * and that decision is worth being able to read on its own.
 */

import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createLogger } from "@omnesis/core";
import {
  keepsPictureCopies,
  pictureCopiesAreOptIn,
  settingsKeepPictureCopies,
} from "@omnesis/source-sdk";
import { safePathSegment, ProviderId, SourceId } from "@omnesis/types";
import type { DocumentIngestionContext } from "@omnesis/types";
import type { AttachmentExtractFn, AudioTranscribeFn } from "@omnesis/core";
import type {
  GatewayClient,
  ProviderHost,
  SourceAnalyticsAccess,
  SourceHost,
} from "@omnesis/source-sdk";
import type { KeptCopies } from "./previews/picture-desk.js";
import type { PreviewOutbox } from "./previews/preview-outbox.js";

export interface HostInputs {
  /** Provider base id, e.g. `google` — not the account-suffixed provider id. */
  providerBaseId: string;
  /** The account this instance belongs to. */
  accountId: string;
  /** The collector's configuration root. */
  configDir: string;
  ingestionContext?: DocumentIngestionContext;
  extractAttachment?: AttachmentExtractFn;
}

/**
 * The directory a provider's account owns.
 *
 * Deliberately the layout that already exists on disk — `<configDir>/<provider>/
 * <account>` — rather than a new one. Sources keep their credentials and local
 * stores exactly where they are, and what changes is only that they are handed
 * the path instead of re-deriving it.
 */
export function accountStateDir(input: {
  providerBaseId: string;
  accountId: string;
  configDir: string;
}): string {
  return join(
    input.configDir,
    safePathSegment(input.providerBaseId),
    safePathSegment(input.accountId),
  );
}

/** Account-scoped services, for a provider's shared context. */
export function buildProviderHost(input: HostInputs): ProviderHost {
  const stateDir = accountStateDir(input);
  return {
    log: createLogger(`provider:${input.providerBaseId}`),
    now: () => new Date(),
    stateDir,
    configDir: input.configDir,
    ingestion: input.ingestionContext,
    extractAttachment: input.extractAttachment,
  };
}

/**
 * Whether a source saves preview images: its descriptor declares that it makes
 * them and its settings have not switched them off
 * (`sources.<id>.documentPreviews: false`), or have switched them on where the
 * source leaves that to the owner (`optIn`). A source switched off gets no
 * `host.previews`, which is how it learns to make none; the previews it saved
 * before stay where they are.
 */
export function sourceSavesPreviews(
  declaresPreviews: boolean | undefined,
  sourceConfig: { documentPreviews?: boolean } | undefined,
  optIn = false,
): boolean {
  return declaresPreviews === true && settingsKeepPictureCopies(sourceConfig, optIn);
}

/** What a source is lent for its pictures; see {@link buildSourceHost}. */
export interface PictureLending {
  /** Whether it saves previews now; see {@link sourceSavesPreviews}. */
  declaresPreviews: boolean;
  /**
   * Whether it is lent `host.pictures`, whatever its settings say: one
   * switched off keeps nothing new and only knows which pictures already have
   * a document. `if-kept` lends it only to a source with such a record.
   */
  declaresPictures: boolean | "if-kept";
  /** What `host.pictures` keeps copies of now. */
  keptCopies: KeptCopies;
  /** Whether videos join the attachments it downloads; see `SourceHost.includeVideoTypes`. */
  includeVideoTypes: boolean;
}

/** Whether a source ever has a record of pictures on this machine. */
export function mayKeepPictures(declared: {
  documentPreviews?: boolean;
  pictureCopies?: boolean | "opt-in";
  attachmentPreviews?: boolean;
}): boolean {
  return declared.attachmentPreviews === true || keepsPictureCopies(declared, true);
}

/**
 * While Image Understanding is off, only a source that makes previews of its
 * own saves any, and `host.pictures` is there only for one that kept pictures
 * while it was on, so the documents it gave them stay.
 *
 * A source that can save previews of its attachments keeps those of videos and
 * PDFs when the owner turned them on. Its photos follow the same setting while
 * Image Understanding is off; while it is on they are the small copies that
 * have their own.
 */
export function pictureLending(
  declared: {
    documentPreviews?: boolean;
    pictureCopies?: boolean | "opt-in";
    attachmentPreviews?: boolean;
  },
  sourceConfig: { documentPreviews?: boolean; attachmentPreviews?: boolean } | undefined,
  imageUnderstanding: boolean,
): PictureLending {
  const copiesPictures = keepsPictureCopies(declared, imageUnderstanding);
  const declaresPreviews = sourceSavesPreviews(
    copiesPictures,
    sourceConfig,
    pictureCopiesAreOptIn(declared),
  );
  const attachments =
    declared.attachmentPreviews === true && sourceConfig?.attachmentPreviews === true;
  return {
    declaresPreviews,
    declaresPictures:
      mayKeepPictures(declared) &&
      (attachments || (imageUnderstanding && copiesPictures) || "if-kept"),
    keptCopies: { pictures: copiesPictures ? declaresPreviews : attachments, stills: attachments },
    includeVideoTypes: attachments,
  };
}

/**
 * Source-scoped services.
 *
 * `analytics` is present only for a source that declares tables. A
 * documents-only source has none, so handing it a query facet would be the
 * same over-provisioning at a smaller scale. `previews` likewise only for a
 * source that declares `documentPreviews`.
 *
 * The state directory is created here rather than lazily, so a source can join
 * a filename to it and write immediately. Creating it is idempotent and
 * costs one syscall per instantiation.
 */
export function buildSourceHost(
  input: HostInputs & {
    sourceId: string;
    sourceType: string;
    importPolicy?: SourceHost["importPolicy"];
    isTranscriptionVocabularyEnabled?: () => boolean;
    /**
     * Audio routing, decided per source by whether it is conversational. Not
     * on the account-scoped inputs: a provider context has no source to route
     * for, and supplying a default there would hand it a value that is always
     * wrong for one of the two cases.
     */
    transcribeAudio?: AudioTranscribeFn;
    includeAudioTypes?: boolean;
    /** The gateway client, when this source declares analytics tables. */
    gateway?: GatewayClient;
    declaresAnalytics: boolean;
    /** The id this source's documents carry as their `providerId`. */
    providerId?: string;
    /** Where previews wait for their pages; see `PreviewOutbox`. */
    previewOutbox?: Pick<PreviewOutbox, "sinkFor"> &
      Partial<Pick<PreviewOutbox, "picturesFor" | "renderPicture">>;
  } & Partial<PictureLending>,
): SourceHost {
  const base = buildProviderHost(input);
  try {
    mkdirSync(base.stateDir, { recursive: true });
  } catch (err) {
    // A source that does not keep a local store does not care, and one that
    // does will fail with its own, more specific message when it writes.
    // Refusing to instantiate here would take down sources that never touch it.
    base.log.debug(
      `Could not pre-create ${base.stateDir}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const saving = input.declaresPreviews === true;
  const providerId = input.providerId ?? `${input.providerBaseId}:${input.accountId}`;
  const ledgerPath = pictureLedgerPath(base.stateDir, input.sourceType);
  const lendsPictures =
    input.declaresPictures === "if-kept" ? existsSync(ledgerPath) : input.declaresPictures;
  const checkExistingExternalIds = knownDocumentCheck(input.gateway, providerId, input.sourceId);
  return {
    ...base,
    log: createLogger(`source:${input.sourceType}`),
    importPolicy:
      input.importPolicy === undefined
        ? undefined
        : Object.freeze({ maxAge: input.importPolicy.maxAge }),
    isTranscriptionVocabularyEnabled: input.isTranscriptionVocabularyEnabled,
    transcribeAudio: input.transcribeAudio,
    includeAudioTypes: input.includeAudioTypes ?? false,
    includeVideoTypes: input.includeVideoTypes ?? false,
    readSyncState:
      input.gateway &&
      (typeof input.gateway.getSourceBootstrapState === "function" ||
        typeof input.gateway.getSyncState === "function")
        ? async () => {
            const gateway = input.gateway!;
            const sourceId = SourceId(input.sourceId);
            const cursor = gateway.getSourceBootstrapState
              ? await gateway.getSourceBootstrapState(sourceId)
              : (await gateway.getSyncState(sourceId))?.cursor;
            return cursor ? structuredClone(cursor) : null;
          }
        : undefined,
    checkExistingExternalIds,
    checkExistingDocumentVersions:
      input.gateway && typeof input.gateway.checkExistingDocumentVersions === "function"
        ? async (expectedContentHashes) => {
            if (expectedContentHashes.length > 500)
              throw new RangeError("Version checks accept at most 500 identifiers");
            if (expectedContentHashes.length === 0) return [];
            const requested = new Map<string, string>();
            for (const { externalId, contentHash } of expectedContentHashes) {
              if (requested.has(externalId) && requested.get(externalId) !== contentHash)
                throw new TypeError("Conflicting expected document versions");
              requested.set(externalId, contentHash);
            }
            const matching = await input.gateway!.checkExistingDocumentVersions!(
              ProviderId(providerId),
              SourceId(input.sourceId),
              [...requested].map(([externalId, contentHash]) => ({ externalId, contentHash })),
            );
            return matching === undefined
              ? undefined
              : [...new Set(matching.filter((id) => requested.has(id)))];
          }
        : undefined,
    analytics:
      input.declaresAnalytics && input.gateway
        ? scopedAnalytics(input.gateway, input.sourceId)
        : undefined,
    // Only a source that declares previews is lent a sink, and the gateway
    // keeps previews only for a type whose descriptor declares them: a sink
    // handed to anything else would only collect refusals.
    previews:
      saving && input.previewOutbox
        ? input.previewOutbox.sinkFor({
            sourceId: input.sourceId,
            providerId,
          })
        : undefined,
    renderPicture:
      saving && input.declaresPictures === true ? input.previewOutbox?.renderPicture : undefined,
    pictures: lendsPictures
      ? input.previewOutbox?.picturesFor?.({
          sourceId: input.sourceId,
          providerId,
          ledgerPath,
          saving: input.keptCopies ?? { pictures: saving, stills: false },
          storedDocuments: checkExistingExternalIds,
        })
      : undefined,
  };
}

/** Where a source remembers what it decided about its pictures. */
export function pictureLedgerPath(stateDir: string, sourceType: string): string {
  return join(stateDir, `pictures-${safePathSegment(sourceType)}.db`);
}

/** Which of a source's documents the gateway holds, bound to that source. */
function knownDocumentCheck(
  gateway: GatewayClient | undefined,
  providerId: string,
  sourceId: string,
): SourceHost["checkExistingExternalIds"] {
  if (!gateway || typeof gateway.checkExistingExternalIds !== "function") return undefined;
  return async (externalIds) => {
    if (externalIds.length > 500)
      throw new RangeError("Known-ID checks accept at most 500 identifiers");
    if (externalIds.length === 0) return [];
    const requested = new Set(externalIds);
    const existing = await gateway.checkExistingExternalIds(
      ProviderId(providerId),
      SourceId(sourceId),
      [...requested],
    );
    return [...new Set(existing.filter((id) => requested.has(id)))];
  };
}

/**
 * Analytics access narrowed to one source.
 *
 * The gateway client this wraps can search every document in the install and
 * delete every document of a provider. What a source gets instead is a single
 * read, against the tables it declared and no others.
 *
 * The source id is supplied here rather than by the caller, and the gateway
 * resolves the tables from it, so a source holding this handle has no way to
 * name a scope other than its own — all it can hand over is SQL.
 *
 * Writing is not offered. A source writes through its sync page, which the
 * runner commits under the write epoch and the sync lease and covers with the
 * cursor that follows it — none of which a call from inside a source could
 * participate in.
 */
function scopedAnalytics(gateway: GatewayClient, sourceId: string): SourceAnalyticsAccess {
  return {
    query: (sql: string, opts?: { limit?: number }) =>
      gateway.queryAnalytics(sql, opts?.limit, sourceId),
  };
}
