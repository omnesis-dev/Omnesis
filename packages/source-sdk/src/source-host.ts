// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the host lends a live source.
 *
 * A source needs a handful of things it cannot build for itself: somewhere to
 * keep a durable local store, a logger already named after it, a clock a test
 * can move, the ability to turn an attachment into text. Until now it received
 * those alongside the entire Omnesis configuration, the collector's config
 * directory, and the collector's own gateway client — an interface of roughly
 * forty methods including global search, listing every document in the install,
 * and deleting every document of a provider.
 *
 * ## What the breadth actually cost
 *
 * Not a security hole. In-process code can already reach the filesystem and the
 * network, and no shape of injected object changes that; anyone reasoning about
 * this as a sandbox is reasoning about the wrong thing. What it cost was three
 * concrete things:
 *
 * - **Every internal gateway change became a public API change.** Publishing
 *   `GatewayClient` to source authors froze the collector's transport as
 *   contract.
 * - **A source could act outside itself by accident.** Nothing in the types
 *   distinguished reading your own rows from deleting another provider's.
 * - **Testing a source meant faking a gateway.** A fake host is a handful of
 *   members; a fake gateway is a day's work, so it does not get written.
 *
 * ## Scope is per source, not per provider
 *
 * Two sources sharing one account are still two sources. Each gets its own
 * logger, its own state directory and analytics access scoped to its own
 * tables, so one source's enrichment query cannot read another's rows even
 * under the same login. Account-wide machinery — a refreshed upstream client, a
 * shared request budget — belongs on the provider context, which already
 * exists.
 */

import type { AttachmentExtractFn, AudioTranscribeFn, Logger } from "@omnesis/core";
import type { DocumentIngestionContext } from "@omnesis/types";
import type { DocumentVersionExpectation } from "./gateway-client.js";

/**
 * Read access to the analytics tables *this source declares*.
 *
 * Present only for a source that declares analytics schemas. A documents-only
 * source has no tables, so it has no reason to hold a query handle, and giving
 * it one would be the same mistake at a smaller scale.
 *
 * The narrowing is enforced, not just intended: the host binds the source id
 * to this handle and the gateway derives the readable tables from the catalog
 * rows the source's own schemas created, so a query naming another source's
 * table is refused rather than answered. A source holding this can only hand
 * over SQL; it cannot say whose tables to read.
 *
 * There is deliberately no write method here. Writing is what a sync page is
 * for, and a page can name every table a source fills, so a second way in
 * would only be a way to write outside the checkpoint, the write epoch and the
 * sync lease. Reading is different: it has no such contract to skip, and it is
 * what makes multi-phase enrichment possible at all.
 */
export interface SourceAnalyticsAccess {
  /**
   * Run a read-only query against this source's own tables.
   *
   * This is what makes multi-phase enrichment possible: a source sweeps a
   * listing, then asks which of the rows it already stored still lack their
   * expensive detail, and fetches only those. Without it the alternative is
   * re-walking the whole upstream every cycle, which costs a third-party call
   * per item per cycle forever.
   *
   * The query may name only tables this source declares — its own, and any it
   * shares with a sibling source of the same type. Naming another source's
   * table is an error, and so is anything that is not a single SELECT.
   */
  query(
    sql: string,
    opts?: { limit?: number },
  ): Promise<{ columns: string[]; rows: Record<string, unknown>[] }>;
}

/**
 * The services shared by everything under one account.
 *
 * This is what a provider's `createContext` receives. It deliberately has no
 * analytics access: a provider context has no tables of its own, because
 * tables belong to sources, and two sources under one account own different
 * ones.
 */
export interface ProviderHost {
  /** A logger already named for this source. */
  readonly log: Logger;

  /**
   * The current time.
   *
   * Injected rather than read from the global clock so a test can drive a
   * source's own time-based behaviour — a backoff window, a day boundary, a
   * staleness check — without waiting for it or stubbing a global.
   */
  now(): Date;

  /**
   * A directory scoped to this provider and account, for a durable local
   * store.
   *
   * A source joins filenames to it rather than re-deriving a path. It is
   * created before it is handed over, and sources under one account share it.
   *
   * It is **not** guaranteed to be a provider's credential directory. Most
   * providers root credentials at exactly this path, but the key is a
   * provider's own choice and need not match the id it declares — one package
   * in the tree stores credentials under a different name from its id, so
   * substituting this for that path would point it at a directory that does
   * not exist while discovery kept finding the account under the old one. A
   * provider with its own layout keeps using {@link configDir} and its own
   * segment; anything genuinely new belongs here.
   */
  readonly stateDir: string;

  /**
   * The collector's configuration root.
   *
   * Present because credential layouts are addressed from it and moving them
   * would be a migration with no benefit. Prefer {@link stateDir} for anything
   * a source owns outright.
   */
  readonly configDir: string;

  /** Locale and region captured from the device, for parsing locale-dependent text. */
  readonly ingestion?: DocumentIngestionContext;
  /** Turn attachment bytes into text, when the host can. */
  readonly extractAttachment?: AttachmentExtractFn;
}

/**
 * The services a live source instance is given.
 *
 * Everything here is scoped to one configured source. Nothing on it can reach
 * another source's data, the whole configuration, or any administrative
 * operation.
 */
export interface SourceHost extends ProviderHost {
  /**
   * Read this device's last committed opaque source state before initialization.
   * The value may be a state envelope. Never advances a checkpoint; optional on
   * older hosts. May include state retained before an in-place reset. Use it
   * only for durable identities and for how far back the source has read, never
   * to resume a sync checkpoint.
   */
  readonly readSyncState?: () => Promise<Record<string, unknown> | null>;
  /** Captured before construction. Null means unlimited; absence means an older/unknown host. */
  readonly importPolicy?: Readonly<{ maxAge: string | null }>;
  /**
   * Read only which of at most 500 supplied IDs this source already stores.
   * The host binds provider/source scope; no enumeration or content is exposed.
   * Optional on older hosts. Missing access cannot confirm an identity migration.
   */
  readonly checkExistingExternalIds?: (
    externalIds: readonly string[],
  ) => Promise<readonly string[]>;
  /** Exact stored versions of at most 500 supplied IDs; no hashes/content are returned. */
  readonly checkExistingDocumentVersions?: (
    expectedContentHashes: readonly DocumentVersionExpectation[],
  ) => Promise<readonly string[] | undefined>;
  /** Live opt-in gate for source-owned transcription vocabulary evidence. */
  readonly isTranscriptionVocabularyEnabled?: () => boolean;

  /**
   * Transcribe audio inline, for a conversational source when the host has
   * speech-to-text enabled. A document source receives nothing here: its audio
   * flows through the attachment pipeline as a child document instead.
   *
   * Source-scoped rather than account-scoped, because the routing depends on
   * whether *this* source is conversational. A provider context has no source
   * to route for, so it is not offered a value it would have to guess at.
   */
  readonly transcribeAudio?: AudioTranscribeFn;

  /**
   * Whether audio types join this source's attachment allow-list. True only
   * for a document source with speech-to-text enabled; a conversational source
   * handles audio inline through {@link transcribeAudio}. The two are mutually
   * exclusive by construction.
   */
  readonly includeAudioTypes: boolean;

  /**
   * Whether video types join this source's attachment allow-list. True only
   * while the owner has the source save attachment previews; no text is read
   * from a video, so without them there is nothing to download one for.
   */
  readonly includeVideoTypes?: boolean;

  /** Analytics access, for a source that declares tables. */
  readonly analytics?: SourceAnalyticsAccess;

  /**
   * Where a source offers its documents' preview images. Present only for a
   * source that declares `documentPreviews`.
   */
  readonly previews?: SourcePreviewSink;

  /**
   * Makes the small copy of a picture. Present with {@link previews} while the
   * Image Understanding experiment is on, for a source that offers its own;
   * without it such a source makes what it can by itself. One that has the bytes in hand while it syncs
   * uses {@link pictures}, which does this and the rest.
   */
  readonly renderPicture?: PictureRenderFn;

  /**
   * Where a source hands over the pictures, videos and PDFs attached to its
   * items. Present while the owner has the source save attachment previews
   * (`attachmentPreviews`), and, for a source that declares `pictureCopies`
   * (or `documentPreviews`), once the Image Understanding experiment has been
   * on; without it a source makes no small copy and no document for a file that
   * held no text. Once the owner switches these off it keeps
   * nothing new, and only the pictures that have such a document already go on
   * having it.
   */
  readonly pictures?: SourcePictures;
}

/** The longest side of a small copy, in pixels. */
export const SMALL_COPY_MAX_SIDE = 768;

/**
 * Make the small copy of a picture: a JPEG whose longer side is at most
 * {@link SMALL_COPY_MAX_SIDE}, upright, without the file's metadata, never
 * larger than the picture itself. The type is a hint; the bytes decide.
 *
 * Null when the file has none to give: not a picture, damaged, or too many
 * pixels. Throws when that may go differently later: a decoder ran out of
 * time, or the one it needs is not installed.
 */
export type PictureRenderFn = (
  data: Uint8Array,
  mimeType: string,
) => Promise<RenderedDocumentPreview | null>;

/** A picture, video or PDF attached to one of a source's items. */
export interface AttachedPicture {
  /** The id its document has, or would have. */
  externalId: string;
  data: Uint8Array;
  mimeType: string;
  /** Whether the message it came with displays it inside its own body. */
  inline?: boolean;
  /**
   * What reading its text came to: `text` was found, there is `no-text`, or
   * the read `failed` and may work later, as when nothing here reads pictures.
   */
  read: "text" | "no-text" | "failed";
}

/**
 * The host's side of the pictures a source finds.
 *
 * It decides which are worth keeping, by rules that are the same for every
 * source: decoration is left out (`isDecorativePicture`), and the same file
 * sent again and again keeps its first few documents only. It makes the small
 * copy of the ones it keeps, and sends it once the page carrying the document
 * is written. The copy of a video or a PDF is its first frame or page, made
 * only while the owner has the source save attachment previews; a file it can
 * make none of gets no document for it.
 */
export interface SourcePictures {
  /**
   * Hand over a picture while its page is being built. True when the picture
   * should have a document though no text was read from it; false when it
   * should not, including when it has one already because text was. Never
   * rejects.
   *
   * After a `failed` read it is true only where a description would not
   * replace text an earlier read stored.
   */
  consider(picture: AttachedPicture): Promise<boolean>;
  /**
   * Whether the picture under this id was given a document without text, for
   * a source that renders it again without its bytes.
   */
  isDescribed(externalId: string): boolean;
}

/** A preview image a source rendered for one of its documents. */
export interface RenderedDocumentPreview {
  contentType: "image/jpeg";
  /** Whole pixels, as the image itself says. */
  width: number;
  height: number;
  /** When the image was made, ISO 8601. */
  capturedAt: string;
  bytes: Uint8Array;
}

/**
 * What became of one offer.
 *
 * - `stored`: the gateway keeps the preview.
 * - `refused`: the gateway will not keep this preview, or `render` had none
 *   to give; offering the same file again would end the same way.
 * - `not-found`: the gateway has no such document (any more).
 * - `deferred`: nothing was decided — the page the offer was made on was not
 *   written, the gateway was busy or unreachable, or `render` threw. Offer it
 *   again later.
 */
export type DocumentPreviewOutcome = "stored" | "refused" | "not-found" | "deferred";

export interface DocumentPreviewOffer {
  /** The document the preview belongs to, as this source's page names it. */
  externalId: string;
  /**
   * Make the image. Called at most once, and only after the page carrying the
   * document has been written, so an offer whose page never lands costs no
   * rendering. Resolve null when the file has no preview to give; throw when
   * it could not be made this time.
   */
  render: () => Promise<RenderedDocumentPreview | null>;
}

/**
 * Preview images for a source's documents.
 *
 * An offer made while a sync runs waits for that sync's page to be written,
 * then is rendered and uploaded in the background, a few at a time across the
 * whole host. The returned promise settles only after that, so a source must
 * not await it from inside the sync that made the offer — it records the
 * outcome when it arrives.
 */
export interface SourcePreviewSink {
  offer(offer: DocumentPreviewOffer): Promise<DocumentPreviewOutcome>;
}
