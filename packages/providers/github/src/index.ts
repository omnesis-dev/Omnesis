// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  defineProvider,
  readConnectionState,
  withFilterLists,
  type SourceParam,
} from "@omnesis/source-sdk";
import { SourceId } from "@omnesis/types";
import {
  BrokeredCredentials,
  hasBrokerBinding,
  listBrokeredAccountIds,
  readBrokerBinding,
  readProviderAccountOrLegacyCredentials,
} from "@omnesis/core";
import { GithubClient } from "./client.js";
import {
  ACCOUNT_LABEL_REGEX,
  accountIdFor,
  accountLogin,
  authFlow as githubAuthFlow,
  authenticate as githubAuthenticate,
  cleanupCredentials as githubCleanupCredentials,
  discoverAccounts,
  hasCredentials,
  loadToken,
  GITHUB_USER_ID_PARAM,
  verifyGithubIdentity,
} from "./provider.js";
import { githubCredentialsSpec } from "./credentials-spec.js";
import { parseAuthors } from "./commit-selection.js";
import { githubCommitsDocumentProfile, githubThreadsDocumentProfile } from "./document-profiles.js";
import { githubCommitsIcon, githubThreadsIcon } from "./icons.js";
import { GithubThreadsSource } from "./threads.js";
import { GithubCommitsSource } from "./commits.js";
import { REPOSITORY_FIELD } from "./repositories.js";
import { githubCommitsStateSpec, githubThreadsStateSpec } from "./state.js";
import { validateGithubCommitsCursor, validateGithubThreadsCursor } from "./types.js";
import type { GithubContext } from "./types.js";

export { GithubClient } from "./client.js";
export { githubCredentialsSpec } from "./credentials-spec.js";
export { GithubThreadsSource } from "./threads.js";
export { GithubCommitsSource } from "./commits.js";
export {
  commitToDocument,
  discussionToDocument,
  extractMentions,
  isBot,
  parseNoreplyEmail,
  threadToDocument,
  THREADS_RENDER_VERSION,
  COMMITS_RENDER_VERSION,
} from "./normalizer.js";
export { parseRepoFilter, resolveRepos } from "./repo-selection.js";
export { REPOSITORY_FIELD, inRepository, repositoryList } from "./repositories.js";
export type { GithubContext, GithubThreadsCursor, GithubCommitsCursor } from "./types.js";

/**
 * Connection and repository settings shared by both source entries.
 *
 * The repository list is the selection that matters: a fine-grained token can
 * read every public repository on GitHub, so the repositories a token names
 * govern only its private access, not what ends up indexed.
 */
const REPO_PARAMS: SourceParam[] = [
  {
    name: "accountLabel",
    change: "fixed",
    label:
      "Connection name — only for a second token for the same GitHub user, such as one " +
      "scoped to an organization. Name it after that scope. It is read when the connection " +
      "is made: to rename one later, remove the source and add it again.",
    type: "string" as const,
    required: false,
    placeholder: "acme-org",
    validate: (value: string) =>
      value.trim() === "" || ACCOUNT_LABEL_REGEX.test(value.trim())
        ? null
        : "Use letters, digits, dashes or underscores — for example the organization name.",
  },
  {
    name: "repos",
    change: "resync",
    label:
      "Repositories to index (comma-separated owner/repo). Leave empty to index every " +
      "repository this token lists: the ones you own, the ones you were added to as a " +
      "collaborator, and those belonging to organizations you are a member of. Naming " +
      "them indexes exactly those — entries outside that set are skipped, since a " +
      "token's own repository selection governs only its private access.",
    type: "string" as const,
    required: false,
    placeholder: "acme/widgets, acme/docs",
  },
  {
    name: "excludeRepos",
    change: "resync",
    label:
      "Repositories to skip (comma-separated owner/repo) — removes individual " +
      "repositories, whether the list above is set or left empty.",
    type: "string" as const,
    required: false,
    placeholder: "acme/scratch",
  },
  {
    name: "forks",
    change: "resync",
    label: "Forks",
    type: "select" as const,
    required: false,
    help:
      "Whether repositories you forked are indexed when the repository list is empty. " +
      "A fork named in the list is always indexed.",
    options: [
      { value: "include", label: "Index forks" },
      { value: "exclude", label: "Skip forks" },
    ],
  },
];

/**
 * Settings only the commits source reads: whose commits, and on which
 * branches. A fork carries its upstream project's whole history, so an author
 * filter is what keeps the index to the operator's own work there.
 */
const COMMIT_PARAMS: SourceParam[] = [
  {
    name: "authors",
    change: "resync",
    label: "Only commits by",
    type: "string" as const,
    required: false,
    placeholder: "me, maya@example.org",
    help:
      "Comma-separated GitHub logins or commit emails; me is this account, matching the " +
      "emails linked to it. Leave empty to " +
      "index every author's commits. A commit that only names you as a co-author is not matched.",
    validate: (value: string) => {
      try {
        parseAuthors(value, "me");
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    },
  },
  {
    name: "branches",
    change: "resync",
    label: "Branches",
    type: "select" as const,
    required: false,
    help:
      "Which branches to read commits from. Every branch is best combined with an author " +
      "filter: unfiltered, it reads each branch's whole history.",
    options: [
      { value: "default", label: "Default branch" },
      { value: "all", label: "Every branch" },
    ],
  },
];

/**
 * Thread and commit URLs resolve to documents by regex extraction — the
 * captured group IS the document's external id, which is deliberately the
 * public URL path. A single capture group per pattern: the resolver reads
 * `match[1]` only.
 */
const THREAD_URL_PATTERNS = [
  { regex: "github\\.com/([^/\\s]+/[^/\\s#?]+/(?:issues|pull|discussions)/\\d+)" },
];
const COMMIT_URL_PATTERNS = [{ regex: "github\\.com/([^/\\s]+/[^/\\s#?]+/commit/[0-9a-f]{40})" }];

/**
 * Collapse GitHub's equivalent URL flavours onto the canonical thread/commit
 * form so a URL seen anywhere (a transcript, an email) dedups against the
 * document's own `source_url`. Fragments (`#issuecomment-…`) and tracking
 * params are already stripped by the generic normalization pass; these rules
 * handle path variants and the API-host forms.
 */
const GITHUB_URL_CANONICALIZER = {
  hosts: ["github.com", "www.github.com", "api.github.com"],
  // Rules are first-match-wins, so each is host-tolerant (`(?:www\.)?`) and
  // the bare www-strip rule sits LAST as the residual — otherwise a
  // `www.github.com/o/r/pull/5/files` URL would stop at the www strip and
  // keep its `/files` suffix.
  rules: [
    // API forms → web forms. PRs surface as both `/pulls/N` (the PR API) and
    // `/issues/N` (the shared conversation API); both resolve, `/pulls/N`
    // to the pull path.
    {
      match: "^https://(?:www\\.)?api\\.github\\.com/repos/([^/]+/[^/]+)/pulls/(\\d+)(?:[/?#].*)?$",
      replacement: "https://github.com/$1/pull/$2",
    },
    {
      match:
        "^https://(?:www\\.)?api\\.github\\.com/repos/([^/]+/[^/]+)/issues/(\\d+)(?:[/?#].*)?$",
      replacement: "https://github.com/$1/issues/$2",
    },
    {
      match:
        "^https://(?:www\\.)?api\\.github\\.com/repos/([^/]+/[^/]+)/commits/([0-9a-f]{40})(?:[/?#].*)?$",
      replacement: "https://github.com/$1/commit/$2",
    },
    // Sub-pages, export suffixes, and queries of a thread (`/pull/5/files`,
    // `/pull/5/commits`, `/pull/5.diff`, `/pull/5?w=1`) all mean the thread
    // itself.
    {
      match:
        "^https://(?:www\\.)?github\\.com/([^/]+/[^/]+/(?:pull|issues|discussions)/\\d+)[./?#].*$",
      replacement: "https://github.com/$1",
    },
    // Same for a commit's sub-pages and export suffixes (`.patch`, `.diff`).
    {
      match: "^https://(?:www\\.)?github\\.com/([^/]+/[^/]+/commit/[0-9a-f]{40})[./?#].*$",
      replacement: "https://github.com/$1",
    },
    { match: "^https://www\\.github\\.com/(.*)$", replacement: "https://github.com/$1" },
  ],
};

export default defineProvider<GithubContext>({
  provider: { id: "github", name: "GitHub" },
  permissionRequirements: [],
  authType: "api-key",
  credentials: githubCredentialsSpec,

  /**
   * GitHub through the credential broker: either a user OAuth grant (Nango
   * `github`, OAUTH2) or a personal access token held as an API key (Nango
   * `github-pat`, API_KEY, the token in `apiKey`). Both are sent the same way,
   * as a bearer token, so either fits the one purpose.
   */
  broker: {
    fileKey: "github",
    purposes: [{ id: "default", label: "GitHub", brokerProviders: ["github", "github-pat"] }],
    params: [
      {
        name: "accountLabel",
        label:
          "Connection name — only for a second token for the same GitHub user, such as one " +
          "scoped to an organization. Name it after that scope.",
        required: false,
      },
    ],
    // The same derivation as a sign-in here: the login `GET /user` reports,
    // plus the label only the operator can supply, since no API the token can
    // call names the scope it was issued for (see `accountIdFor`).
    async resolveAccount(credentials, params) {
      const { login, id } = await new GithubClient(() => credentials.token()).getUser();
      return {
        accountId: accountIdFor(login, params.accountLabel),
        params: { [GITHUB_USER_ID_PARAM]: String(id) },
      };
    },
    verify: (accountId, binding) => verifyGithubIdentity(accountId, () => binding),
  },

  // An account id here is a login, optionally followed by the name of the
  // organization a second token is scoped to. Both halves are declared rather
  // than left to be parsed back out: the login is who this is, and the label
  // is which world the token can see — a distinction no API the token can call
  // will report, which is why the operator supplies it at connect time.
  async discover(ctx) {
    const ids = new Set(discoverAccounts(ctx?.configDir).map(String));
    for (const id of listBrokeredAccountIds("github", ctx?.configDir)) ids.add(id);
    return [...ids].map((id) => {
      const login = accountLogin(id);
      const label = id.slice(login.length + 1);
      return {
        id,
        subject: { kind: "handle" as const, value: login },
        ...(label ? { tenant: { id: label } } : {}),
      };
    });
  },

  async authFlow(params, callbacks, ctx) {
    const accountId = await githubAuthFlow(params, callbacks, ctx);
    return String(accountId);
  },

  authenticate: githubAuthenticate,

  async cleanupCredentials(accountId: string, ctx) {
    await githubCleanupCredentials(accountId, ctx?.configDir);
  },

  async createContext({ accountId, dataCutoff, host }) {
    let client: GithubClient;
    if (hasBrokerBinding("github", accountId, host?.configDir)) {
      // Asked of the broker per request and never written down: the binding
      // is all this account keeps on disk.
      const credentials = await BrokeredCredentials.load("github", accountId, host?.configDir, {
        verify: verifyGithubIdentity(accountId, () => credentials.binding),
      });
      client = new GithubClient(() => credentials.token(), {
        invalidateToken: () => credentials.invalidate(),
      });
    } else {
      client = new GithubClient(await loadToken(accountId, host?.configDir));
    }
    return { client, accountId, dataCutoff, configDir: host?.configDir };
  },

  credentialState(ctx) {
    // Offline: a stored token means authenticated. A network probe here can
    // only add false negatives — an outage or a rate limit would park the
    // source in needs-auth and prompt a re-auth that cannot resolve it. A
    // genuinely revoked token surfaces as SyncError("auth") from the sync.
    // A stored credential is the whole answer, and its absence means this
    // account was never connected rather than that something withdrew it —
    // the remedy differs: one asks the operator to connect, the other to
    // authenticate again.
    return readConnectionState(async () => {
      if (hasBrokerBinding("github", String(ctx.accountId), ctx.configDir)) {
        // The broker holds the credential; a binding that reads is the stored
        // answer. A connection the broker has lost surfaces on the next sync
        // as an `auth` failure.
        await readBrokerBinding("github", String(ctx.accountId), ctx.configDir);
        return { status: "connected" };
      }
      if (!hasCredentials(String(ctx.accountId), ctx.configDir))
        return { status: "never-connected" };
      const fields = await readProviderAccountOrLegacyCredentials(
        "github",
        String(ctx.accountId),
        ctx.configDir,
      );
      if (!fields?.token) throw new Error("Unreadable GitHub credential");
      return { status: "connected" };
    });
  },

  async disposeContext() {
    // Stateless HTTP client — nothing to clean up.
  },

  sources: [
    {
      id: "github",
      name: "GitHub",
      description:
        "Issues, pull requests, and discussions from your GitHub repositories — each thread with its comments and reviews as one searchable document",
      unitName: "threads",
      icon: githubThreadsIcon,
      contract: {
        // 2: every document carries the id of its repository (`extra.repositoryIds`).
        // 3: every document declares its posts as items.
        outputRevision: 3,
        // The host resolves the stored cursor against this before `sync`
        // runs, so a value from a build that could not read it never
        // reaches `sync`.
        state: githubThreadsStateSpec,
        // The version-1 → 2 step ends a snapshot whose accumulated ids can no
        // longer be attributed to a repository. A host that ignored the
        // declaration would hand that version-1 value to a decoder that now
        // refuses it, and the source would re-bootstrap the whole account
        // instead of finishing the cycle it was in.
        apiVersion: 2,
        requires: ["state-envelope", "snapshot-sessions"],
      },
      urlPatterns: THREAD_URL_PATTERNS,
      urlCanonicalizer: GITHUB_URL_CANONICALIZER,
      selfIdentity: { aliasPrefix: "github", accountPattern: "^([^@]+)" },
      documentEventProfile: githubThreadsDocumentProfile,
      resyncCost:
        "This reads every issue, pull request and discussion again from GitHub. When GitHub's hourly limit is reached, the sync waits for the next hour and carries on.",
      defaultSyncInterval: "15m",
      params: REPO_PARAMS,
      async create({ sourceId, providerId, accountId, dataCutoff, sourceConfig }, ctx) {
        const source = new GithubThreadsSource({
          client: ctx.client,
          providerId,
          sourceId,
          commitsSourceId: SourceId(`github-commits:${accountId}`),
          accountId: String(accountId),
          selfLogin: accountLogin(String(accountId)),
          dataCutoff,
          sourceConfig,
        });
        return withFilterLists(
          {
            icon: githubThreadsIcon,
            sync: (cursor) => source.sync(validateGithubThreadsCursor(cursor)),
          },
          { [REPOSITORY_FIELD]: source.repositories.filterList },
        );
      },
    },
    {
      id: "github-commits",
      name: "GitHub Commits",
      description:
        "Commits on your repositories' default branches, or every branch, optionally only yours — message, author, stats, and changed-file paths (never the code itself)",
      unitName: "commits",
      icon: githubCommitsIcon,
      contract: {
        // 2: every document carries the id of its repository (`extra.repositoryIds`).
        outputRevision: 2,
        // The host resolves the stored cursor against this before `sync`
        // runs, so a value from a build that could not read it never
        // reaches `sync`.
        state: githubCommitsStateSpec,
        // The version-1 → 2 step ends a snapshot whose accumulated ids can no
        // longer be attributed to a repository. A host that ignored the
        // declaration would hand that version-1 value to a decoder that now
        // refuses it, and the source would re-bootstrap the whole account
        // instead of finishing the cycle it was in.
        apiVersion: 2,
        requires: ["state-envelope", "snapshot-sessions"],
      },
      urlPatterns: COMMIT_URL_PATTERNS,
      urlCanonicalizer: GITHUB_URL_CANONICALIZER,
      selfIdentity: { aliasPrefix: "github", accountPattern: "^([^@]+)" },
      documentEventProfile: githubCommitsDocumentProfile,
      resyncCost:
        "This reads every commit again, one request to GitHub each. GitHub normally allows 5,000 requests an hour, and the sync waits for the next hour whenever that runs out.",
      defaultSyncInterval: "15m",
      params: [...REPO_PARAMS, ...COMMIT_PARAMS],
      async create({ sourceId, providerId, accountId, dataCutoff, sourceConfig }, ctx) {
        const source = new GithubCommitsSource({
          client: ctx.client,
          providerId,
          sourceId,
          selfLogin: accountLogin(String(accountId)),
          dataCutoff,
          sourceConfig,
        });
        return withFilterLists(
          {
            icon: githubCommitsIcon,
            sync: (cursor) => source.sync(validateGithubCommitsCursor(cursor)),
          },
          { [REPOSITORY_FIELD]: source.repositories.filterList },
        );
      },
    },
  ],
});
