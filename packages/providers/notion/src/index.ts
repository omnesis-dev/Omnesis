// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import {
  BrokerCredentialError,
  BrokeredCredentials,
  DEFAULT_CONFIG_DIR,
  createLogger,
  hasBrokerBinding,
  listBrokeredAccountIds,
  readBrokerBinding,
  resolveAttachmentConfig,
  type BrokerCredentialResult,
} from "@omnesis/core";
import { defineProvider, emptySync, readConnectionState } from "@omnesis/source-sdk";
import {
  authenticate as notionAuthenticate,
  discoverAccounts,
  authFlow as notionAuthFlow,
  hasTokens,
  loadTokens,
} from "./provider.js";
import { NotionClient } from "./client.js";
import { NotionPagesSource } from "./pages.js";
import { NotionDatabasesSource } from "./databases.js";
import { Holders } from "./holders.js";
import { skipQuietSteps } from "./quiet-steps.js";
import { NotionFileReader } from "./file-reader.js";
import { NotionFileStore } from "./file-store.js";
import { notionIcon, notionDatabaseIcon } from "./icons.js";
import { notionPagesDocumentProfile, notionDatabasesDocumentProfile } from "./document-profiles.js";
import { validateNotionDatabasesCursor } from "./types.js";
import { notionCredentialsSpec } from "./credentials-spec.js";
import { notionPagesStateSpec, notionDatabasesStateSpec } from "./state.js";
import type { CreateOptions } from "@omnesis/source-sdk";
import type { NotionContext, UserMap } from "./types.js";

export { NotionClient } from "./client.js";
export { NotionPagesSource } from "./pages.js";
export { NotionDatabasesSource } from "./databases.js";
export { notionCredentialsSpec } from "./credentials-spec.js";

const log = createLogger("provider:notion");

/**
 * The token response names the workspace; one re-authorised at the broker for
 * another workspace must not sync under this one's id.
 */
export function verifyNotionWorkspace(
  accountId: string,
): (purpose: string, result: BrokerCredentialResult) => void {
  return (_purpose, { credential }) => {
    const raw = credential.type === "oauth2" ? credential.raw : {};
    if (typeof raw.workspace_id === "string" && raw.workspace_id !== accountId) {
      throw new BrokerCredentialError(
        "identity-changed",
        `The broker's Notion connection now belongs to another workspace, not ${accountId}; link it again with \`omnesis broker link\``,
      );
    }
  };
}

/** What reads a source's files. `store` names its records, in the directory both sources share. */
function fileReader(
  store: string,
  { host, sourceConfig }: Pick<CreateOptions, "host" | "sourceConfig">,
): NotionFileReader {
  return new NotionFileReader({
    store: new NotionFileStore(store, host),
    attachmentConfig: resolveAttachmentConfig(sourceConfig, {
      defaultEnabled: true,
      includeAudioTypes: host?.includeAudioTypes,
      includeVideoTypes: host?.includeVideoTypes,
    }),
    extractAttachment: host?.extractAttachment,
    pictures: host?.pictures,
    ...(host ? { now: () => host.now().getTime() } : {}),
  });
}

/** Learn the workspace's users, who pages name only by id. Best effort. */
async function refreshUsers(client: NotionClient, userMap: UserMap): Promise<void> {
  try {
    for (const user of await client.listUsers()) {
      if (!user.name) continue;
      const email = "person" in user ? user.person?.email : undefined;
      userMap.set(user.id, { name: user.name, email });
    }
    log.info(`Resolved ${userMap.size} workspace users`);
  } catch (err) {
    log.warn(`Failed to list workspace users: ${err}`);
  }
}

/**
 * How many databases sources this process runs for each workspace. The pages
 * source leaves a database's rows to them, and reads the rows itself where
 * there is none.
 */
const databasesSources = new Map<string, number>();

function countDatabasesSource(accountId: string, by: 1 | -1): void {
  databasesSources.set(accountId, (databasesSources.get(accountId) ?? 0) + by);
}

/**
 * Data sources a page has moved into, by workspace. The pages source sees the
 * move; a large database, which is not listed in full at every sync, does not.
 */
const movedIntoDatabases = new Map<string, Set<string>>();

function movedInto(accountId: string): Set<string> {
  const moved = movedIntoDatabases.get(accountId) ?? new Set<string>();
  movedIntoDatabases.set(accountId, moved);
  return moved;
}

/** Which page shows which sub-pages and databases, by workspace. */
const holders = new Map<string, Holders>();

function holdersOf(accountId: string): Holders {
  const known = holders.get(accountId) ?? new Holders();
  holders.set(accountId, known);
  return known;
}

// ── Provider Definition ──────────────────────────────────────────────

export default defineProvider<NotionContext>({
  provider: { id: "notion", name: "Notion" },
  permissionRequirements: [],
  authType: "oauth",
  credentials: notionCredentialsSpec,

  broker: {
    fileKey: "notion",
    purposes: [{ id: "default", label: "Notion", brokerProviders: ["notion"] }],
    // Notion's token response names the workspace the integration was
    // installed in, and the broker keeps that response as it was given.
    async resolveAccount(credentials) {
      const { credential } = await credentials.get();
      const raw = credential.type === "oauth2" ? credential.raw : {};
      const workspaceId = typeof raw.workspace_id === "string" ? raw.workspace_id : "";
      if (!workspaceId) {
        throw new Error("The broker's Notion connection does not name its workspace");
      }
      const workspaceName = typeof raw.workspace_name === "string" ? raw.workspace_name : "";
      const params: Record<string, string> = workspaceName ? { workspaceName } : {};
      return { accountId: workspaceId, params };
    },
    verify: (accountId) => verifyNotionWorkspace(accountId),
  },

  async discover(ctx) {
    const ids = new Set(discoverAccounts(ctx?.configDir).map(String));
    for (const id of listBrokeredAccountIds("notion", ctx?.configDir)) ids.add(id);
    return [...ids];
  },

  async authFlow(_params, callbacks, ctx) {
    const accountId = await notionAuthFlow({
      callbacks,
      onAuthUrl: callbacks?.onAuthUrl,
      configDir: ctx?.configDir,
    });
    return String(accountId);
  },

  authenticate(session) {
    return notionAuthenticate(session);
  },

  async cleanupCredentials(accountId: string, ctx) {
    const { rm } = await import("node:fs/promises");
    const accountDir = join(ctx?.configDir ?? DEFAULT_CONFIG_DIR, "notion", accountId);
    await rm(accountDir, { recursive: true, force: true });
  },

  async createContext({ accountId, dataCutoff, host }) {
    let client: NotionClient;
    if (hasBrokerBinding("notion", accountId, host?.configDir)) {
      const credentials = await BrokeredCredentials.load("notion", accountId, host?.configDir, {
        verify: verifyNotionWorkspace(accountId),
      });
      client = new NotionClient(() => credentials.token());
    } else {
      client = new NotionClient(loadTokens(accountId, host?.configDir).access_token);
    }

    const userMap: UserMap = new Map();
    await refreshUsers(client, userMap);

    // Who the integration belongs to, for the `*BySelf` flags. Best effort: the
    // flags are simply omitted when Notion does not say.
    let selfUserId: string | undefined;
    try {
      selfUserId = await client.getOwnerUserId();
    } catch (err) {
      log.warn(`Failed to resolve the integration owner: ${err}`);
    }

    return { client, accountId, dataCutoff, userMap, selfUserId, configDir: host?.configDir };
  },

  credentialState(ctx) {
    // Offline: a stored grant means authenticated. A live probe here cannot
    // tell "Notion is unreachable right now" from "the workspace revoked the
    // integration", so one failed request would park every Notion source in
    // needs-auth and push a re-auth reminder that the credentials never
    // warranted. A revoked grant surfaces on the next sync as an `unauthorized`
    // API error, which is the signal that can be trusted.
    // A stored credential is the whole answer, and its absence means this
    // account was never connected rather than that something withdrew it —
    // the remedy differs: one asks the operator to connect, the other to
    // authenticate again.
    return readConnectionState(async () => {
      if (hasBrokerBinding("notion", ctx.accountId, ctx.configDir)) {
        // The broker holds the grant and refreshes it; a binding that reads
        // is the stored answer. A connection the broker has lost surfaces on
        // the next sync as an `auth` failure.
        await readBrokerBinding("notion", ctx.accountId, ctx.configDir);
        return { status: "connected" };
      }
      if (!hasTokens(ctx.accountId, ctx.configDir)) return { status: "never-connected" };
      const tokens = loadTokens(ctx.accountId, ctx.configDir);
      if (!tokens.access_token) throw new Error("Unreadable Notion token");
      return { status: "connected" };
    });
  },

  async disposeContext() {
    // No persistent connections to clean up
  },

  sources: [
    {
      id: "notion-pages",
      name: "Notion Pages",
      description: "Pages from your Notion workspace",
      unitName: "pages",
      readsAttachments: true,
      attachmentPreviews: true,
      pictureCopies: true,
      catalogRank: 80,
      urlPatterns: [{ regex: "notion\\.so/[^?#]*([a-f0-9]{32})(?:[?].*|)$", idGroup: 1 }],
      // Notion's web app — `notion.so` also covers `www.notion.so` and any
      // `*.notion.so` workspace subdomain via the subdomain-match rule. Pages
      // are already ingested here, so the browser-capture source skips
      // the Notion UI.
      ownedWebDomains: ["notion.so"],
      urlCanonicalizer: {
        hosts: ["notion.so", "www.notion.so"],
        rules: [
          {
            match:
              "^https://(?:www\\.)?notion\\.so/[^?#]*?([a-f0-9]{8})-?([a-f0-9]{4})-?([a-f0-9]{4})-?([a-f0-9]{4})-?([a-f0-9]{12})(?:[?#].*)?$",
            replacement: "https://www.notion.so/$1$2$3$4$5",
          },
        ],
        browserIdentity: { part: "path", format: "uuid-suffix", canonicalHost: "www.notion.so" },
      },
      icon: notionIcon,
      contract: {
        outputRevision: 3,
        // The host resolves the stored cursor against this before `sync`
        // runs, so a value from a build that could not read it never reaches
        // `sync`.
        state: notionPagesStateSpec,
        requires: ["state-envelope"],
      },
      documentEventProfile: notionPagesDocumentProfile,
      // Notion caps API at ~3 req/s; a 30m cadence keeps us under the
      // limit across typical workspaces. The proper fix (in-cycle
      // rate-limit handling + database-list caching) is tracked separately.
      defaultSyncInterval: "30m",
      async create({ sourceId, providerId, dataCutoff, sourceConfig, host }, ctx) {
        const source = new NotionPagesSource(
          ctx.client,
          sourceId,
          providerId,
          dataCutoff,
          ctx.userMap,
          ctx.selfUserId,
          fileReader("page-files", { host, sourceConfig }),
          () => (databasesSources.get(ctx.accountId) ?? 0) > 0,
          (dataSourceId) => movedInto(ctx.accountId).add(dataSourceId),
          holdersOf(ctx.accountId),
        );
        // Surface the icon at the runtime instance level too. The
        // collector only ships instance-level icons to the gateway's
        // sync_state.icon column — descriptor-level icons get lost.
        return {
          icon: notionIcon,
          sync: (cursor, opts) =>
            skipQuietSteps((at) => source.sync(at, opts), cursor, opts?.signal),
          onResync: () => source.startOver(),
        };
      },
    },
    {
      id: "notion-databases",
      name: "Notion Databases",
      description: "Structured data from your Notion databases",
      unitName: "rows",
      readsAttachments: true,
      attachmentPreviews: true,
      pictureCopies: true,
      icon: notionDatabaseIcon,
      contract: {
        outputRevision: 3,
        // The host resolves the stored cursor against this before
        // `syncStructured` runs, so a value from a build that could not read
        // it never reaches the source.
        state: notionDatabasesStateSpec,
        // The version-1 → 2 step ends a rewalk whose accumulated ids can no
        // longer be attributed to a database. A host that ignored the
        // declaration would hand that version-1 value straight to a decoder
        // that accepts it — the rewalk would resume believing an empty
        // accumulator was everything it had read, and close by claiming only
        // the databases walked after the upgrade. Refusing the package is the
        // safe end of that.
        apiVersion: 2,
        requires: ["state-envelope", "snapshot-sessions"],
      },
      documentEventProfile: notionDatabasesDocumentProfile,
      // Dynamic schemas — each page's analytics write carries its own table's
      // schema, discovered from that database's properties at sync time.
      analyticsSchemas: [],
      // Notion databases are the worst offender for rate
      // limits because each sync enumerates databases + queries all rows.
      // 30m default buys headroom while the loop-tightening work lands.
      defaultSyncInterval: "30m",
      async create({ sourceId, providerId, dataCutoff, sourceConfig, host }, ctx) {
        const source = new NotionDatabasesSource(
          ctx.client,
          sourceId,
          providerId,
          dataCutoff,
          ctx.userMap,
          {
            selfUserId: ctx.selfUserId,
            files: fileReader("row-files", { host, sourceConfig }),
            movedIn: movedInto(ctx.accountId),
            holders: holdersOf(ctx.accountId),
          },
        );
        countDatabasesSource(ctx.accountId, 1);
        let counted = true;
        return {
          icon: notionDatabaseIcon,
          dispose: () => {
            if (counted) countDatabasesSource(ctx.accountId, -1);
            counted = false;
            return Promise.resolve();
          },
          sync: () => Promise.resolve(emptySync()),
          syncStructured: (cursor, opts) =>
            skipQuietSteps(
              (at) => source.syncStructured(at, opts),
              validateNotionDatabasesCursor(cursor),
              opts?.signal,
            ),
          onResync: () => source.startOver(),
          analyticsSchemas: [],
        };
      },
    },
  ],
});
