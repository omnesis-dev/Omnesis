// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_CONFIG_DIR,
  createLogger,
  readStorageKey,
  ownedProcessCleanupReceipt,
  resolveAttachmentConfig,
} from "@omnesis/core";
import { defineProvider, withFilterLists } from "@omnesis/source-sdk";
import { SourceId, parseSourceId } from "@omnesis/types";
import { chooseRemindersStore } from "./db-helpers/reminders-db.js";
import { appleStorePermissions } from "./permissions.js";
import { IMESSAGE_CHAT_FIELD } from "./imessage-chat-list.js";
import { unavailableStorePage } from "./store-unavailable.js";
import { throwOnOpenFailure } from "./db-helpers/internal.js";
import { AppleProvider } from "./provider.js";
import {
  AppleAccountResolver,
  resolveHostAppleAccount,
  withVerifiedAppleAccount,
} from "./account-resolver.js";
import { appleFileReadAccess, probeAppleStoresReadAccess } from "./read-access.js";
import { attachmentReading, type AttachmentReading } from "./attachment-files.js";
import { AppleNotesSource } from "./notes.js";
import { AppleRemindersSource } from "./reminders.js";
import { AppleIMessageSource } from "./imessage.js";
import { inspectTranscriptDatabase } from "./imessage-transcript-storage.js";
import { AppleContactsSource } from "./contacts.js";
import { AppleCalendarSource } from "./calendar.js";
import { AppleCallLogSource } from "./call-log.js";
import { AppleVoicemailSource } from "./voicemail.js";
import {
  NOTES_DB_PATH,
  REMINDERS_DIR,
  IMESSAGE_DB_PATH,
  CONTACTS_DB_PATH,
  CONTACTS_DIR,
  CALENDAR_DB_PATH,
  CALL_LOG_DB_PATH,
  VOICEMAIL_DB_PATH,
} from "./paths.js";
import {
  appleNotesIconDataUri,
  appleRemindersIconDataUri,
  appleIMessageIconDataUri,
  appleContactsIconDataUri,
  appleCalendarIconDataUri,
  appleCallLogIconDataUri,
  appleVoicemailIconDataUri,
} from "./icons.js";
import {
  appleNotesDocumentProfile,
  appleRemindersDocumentProfile,
  appleIMessageDocumentProfile,
  appleContactsDocumentProfile,
  appleCalendarDocumentProfile,
  appleCallLogDocumentProfile,
  appleVoicemailDocumentProfile,
} from "./document-profiles.js";
import {
  appleNotesStateSpec,
  appleRemindersStateSpec,
  appleImessageStateSpec,
  appleContactsStateSpec,
  appleCalendarStateSpec,
  appleCallLogStateSpec,
  appleVoicemailStateSpec,
} from "./state.js";
import type {
  LocalStoreProbeResult,
  SourceHost,
  SourceInstance,
  SyncCursor,
  SyncOptions,
  SyncResult,
} from "@omnesis/source-sdk";

/**
 * What a source returns when the macOS store it reads is not on this machine.
 *
 * It reports the cursor it was handed rather than an empty one. Absence here
 * is usually temporary — Full Disk Access has not been granted yet, or the app
 * has not created its database — and the collector persists whatever cursor a
 * page reports, unconditionally. An empty cursor would therefore erase a good
 * bookmark, and the source would re-read its entire history the first time the
 * store came back.
 *
 * It keeps the read-access probe for the same reason. "Not on this machine" and
 * "there, but this process may not open it" look identical from the outside,
 * and the probe is what tells them apart — so the instance that exists because
 * the store could not be opened is exactly the one that must still answer.
 */
function storeUnavailable<TCursor extends SyncCursor>(
  probeReadAccess: SourceInstance<TCursor>["probeReadAccess"],
  initialCursor: TCursor,
  probeLocalStores?: SourceInstance<TCursor>["probeLocalStores"],
): SourceInstance<TCursor> {
  return {
    probeReadAccess,
    probeLocalStores,
    sync: (cursor) => Promise.resolve(unavailableStorePage(cursor ?? initialCursor)),
  };
}

export { AppleProvider } from "./provider.js";
export {
  AppleAccountResolver,
  resolveHostAppleAccount,
  resolveHostAppleAccountWithStep,
  type HostAppleAccountStep,
  type HostAppleAccountResolution,
  withVerifiedAppleAccount,
} from "./account-resolver.js";
export {
  choosePrimaryAppleAccount,
  locateAccountsDatabase,
  readAppleAccounts,
  type AppleAccountRecord,
  type AppleAccountsRead,
} from "./db-helpers/accounts-db.js";
export { AppleNotesSource } from "./notes.js";
export { AppleRemindersSource } from "./reminders.js";
export { AppleIMessageSource } from "./imessage.js";
export { IMESSAGE_CHAT_FIELD } from "./imessage-chat-list.js";
export { AppleContactsSource } from "./contacts.js";
export { AppleCalendarSource } from "./calendar.js";
export { AppleCallLogSource } from "./call-log.js";
export { AppleVoicemailSource } from "./voicemail.js";

const log = createLogger("provider:apple");

const APPLE_DATABASE_PATHS = [
  NOTES_DB_PATH,
  REMINDERS_DIR,
  IMESSAGE_DB_PATH,
  CONTACTS_DB_PATH,
  CALENDAR_DB_PATH,
  CALL_LOG_DB_PATH,
  VOICEMAIL_DB_PATH,
] as const;

/** Discover available stores and retain the identity of existing local sources. */
function discoverAppleAccounts(paths: readonly string[], configDir: string | undefined): string[] {
  if (process.platform !== "darwin" || !paths.some((path) => existsSync(path))) return [];
  const account = resolveHostAppleAccount(new AppleAccountResolver());
  const accounts = [account];
  if (account !== "local") {
    try {
      if (statSync(join(configDir ?? DEFAULT_CONFIG_DIR, "apple", "local")).isDirectory()) {
        accounts.push("local");
      }
    } catch {
      // A missing state directory means this host has no legacy local source.
    }
  }
  return accounts;
}

/**
 * Notes.app mediates this store: it is what pulls new and changed notes down
 * from iCloud, and while it is not running the file simply stops moving. The
 * collector cannot tell that apart from a fortnight of not writing anything,
 * so without this the source reports itself synced and healthy while serving
 * whatever was on disk the last time the app happened to run.
 *
 * It launches cleanly hidden and asks the operator for nothing once open, so
 * the collector reopens it rather than only complaining about it.
 */
const APPLE_NOTES_FRESHNESS = {
  quietPeriodMs: 14 * 24 * 60 * 60 * 1000,
  requiresProcess: {
    processName: "Notes",
    launch: {
      macosBundleId: "com.apple.Notes",
      failedHint:
        "Omnesis tried to open Notes, but it isn't staying open, so it can't pull new notes from iCloud. Open Notes yourself and check that it stays running.",
    },
  },
  hint: "Notes isn't running on this Mac, so it can't pull new notes from iCloud. Open Notes to resume syncing.",
};

const APPLE_VOICEMAIL_FRESHNESS = {
  quietPeriodMs: 30 * 24 * 60 * 60 * 1000,
  requiresProcess: { processName: "Phone" },
  hint: "Phone isn't running on this Mac, so it can't pull new voicemail from iCloud. Open Phone (and set it to open at login) to resume syncing.",
};

// ── Context ──────────────────────────────────────────────────────────

interface AppleContext {
  provider: AppleProvider;
  dataCutoff?: string;
  phoneRegion?: string;
}

// ── Provider Definition ──────────────────────────────────────────────

/**
 * The transcript cache's state for the collector's health check: the cache
 * lives beside the config directory and opens with this host's
 * `imessage-transcripts` key. A root key that cannot be read leaves it
 * locked after an ordinary joined failure. Explicit cleanup uncertainty is
 * retained by the collector instead of being projected as a locked store.
 */
async function inspectIMessageTranscriptCache(
  configDir: string,
  signal?: AbortSignal,
): Promise<LocalStoreProbeResult> {
  signal?.throwIfAborted();
  const keyName = "imessage-transcripts";
  const label = "iMessage transcript cache";
  const path = join(configDir, "apple-imessage", "transcripts.db");
  let key: Buffer | null;
  try {
    key = await readStorageKey(keyName, { configDir });
  } catch (error) {
    if (ownedProcessCleanupReceipt(error)) throw error;
    signal?.throwIfAborted();
    return { keyName, label, state: "locked", detail: "The install root key cannot be read." };
  }
  try {
    signal?.throwIfAborted();
    const state = inspectTranscriptDatabase(path, key);
    if (state === "locked")
      return { keyName, label, state, detail: "No wrapped key exists for it." };
    if (state === "unverifiable") {
      return { keyName, label, state, detail: "It did not open with this host's key." };
    }
    return { keyName, label, state };
  } finally {
    key?.fill(0);
  }
}

/** How the files of notes and reminders are read, under the source's settings. */
function fileReading(
  sourceConfig: Parameters<typeof resolveAttachmentConfig>[0],
  host: SourceHost | undefined,
): AttachmentReading | undefined {
  const config = resolveAttachmentConfig(sourceConfig, {
    defaultEnabled: true,
    includeAudioTypes: host?.includeAudioTypes,
    includeVideoTypes: host?.includeVideoTypes,
  });
  return attachmentReading(config, host);
}

export default defineProvider<AppleContext>({
  provider: { id: "apple", name: "Apple" },
  authType: "local",
  supportedPlatforms: ["darwin"],
  multiDevice: { mode: "replicated" },
  // Every source here reads the local macOS databases of the logged-in user,
  // of which there is exactly one per host. There is no second instance to
  // add, so clients hide these once configured rather than offering an
  // "add another" that can only dead-end.
  singleInstance: true,

  discover(ctx) {
    return Promise.resolve(discoverAppleAccounts(APPLE_DATABASE_PATHS, ctx?.configDir));
  },

  async createContext({ accountId, dataCutoff, host }) {
    const provider = new AppleProvider({ accountId });
    await provider.initialize();
    await provider.authenticate();
    return { provider, dataCutoff, phoneRegion: host?.ingestion?.phoneRegion };
  },

  // A local store has no credential an operator renews, so this never stops
  // the source — the sync path reports the concrete local problem. What it
  // does say is whether the databases can be read at all, which a boolean had
  // no room for: "unreadable right now" is not the same claim as "absent".
  async credentialState(ctx) {
    return (await ctx.provider.isAuthenticated())
      ? { status: "connected" }
      : { status: "unknown", because: "no readable Apple database on this Mac" };
  },

  async disposeContext(ctx) {
    await ctx.provider.disconnect();
  },

  sources: [
    {
      id: "apple-notes",
      ...appleStorePermissions("Selected Notes store", ({ signal }) =>
        appleFileReadAccess(NOTES_DB_PATH)({ signal }),
      ),
      name: "Apple Notes",
      description: "Notes from Apple Notes app",
      unitName: "notes",
      catalogRank: 40,
      readsAttachments: true,
      attachmentPreviews: true,
      pictureCopies: true,
      contract: {
        outputRevision: 2,
        // The host resolves the stored cursor against this before `sync`
        // runs, so a value from a build that could not read it never
        // reaches `sync`.
        state: appleNotesStateSpec,
      },
      icon: {
        sfSymbol: "note.text",
        color: "#FFCC00",
        bgColor: "#2A2410",
        imageDataUri: appleNotesIconDataUri,
      },
      documentEventProfile: appleNotesDocumentProfile,
      discover: (ctx) => Promise.resolve(discoverAppleAccounts([NOTES_DB_PATH], ctx?.configDir)),
      async create({ sourceId, providerId, dataCutoff, sourceConfig, host }, ctx) {
        const probeReadAccess = appleFileReadAccess(ctx.provider.notesDbFilePath);
        if (!ctx.provider.hasNotes) {
          return storeUnavailable(probeReadAccess, { lastModifiedTimestamp: 0 });
        }
        const source = new AppleNotesSource(ctx.provider, {
          sourceId,
          providerId,
          dataCutoff,
          attachments: fileReading(sourceConfig, host),
        });
        return {
          probeReadAccess,
          sync: (cursor, opts) =>
            withVerifiedAppleAccount(sourceId, () => source.sync(cursor, opts)),
          watchPaths: source.watchPaths,
          freshness: APPLE_NOTES_FRESHNESS,
        };
      },
    },
    {
      id: "apple-reminders",
      ...appleStorePermissions("Selected Reminders stores", ({ signal }) =>
        probeAppleStoresReadAccess(REMINDERS_DIR, "reminders", signal),
      ),
      name: "Apple Reminders",
      description: "Tasks and reminders from Apple Reminders",
      unitName: "reminders",
      readsAttachments: true,
      attachmentPreviews: true,
      pictureCopies: true,
      contract: {
        outputRevision: 2,
        state: appleRemindersStateSpec,
      },
      icon: {
        sfSymbol: "checklist",
        color: "#FF9500",
        bgColor: "#2D2010",
        imageDataUri: appleRemindersIconDataUri,
      },
      documentEventProfile: appleRemindersDocumentProfile,
      documentTemporalProjections: [
        {
          slot: "due",
          start: "dueAt",
          kind: "deadline",
          modality: "asserted",
          status: {
            from: "status",
            map: { open: "active", completed: "completed" },
            default: "active",
          },
        },
      ],
      async create({ sourceId, providerId, dataCutoff, sourceConfig, host }, ctx) {
        // Reminders is bound to one store's open handle, unlike the sources
        // that re-read their database each cycle. macOS keeps a store per
        // account, and the right one may be locked, empty or absent now and
        // there later, so the choice is made again on every sync. A store the
        // scan could not read names itself in the collector's log.
        let boundPath: string | undefined;
        let source: AppleRemindersSource | null = null;
        const bind = (): AppleRemindersSource | null => {
          const store = chooseRemindersStore(
            ctx.provider.getRemindersStoresWithAccounts(),
            parseSourceId(SourceId(sourceId)).accountId,
          );
          if (!store) return source;
          const fullPath = join(ctx.provider.remindersDirFilePath, store.filename);
          if (source && boundPath === fullPath) return source;
          boundPath = fullPath;
          log.info(`Registered Reminders source: ${sourceId} (${store.filename})`);
          return new AppleRemindersSource(store.db, {
            sourceId,
            providerId,
            dbPath: fullPath,
            dataCutoff,
            attachments: fileReading(sourceConfig, host),
          });
        };

        source = bind();
        const sync = async (cursor: SyncCursor | null, opts?: SyncOptions): Promise<SyncResult> => {
          source = bind();
          if (!source) {
            // No store to read. If a denial or a lock is why, that is this
            // source's failure to report — a Mac with no Reminders store at
            // all simply syncs nothing.
            throwOnOpenFailure(ctx.provider.getRemindersOpenFailure());
            return unavailableStorePage(cursor ?? { lastModifiedTimestamp: 0 });
          }
          const result = await source.sync(cursor, opts);
          return { ...result, issues: result.issues ?? [] };
        };

        // Watch the stores directory rather than the bound store's file: the
        // watch set is read once, at registration, so a source that binds on a
        // later cycle would otherwise never be watched. Watching the directory
        // also picks up a store file that appears mid-session, which a
        // per-file watch cannot.
        const storesDir = ctx.provider.remindersDirFilePath;
        return {
          probeReadAccess: ({ signal }) =>
            boundPath
              ? appleFileReadAccess(boundPath)({ signal })
              : probeAppleStoresReadAccess(storesDir, "reminders", signal),
          sync: (cursor, opts) => withVerifiedAppleAccount(sourceId, () => sync(cursor, opts)),
          watchPaths: [storesDir],
          watchDirectoryPaths: [storesDir],
          watchFileExtensions: [".sqlite", ".sqlite-wal"],
        };
      },
    },
    {
      id: "apple-imessage",
      ...appleStorePermissions("Selected Messages store", ({ signal }) =>
        appleFileReadAccess(IMESSAGE_DB_PATH)({ signal }),
      ),
      name: "Apple iMessage",
      description: "Messages from iMessage",
      unitName: "messages",
      catalogRank: 20,
      readsAttachments: true,
      // Messages can keep older attachments in iCloud alone.
      contentPasses: [
        { content: "pictures", note: "may-miss-cloud-only" },
        { content: "pdfs", note: "may-miss-cloud-only" },
      ],
      // Voice clips are transcribed inline into the conversation rather than
      // emitted as separate attachment child-docs. iMessage only — the other
      // Apple sources are not conversation streams.
      conversational: true,
      // Photos, videos and PDFs get a small copy, made by the host (from a
      // Quick Look still for a video or PDF) and kept in the gateway's preview
      // store, unless the source's `documentPreviews` setting switches it off.
      documentPreviews: true,
      contract: {
        outputRevision: 3,
        state: appleImessageStateSpec,
        requires: ["state-envelope"],
      },
      icon: {
        sfSymbol: "bubble.left.and.bubble.right.fill",
        color: "#34C759",
        bgColor: "#14241F",
        imageDataUri: appleIMessageIconDataUri,
      },
      documentEventProfile: appleIMessageDocumentProfile,
      resyncCost:
        "Reads the Messages database and its attachments on this Mac again; nothing is downloaded, and voice clips already transcribed are not transcribed again.",
      async create({ sourceId, providerId, dataCutoff, sourceConfig, host }, ctx) {
        const probeReadAccess = appleFileReadAccess(ctx.provider.imessageDbFilePath);
        const probeLocalStores = async ({ signal }: { signal: AbortSignal }) => [
          await inspectIMessageTranscriptCache(host?.configDir ?? DEFAULT_CONFIG_DIR, signal),
        ];
        if (!ctx.provider.hasIMessage) {
          return storeUnavailable(probeReadAccess, { lastRowId: 0 }, probeLocalStores);
        }

        const attachmentConfig = resolveAttachmentConfig(sourceConfig, {
          defaultEnabled: true,
          includeAudioTypes: host?.includeAudioTypes,
        });

        const source = new AppleIMessageSource(ctx.provider, {
          sourceId,
          providerId,
          dataCutoff,
          attachmentConfig,
          extractAttachment: host?.extractAttachment,
          transcribeAudio: host?.transcribeAudio,
          isTranscriptionVocabularyEnabled: host?.isTranscriptionVocabularyEnabled,
          // The config ROOT, not `host.stateDir`. The transcript cache, which
          // also keeps what reading each attachment found, lives at
          // `<configDir>/apple-imessage/` with no account segment, so it is
          // shared by every Apple account on the host. Pointing it at the
          // per-account state dir would orphan the existing cache -- re-running
          // speech-to-text over every clip in it -- and silently fragment it.
          configDir: host?.configDir,
          phoneRegion: ctx.phoneRegion,
          previews: host?.previews,
          renderPicture: host?.renderPicture,
          previewLedgerPath: host ? join(host.stateDir, "imessage-previews.db") : undefined,
          thumbnailsSwitchedOff: sourceConfig?.documentPreviews === false,
        });

        return withFilterLists(
          {
            probeReadAccess,
            probeLocalStores,
            sync: (cursor) => withVerifiedAppleAccount(sourceId, () => source.sync(cursor)),
            syncContent: (cursor, options) =>
              withVerifiedAppleAccount(sourceId, () => source.syncContent(cursor, options)),
            watchPaths: source.watchPaths,
            dispose: async () => source.dispose(),
          },
          { [IMESSAGE_CHAT_FIELD]: () => source.listChats() },
        );
      },
    },
    {
      id: "apple-contacts",
      ...appleStorePermissions("Selected Contacts stores", ({ signal }) =>
        probeAppleStoresReadAccess(CONTACTS_DIR, "contacts", signal),
      ),
      // See #78 — Contact ZUNIQUEID values are host-local even for the
      // same iCloud address book. Joining replicas would duplicate every
      // logical person.
      multiDevice: { mode: "exclusive" },
      name: "Apple Contacts",
      description: "Contacts from Apple Contacts app",
      unitName: "contacts",
      // Contacts are kept however old they are, so an age limit skips none.
      maxAgeApplies: false,
      contract: {
        outputRevision: 1,
        state: appleContactsStateSpec,
        apiVersion: 2,
        requires: ["snapshot-sessions"],
      },
      icon: {
        sfSymbol: "person.crop.circle.fill",
        color: "#FF6B6B",
        bgColor: "#2D1818",
        imageDataUri: appleContactsIconDataUri,
      },
      documentEventProfile: appleContactsDocumentProfile,
      async create({ sourceId, providerId, dataCutoff }, ctx) {
        const probeReadAccess = ({ signal }: { signal: AbortSignal }) =>
          probeAppleStoresReadAccess(ctx.provider.contactsDirFilePath, "contacts", signal);
        if (!ctx.provider.hasContacts) {
          return storeUnavailable(probeReadAccess, { lastModifiedTimestamp: 0 });
        }

        const source = new AppleContactsSource(ctx.provider, {
          sourceId,
          providerId,
          dataCutoff,
          phoneRegion: ctx.phoneRegion,
        });

        return {
          probeReadAccess,
          sync: (cursor) => withVerifiedAppleAccount(sourceId, () => source.sync(cursor)),
          watchPaths: source.watchPaths,
        };
      },
    },
    {
      id: "apple-calendar",
      ...appleStorePermissions("Selected Calendar store", ({ signal }) =>
        appleFileReadAccess(CALENDAR_DB_PATH)({ signal }),
      ),
      // See #78 — CalendarItem.UUID is host-local across macOS replicas.
      // Keep this exclusive until the provider owns a stable cross-host key.
      multiDevice: { mode: "exclusive" },
      name: "Apple Calendar",
      description: "Events from Apple Calendar app",
      unitName: "events",
      contract: {
        outputRevision: 1,
        state: appleCalendarStateSpec,
      },
      icon: {
        sfSymbol: "calendar",
        color: "#FF3B30",
        bgColor: "#2D1414",
        imageDataUri: appleCalendarIconDataUri,
      },
      documentEventProfile: appleCalendarDocumentProfile,
      async create({ sourceId, providerId, dataCutoff }, ctx) {
        const probeReadAccess = appleFileReadAccess(ctx.provider.calendarDbFilePath);
        if (!ctx.provider.hasCalendar) {
          return storeUnavailable(probeReadAccess, { lastModifiedTimestamp: 0 });
        }

        const source = new AppleCalendarSource(ctx.provider, {
          sourceId,
          providerId,
          dataCutoff,
          phoneRegion: ctx.phoneRegion,
        });

        // Event documents sync alongside the analytics dual-push: an
        // `apple_calendar_events` table and the synthesized doc↔row edge.
        return {
          probeReadAccess,
          sync: (cursor) => withVerifiedAppleAccount(sourceId, () => source.sync(cursor)),
          syncStructured: (cursor) =>
            withVerifiedAppleAccount(sourceId, () => source.syncStructured(cursor)),
          analyticsSchemas: source.analyticsSchemas,
          watchPaths: source.watchPaths,
        };
      },
    },
    {
      id: "apple-call-log",
      ...appleStorePermissions("Selected call history store", ({ signal }) =>
        appleFileReadAccess(CALL_LOG_DB_PATH)({ signal }),
      ),
      name: "Apple Call Log",
      description: "Phone and FaceTime calls (macOS iCloud call-history sync)",
      unitName: "calls",
      contract: {
        outputRevision: 2,
        state: appleCallLogStateSpec,
        requires: ["state-envelope"],
      },
      icon: {
        sfSymbol: "phone.fill",
        color: "#30D158",
        bgColor: "#122318",
        imageDataUri: appleCallLogIconDataUri,
      },
      documentEventProfile: appleCallLogDocumentProfile,
      async create({ sourceId, providerId, dataCutoff }, ctx) {
        const probeReadAccess = appleFileReadAccess(ctx.provider.callLogDbFilePath);
        if (!ctx.provider.hasCallLog) {
          return storeUnavailable(probeReadAccess, { lastModifiedTimestamp: 0 });
        }

        const source = new AppleCallLogSource(ctx.provider, {
          sourceId,
          providerId,
          dataCutoff,
          phoneRegion: ctx.phoneRegion,
        });

        // One `call-log` day-document per calendar day, alongside the
        // analytics dual-push: one `apple_call_log` row per raw call.
        return {
          probeReadAccess,
          sync: (cursor) => withVerifiedAppleAccount(sourceId, () => source.sync(cursor)),
          syncStructured: (cursor) =>
            withVerifiedAppleAccount(sourceId, () => source.syncStructured(cursor)),
          analyticsSchemas: source.analyticsSchemas,
          watchPaths: source.watchPaths,
        };
      },
    },
    {
      id: "apple-voicemail",
      ...appleStorePermissions(
        "Selected voicemail store",
        ({ signal }) => appleFileReadAccess(VOICEMAIL_DB_PATH, false)({ signal }),
        false,
      ),
      name: "Apple Voicemail",
      description: "Carrier voicemail transcripts synchronized by macOS Phone",
      unitName: "voicemails",
      contract: {
        outputRevision: 2,
        state: appleVoicemailStateSpec,
        requires: ["state-envelope"],
      },
      icon: {
        sfSymbol: "recordingtape",
        color: "#30D158",
        bgColor: "#122318",
        imageDataUri: appleVoicemailIconDataUri,
      },
      documentEventProfile: appleVoicemailDocumentProfile,
      async create({ sourceId, providerId, dataCutoff }, ctx) {
        if (!ctx.provider.hasVoicemail) {
          throw new Error(
            "Apple Voicemail requires macOS 26 or later and a local Phone database. Open Phone and wait for voicemail to synchronize, then retry.",
          );
        }

        const source = new AppleVoicemailSource(ctx.provider, {
          sourceId,
          providerId,
          dataCutoff,
          phoneRegion: ctx.phoneRegion,
        });
        return {
          sync: (cursor) => withVerifiedAppleAccount(sourceId, () => source.sync(cursor)),
          watchPaths: source.watchPaths,
          freshness: APPLE_VOICEMAIL_FRESHNESS,
          probeReadAccess: appleFileReadAccess(ctx.provider.voicemailDbFilePath, false),
        };
      },
    },
  ],
});
