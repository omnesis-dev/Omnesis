// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { DEFAULT_CONFIG_DIR, listBrokeredAccountIds, resolveAttachmentConfig } from "@omnesis/core";
import { config, defineProvider, readRetainedState, withFilterLists } from "@omnesis/source-sdk";
import {
  GoogleProvider,
  discoverAccounts,
  authenticate as googleAuthenticate,
  authFlow as googleAuthFlow,
} from "./provider.js";
import { GmailSource } from "./gmail.js";
import { GoogleCalendarSource } from "./calendar.js";
import { GoogleDriveSource } from "./drive.js";
import { GoogleContactsSource } from "./contacts.js";
import {
  gmailIconUrl,
  googleCalendarIconUrl,
  googleDriveIconUrl,
  googleContactsIconUrl,
} from "./icons.js";
import { googleCredentialsSpec } from "./credentials-spec.js";
import { googleBrokerSpec, type GoogleBrokerPurpose } from "./broker.js";
import {
  GMAIL_OUTPUT_REVISION,
  GOOGLE_CALENDAR_FIELD,
  GOOGLE_CALENDAR_OUTPUT_REVISION,
  GOOGLE_CONTACTS_GROUPS_FIELD,
  GOOGLE_CONTACTS_OUTPUT_REVISION,
  GOOGLE_DRIVE_OUTPUT_REVISION,
  gmailDocumentEventProfile,
  googleCalendarDocumentEventProfile,
  googleDriveDocumentEventProfile,
  googleContactsDocumentEventProfile,
} from "./document-event-profiles.js";
import { GMAIL_LABELS_FIELD } from "./gmail-labels.js";
import { DRIVE_FOLDERS_FIELD } from "./drive-folders.js";
import { GMAIL_MESSAGES_PER_DAY } from "./constants.js";
import {
  gmailStateSpec,
  googleCalendarStateSpec,
  googleDriveStateSpec,
  googleContactsStateSpec,
} from "./state.js";

export { googleCredentialsSpec } from "./credentials-spec.js";
export { googleBrokerSpec } from "./broker.js";

export {
  GoogleProvider,
  authenticate as googleAuthenticate,
  authFlow as googleAuthFlow,
} from "./provider.js";
export { GmailSource } from "./gmail.js";
export { GoogleCalendarSource } from "./calendar.js";
export { GoogleDriveSource } from "./drive.js";
export { GoogleContactsSource, contactGroupItems } from "./contacts.js";
export {
  GMAIL_LABELS_FIELD,
  gmailLabelItems,
  gmailListedLabelIds,
  gmailRecordLabelIds,
} from "./gmail-labels.js";
export { GOOGLE_CALENDAR_FIELD, GOOGLE_CONTACTS_GROUPS_FIELD } from "./document-event-profiles.js";
export {
  DRIVE_FOLDERS_FIELD,
  driveFolderItems,
  driveParentIds,
  type DriveFolderListing,
} from "./drive-folders.js";

// ── Context ──────────────────────────────────────────────────────────

interface GoogleContext {
  provider: GoogleProvider;
  /**
   * The signed-in account's one client, shared by every source. Absent for a
   * brokered account, whose sources each take the client of their own
   * purpose's connection; see {@link authFor}.
   */
  auth?: ReturnType<GoogleProvider["getAuth"]>;
  accountId: string;
}

/**
 * The client a source of `purpose` calls Google with: the account's one
 * client when it signed in here, or the client of that purpose's broker
 * connection, which throws an `auth` failure when the account did not link
 * one.
 */
function authFor(ctx: GoogleContext, purpose: GoogleBrokerPurpose) {
  return ctx.auth ?? ctx.provider.getAuth(purpose);
}

/**
 * A Gmail account's settings. An account added before the setting existed
 * stores no value and keeps indexing its drafts. It is an advanced setting so
 * adding an account asks nothing new; it is changed on the existing source.
 */
const gmailSettings = config.object({
  indexDrafts: config.boolean({
    change: "resync",
    label: "Index drafts",
    help: "Makes your unsent drafts searchable, each as its own document. Turn off to stop reading drafts and remove the ones already indexed.",
    default: true,
    advanced: true,
  }),
});

// ── Provider Definition ──────────────────────────────────────────────

export default defineProvider<GoogleContext>({
  provider: { id: "google", name: "Google" },
  permissionRequirements: [],
  authType: "oauth",
  credentials: googleCredentialsSpec,
  broker: googleBrokerSpec,

  // Every account here is an address, because that is what the sign-in
  // resolves and what the credential is stored under. Declaring it means the
  // self-identity resolver reads a stated email instead of deciding an account
  // is one because the id contains an `@`. A brokered account is stored under
  // the same address, which `resolveAccount` reads from Google.
  async discover(ctx) {
    const ids = new Set(discoverAccounts(ctx?.configDir).map(String));
    for (const id of listBrokeredAccountIds("google", ctx?.configDir)) ids.add(id);
    return [...ids].map((id) => ({
      id,
      subject: { kind: "email" as const, value: id },
    }));
  },

  authenticate(session) {
    return googleAuthenticate(session);
  },

  async authFlow(_params, callbacks, ctx) {
    const accountId = await googleAuthFlow({ callbacks, configDir: ctx?.configDir });
    return String(accountId);
  },

  async cleanupCredentials(accountId: string, ctx) {
    const { rm } = await import("node:fs/promises");
    const accountDir = join(ctx?.configDir ?? DEFAULT_CONFIG_DIR, "google", accountId);
    await rm(accountDir, { recursive: true, force: true });
  },

  async createContext({ accountId, host }) {
    const provider = new GoogleProvider(accountId, host?.configDir);
    await provider.initialize();
    return {
      provider,
      ...(provider.brokered ? {} : { auth: provider.getAuth() }),
      accountId,
    };
  },

  credentialState(ctx) {
    return ctx.provider.credentialState();
  },

  async disposeContext(ctx) {
    ctx.provider.dispose();
  },

  sources: [
    {
      id: "gmail",
      name: "Gmail",
      description: "Emails from your Gmail account",
      unitName: "emails",
      frontier: { vouches: true },
      catalogRank: 10,
      readsAttachments: true,
      attachmentPreviews: true,
      pictureCopies: true,
      contentPasses: [{ content: "pictures", note: "may-miss-inline" }, { content: "pdfs" }],
      urlPatterns: [{ regex: "mail\\.google\\.com/mail/.*#[^/]*/([a-f0-9]+)$" }],
      // Gmail's web app — already ingested here, so the browser-capture
      // source skips it rather than double-capturing the inbox UI.
      ownedWebDomains: ["mail.google.com"],
      // A Gmail message has many URL flavors in the wild — the API form
      // `https://mail.google.com/mail/#inbox/<id>`, the browser's
      // `https://mail.google.com/mail/u/<acct>/#inbox/<id>` (where `<acct>`
      // is either a digit index or an email address), label variants
      // (`#all/<id>`, `#starred/<id>`, `#label/<name>/<id>`), and the
      // openable form Omnesis itself emits today
      // (`https://mail.google.com/mail/u/<email>/#all/<id>`). All point to
      // the same message. Collapse them onto a stable, dedup-only
      // `https://mail.google.com/mail/#message/<id>` form. This canonical
      // shape is never user-facing — `metadata.sourceUrl` carries the
      // openable URL — but the `documents.source_url` column uses it so
      // `/documents/by-url` resolves regardless of the variant a caller
      // (eval YAML, agent tool, CLI) pasted.
      urlCanonicalizer: {
        hosts: ["mail.google.com"],
        // Account-index routes alone cannot prove which mailbox a tab displays.
        browserIdentity: {
          part: "fragment",
          format: "hex-segment",
          pathPrefix: "/mail/",
          requiredQuery: ["authuser"],
        },
        rules: [
          {
            // `(?:/u/[^/]+)?` matches `/u/0`, `/u/foo@example.com`,
            // `/u/foo%40example.com` — anything up to the next slash.
            // `(?:\?[^#]*)?` swallows an `?authuser=<email>` query that the
            // source now emits to pin the message to its account — it
            // sits between the path and the `#` fragment, so it must collapse
            // here too or per-account links would dedup as distinct docs.
            // Hash path segments are `[^/]+` so user-defined label and
            // category names (uppercase, digits, spaces, percent-encoding)
            // all canonicalize. The trailing `[0-9a-fA-F]{6,}` anchors the
            // message id; the slash before it disambiguates segment vs id.
            match:
              "^https://mail\\.google\\.com/mail(?:/u/[^/]+)?/?(?:\\?[^#]*)?#(?:[^#?]{0,200}/)?([0-9a-fA-F]{6,})(?:[?#].*)?$",
            replacement: "https://mail.google.com/mail/#message/$1",
          },
        ],
      },
      icon: { sfSymbol: "envelope.fill", color: "#EA4335", bgColor: "#2D1716", url: gmailIconUrl },
      contract: {
        outputRevision: GMAIL_OUTPUT_REVISION,
        // The host resolves the stored cursor against this before `sync`
        // runs, so a value from a build that could not read it never reaches
        // `sync`.
        state: gmailStateSpec,
      },
      documentEventProfile: gmailDocumentEventProfile,
      resyncCost: `This reads about ${GMAIL_MESSAGES_PER_DAY.toLocaleString("en-US")} messages a day.`,
      documentTemporalProjections: [
        {
          slot: "scheduled",
          start: "scheduledAt",
          // A mail-borne scheduled date may name a span (a stay, a trip); the
          // end is projected when the source resolved one.
          end: "endsAt",
          timeZone: "timeZone",
          kind: "event",
          modality: "asserted",
          status: "active",
        },
        {
          slot: "due",
          start: "dueAt",
          kind: "deadline",
          modality: "asserted",
          status: "active",
        },
      ],
      config: gmailSettings,
      async create({ accountId, dataCutoff, sourceConfig, config: settings, host }, ctx) {
        const attachmentConfig = resolveAttachmentConfig(sourceConfig, {
          defaultEnabled: true,
          includeAudioTypes: host?.includeAudioTypes,
          includeVideoTypes: host?.includeVideoTypes,
        });
        const source = new GmailSource(authFor(ctx, "gmail"), accountId, dataCutoff, {
          attachmentConfig,
          extractAttachment: host?.extractAttachment,
          pictures: host?.pictures,
          isTranscriptionVocabularyEnabled: host?.isTranscriptionVocabularyEnabled,
          indexDrafts: settings?.indexDrafts !== false,
          checkExistingExternalIds: host?.checkExistingExternalIds,
          importPolicy: host?.importPolicy,
          checkExistingDocumentVersions: host?.checkExistingDocumentVersions,
          now: host ? () => host.now().getTime() : undefined,
          draftIdentityPath: host ? join(host.stateDir, "gmail-draft-identities.json") : undefined,
          configDir: host?.configDir,
        });
        return withFilterLists(
          {
            supportsMembershipInventory: true,
            sync: (cursor, opts) => source.sync(cursor, opts),
            syncContent: (cursor, options) => source.syncContent(cursor, options),
          },
          { [GMAIL_LABELS_FIELD]: () => source.listLabels() },
        );
      },
    },
    {
      id: "google-calendar",
      name: "Google Calendar",
      description: "Events from your Google Calendar",
      unitName: "events",
      frontier: { vouches: true },
      catalogRank: 50,
      readsAttachments: true,
      attachmentPreviews: true,
      pictureCopies: true,
      urlPatterns: [{ regex: "(?:calendar|www)\\.google\\.com/calendar/[^#]*[?&]eid=([^&#]+)" }],
      // One event is linked under many URLs: the invitation email's
      // `calendar.google.com/calendar/event?action=…&eid=…&tok=…`, the web
      // app's `/calendar/u/0/r?eid=…`, and the API's own `htmlLink`, which is
      // what an event document stores as its `sourceUrl`. The `eid` alone
      // names the event, so every form collapses onto the `htmlLink` one.
      // Its base64 padding is optional and is dropped.
      urlCanonicalizer: {
        hosts: ["calendar.google.com", "www.google.com"],
        rules: [
          {
            match:
              "^https?://(?:calendar|www)\\.google\\.com/calendar/[^?#]*\\?(?:[^#]*&)?eid=([\\w-]+)(?:=|%3[Dd])*(?:[&#].*)?$",
            replacement: "https://www.google.com/calendar/event?eid=$1",
          },
        ],
      },
      // Google Calendar's web app — already ingested here, so the
      // browser-capture source skips the calendar UI.
      ownedWebDomains: ["calendar.google.com"],
      icon: {
        sfSymbol: "calendar",
        color: "#4285F4",
        bgColor: "#16213A",
        url: googleCalendarIconUrl,
      },
      contract: {
        outputRevision: GOOGLE_CALENDAR_OUTPUT_REVISION,
        // The host resolves the stored cursor against this before `sync`
        // runs, so a value from a build that could not read it never reaches
        // `sync`.
        state: googleCalendarStateSpec,
        // Declared because the migration chain is what carries an install off
        // the pre-expansion shape. A host without envelope support would hand
        // the raw stored value to a decoder that rejects it, which reads as a
        // first run.
        requires: ["state-envelope"],
      },
      documentEventProfile: googleCalendarDocumentEventProfile,
      resyncCost:
        "This rereads events in the configured calendar history window from Google and downloads the files attached to them again.",
      async create({ sourceId, dataCutoff, sourceConfig, host }, ctx) {
        // Files attached to events are read by default; `extractAttachments:
        // false` per source leaves them out.
        const attachmentConfig = resolveAttachmentConfig(sourceConfig, {
          defaultEnabled: true,
          includeAudioTypes: host?.includeAudioTypes,
          includeVideoTypes: host?.includeVideoTypes,
        });
        const source = new GoogleCalendarSource(
          authFor(ctx, "calendar"),
          ctx.accountId,
          dataCutoff,
          {
            attachmentConfig,
            extractAttachment: host?.extractAttachment,
            pictures: host?.pictures,
            driveAuth: () => authFor(ctx, "drive"),
            earlierWindowStart: async () =>
              (await readRetainedState(host, googleCalendarStateSpec, sourceId))?.windowStart,
            now: host ? () => host.now().getTime() : undefined,
          },
        );
        // Event documents sync alongside the analytics dual-push: a
        // `google_calendar_events` table and the synthesized doc↔row edge.
        return withFilterLists(
          {
            sync: (cursor, options) => source.sync(cursor, options),
            syncStructured: (cursor, options) => source.syncStructured(cursor, options),
            analyticsSchemas: source.analyticsSchemas,
          },
          { [GOOGLE_CALENDAR_FIELD]: () => source.listCalendarItems() },
        );
      },
    },
    {
      id: "google-drive",
      name: "Google Drive",
      description: "Files from your Google Drive",
      unitName: "files",
      frontier: { vouches: true },
      catalogRank: 70,
      readsAttachments: true,
      attachmentPreviews: true,
      pictureCopies: true,
      contentPasses: [{ content: "pictures" }, { content: "pdfs" }],
      urlPatterns: [
        { regex: "docs\\.google\\.com/(?:document|spreadsheets|presentation)/d/([^/]+)" },
        { regex: "drive\\.google\\.com/file/d/([^/]+)" },
      ],
      // Drive surfaces files under both hosts (the Drive shell and the
      // Docs/Sheets/Slides editors). Already ingested here, so the
      // browser-capture source skips both rather than re-capturing the
      // rendered editor DOM.
      ownedWebDomains: ["drive.google.com", "docs.google.com"],
      // Drive surfaces a file under several URL paths depending on its
      // type (`docs.google.com/document/d/<id>/edit`,
      // `/spreadsheets/d/<id>/edit`, `/presentation/d/<id>/edit`,
      // `drive.google.com/file/d/<id>/view`) plus optional share
      // markers (`?usp=drivesdk`, `?ouid=…`, `?rtpof=…`, `?sd=…`).
      // The file id is the only thing that identifies the resource —
      // collapse every variant onto `drive.google.com/file/d/<id>` so
      // pasting any URL into an eval suite hits the same row Omnesis
      // stored.
      urlCanonicalizer: {
        hosts: ["drive.google.com", "docs.google.com"],
        rules: [
          {
            match:
              "^https://(?:drive|docs)\\.google\\.com/(?:file|document|spreadsheets|presentation)/d/([\\w-]+).*$",
            replacement: "https://drive.google.com/file/d/$1",
          },
        ],
      },
      icon: {
        sfSymbol: "externaldrive.fill",
        color: "#FBBC04",
        bgColor: "#2D2410",
        url: googleDriveIconUrl,
      },
      contract: {
        outputRevision: GOOGLE_DRIVE_OUTPUT_REVISION,
        // The host resolves the stored cursor against this before `sync`
        // runs, so a value from a build that could not read it never reaches
        // `sync`.
        state: googleDriveStateSpec,
      },
      documentEventProfile: googleDriveDocumentEventProfile,
      resyncCost: "This downloads every file in your Drive again.",
      async create({ accountId, dataCutoff, sourceConfig, host }, ctx) {
        // Drive defaults to extracting binary file content (PDFs, Office,
        // …) so a search for "annual report" hits the PDF in your Drive
        // the same way it hits an email attachment of that PDF.
        // Set `extractAttachments: false` per source to opt out.
        const attachmentConfig = resolveAttachmentConfig(sourceConfig, {
          defaultEnabled: true,
          includeAudioTypes: host?.includeAudioTypes,
          includeVideoTypes: host?.includeVideoTypes,
        });
        const source = new GoogleDriveSource(authFor(ctx, "drive"), accountId, dataCutoff, {
          attachmentConfig,
          extractAttachment: host?.extractAttachment,
          pictures: host?.pictures,
          now: host ? () => host.now().getTime() : undefined,
        });
        return withFilterLists(
          {
            supportsMembershipInventory: true,
            sync: (cursor, opts) => source.sync(cursor, opts),
            syncContent: (cursor, options) => source.syncContent(cursor, options),
          },
          { [DRIVE_FOLDERS_FIELD]: ({ signal }) => source.listFolders(signal) },
        );
      },
    },
    {
      id: "google-contacts",
      name: "Google Contacts",
      description: "Contacts from your Google account",
      unitName: "contacts",
      frontier: { vouches: true },
      // Contacts are kept however old they are, so an age limit skips none.
      maxAgeApplies: false,
      icon: {
        sfSymbol: "person.crop.circle.fill",
        color: "#4285F4",
        bgColor: "#16213A",
        url: googleContactsIconUrl,
      },
      contract: {
        outputRevision: GOOGLE_CONTACTS_OUTPUT_REVISION,
        // The host resolves the stored cursor against this before `sync`
        // runs, so a value from a build that could not read it never reaches
        // `sync`.
        state: googleContactsStateSpec,
      },
      documentEventProfile: googleContactsDocumentEventProfile,
      resyncCost: "This reads every contact again from Google, a hundred at a time.",
      async create(_options, ctx) {
        const source = new GoogleContactsSource(authFor(ctx, "contacts"), ctx.accountId);
        return withFilterLists(
          { sync: (cursor) => source.sync(cursor) },
          { [GOOGLE_CONTACTS_GROUPS_FIELD]: () => source.listContactGroups() },
        );
      },
    },
  ],
});
