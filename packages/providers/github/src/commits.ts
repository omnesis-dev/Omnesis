// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import { SyncError } from "@omnesis/types";
import { syncPage } from "@omnesis/source-sdk";
import { COMMITS_RENDER_VERSION, commitToDocument } from "./normalizer.js";
import { commitExternalId } from "./types.js";
import { reconcileMissingRepos } from "./repo-selection.js";
import { commitQueries, commitSelection, selectionKey } from "./commit-selection.js";
import { Repositories, inRepository } from "./repositories.js";
import {
  gapRepo,
  takeUnreadRepos,
  resumeRepoSnapshot,
  startRepoSnapshot,
  withRepoSnapshot,
} from "./repo-snapshot.js";
import { INCREMENTAL_MARGIN_MS, SNAPSHOT_INTERVAL_MS, shouldEnterSnapshotMode } from "./threads.js";
import type { CommitQuery } from "./commit-selection.js";
import type { SourceConfig } from "@omnesis/core";
import type { DocumentInput, ProviderId, SourceId } from "@omnesis/types";
import type { SyncResult } from "@omnesis/source-sdk";
import type { GithubClient } from "./client.js";
import type { GithubCommitsCursor, RepoCommitState } from "./types.js";

const log = createLogger("source:github-commits");

/** Commit details fetched (one REST call each) per sync page. */
const COMMIT_BATCH = 20;
/** Prefer draining pending over starting another repo beyond this size. */
const MAX_PENDING_BEFORE_MATERIALIZE = 500;
const MAX_PENDING = 100_000;
/**
 * Short-sha memory per repo — the order-independent freshness test, and what
 * lets the snapshot walk spot force-pushed-in commits whose dates predate
 * the watermark.
 */
const MAX_KNOWN_SHAS = 100_000;
const SHORT_SHA_LEN = 12;
/** Listing pages fetched per discovery `sync()` call (incremental walks). */
const MAX_LANE_PAGES_PER_CALL = 30;

function marginBefore(wm: string | undefined) {
  if (!wm) return undefined;
  return new Date(new Date(wm).getTime() - INCREMENTAL_MARGIN_MS).toISOString();
}

export interface GithubCommitsSourceOptions {
  client: GithubClient;
  providerId: ProviderId;
  sourceId: SourceId;
  /** The account's GitHub login, for `authorIsSelf`. */
  selfLogin?: string;
  dataCutoff?: string;
  sourceConfig?: SourceConfig;
  snapshotIntervalMs?: number;
  now?: () => number;
}

/**
 * One document per commit on each repo's default branch — or every branch,
 * and only some authors' commits, as the source's commit selection says
 * (see `commit-selection.ts`) — with message, author, stats, and changed-file
 * paths; never the diff. Discovery lists commits with a `since` pinned at
 * lane start (committer-date watermark); freshness
 * is judged by the known-sha set, never by listing order. A daily snapshot
 * re-lists everything so force-pushed-away commits sweep via
 * `presentExternalIds` and force-pushed-in commits are noticed as unknown
 * shas.
 *
 * Every document carries GitHub's id of the repository it sits in; see
 * `repositories.ts`.
 */
export class GithubCommitsSource {
  private readonly opts: GithubCommitsSourceOptions;
  private readonly now: () => number;
  /** The account's repositories: the id on every document, and the published list. */
  readonly repositories: Repositories;

  constructor(opts: GithubCommitsSourceOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
    this.repositories = new Repositories(
      opts.client,
      opts.sourceConfig as Record<string, unknown> | undefined,
      this.now,
    );
  }

  async sync(cursor: GithubCommitsCursor | null): Promise<SyncResult<GithubCommitsCursor>> {
    try {
      return await this.runSync(cursor);
    } catch (err) {
      if (err instanceof SyncError) throw err;
      throw new SyncError("unknown", err instanceof Error ? err.message : String(err), {
        cause: err,
      });
    }
  }

  private async runSync(
    cursor: GithubCommitsCursor | null,
  ): Promise<SyncResult<GithubCommitsCursor>> {
    // A recognized legacy cursor can decode without its saved documents
    // carrying current metadata. Re-read under the same external identities;
    // the next committed page carries the current render tag exactly once.
    const cur: GithubCommitsCursor = { ...(cursor ?? {}), renderVersion: COMMITS_RENDER_VERSION };
    if (cursor && cursor.renderVersion !== COMMITS_RENDER_VERSION) {
      // Keep repository omission evidence: a format refresh must not bypass
      // the ordinary two-strike protection when discovery misses a repository.
      cur.repos = Object.fromEntries(
        Object.entries(cursor.repos ?? {}).map(([repo, state]) => [
          repo,
          { ...state, knownShas: undefined },
        ]),
      );
      cur.pending = [];
      cur.discoveryQueue = undefined;
      cur.lane = undefined;
      cur.snapshot = undefined;
      cur.snapshotRepos = undefined;
      cur.snapshotMode = false;
      cur.lastSnapshotAt = undefined;
    }
    const pending: string[] = [...(cur.pending ?? [])];
    const pendingSet = new Set(pending);

    // Cycle start.
    if (cur.discoveryQueue === undefined && !cur.lane && pending.length === 0) {
      cur.cycleStartedAt = new Date(this.now()).toISOString();
      const repoList = (await this.repositories.list()).map((repo) => repo.full_name);
      cur.discoveryQueue = [...repoList];
      const selection = commitSelection(
        this.opts.sourceConfig as Record<string, unknown> | undefined,
        this.opts.selfLogin,
      );
      // A changed selection is read in full at once: a narrower one has
      // documents to sweep, and a wider one has history older than every
      // watermark to discover. Neither waits for the daily snapshot. The
      // known shas go too: they record what this source has indexed, and a
      // narrowing sweep un-indexes commits a later widening must fetch again.
      const selectionChanged = selectionKey(selection) !== selectionKey(cur.selection);
      cur.selection = selectionKey(selection) === "" ? undefined : selection;
      if (selectionChanged) {
        for (const state of Object.values(cur.repos ?? {})) delete state.knownShas;
      }
      cur.snapshotMode =
        selectionChanged ||
        shouldEnterSnapshotMode(
          cur,
          this.now,
          this.opts.snapshotIntervalMs ?? SNAPSHOT_INTERVAL_MS,
        );
      const reconciled = reconcileMissingRepos({
        repoList,
        knownRepos: Object.keys(cur.repos ?? {}),
        missing: cur.missingRepos,
        snapshot: cur.snapshotMode,
        dropRepoState: (repo) => delete cur.repos?.[repo],
      });
      cur.missingRepos = reconciled.missing;
      cur.snapshotRepos = cur.snapshotMode ? [...repoList, ...reconciled.swept] : undefined;
      cur.snapshot = cur.snapshotMode
        ? startRepoSnapshot(cur.snapshotRepos ?? [], reconciled)
        : undefined;
      if (selectionChanged) log.info(`Commit selection changed — reading every repository in full`);
      log.info(
        `Cycle start: ${repoList.length} repos, snapshot=${cur.snapshotMode ? "yes" : "no"}`,
      );
      if (repoList.length === 0) return this.finishCycle(cur, []);
      return syncPage([], cur, { hasMore: true });
    }

    // Discovery: a bounded slice of listing pages per call. At the hard
    // pending cap the lane pauses and materialization drains.
    if (
      (cur.lane ||
        ((cur.discoveryQueue?.length ?? 0) > 0 &&
          pending.length < MAX_PENDING_BEFORE_MATERIALIZE)) &&
      pending.length < MAX_PENDING
    ) {
      await this.runDiscoverySlice(cur, pending, pendingSet);
      cur.pending = pending;
      return syncPage([], cur, { hasMore: true });
    }

    // Materialization: fetch details for a batch of shas.
    if (pending.length > 0) {
      const docs = await this.materializeBatch(cur, pending);
      cur.pending = pending;
      const moreWork =
        pending.length > 0 || (cur.discoveryQueue?.length ?? 0) > 0 || cur.lane !== undefined;
      if (!moreWork) return this.finishCycle(cur, docs);
      return syncPage(docs, cur, { hasMore: true });
    }

    return this.finishCycle(cur, []);
  }

  private repoState(cur: GithubCommitsCursor, repo: string): RepoCommitState {
    cur.repos ??= {};
    cur.repos[repo] ??= {};
    return cur.repos[repo];
  }

  private finishCycle(
    cur: GithubCommitsCursor,
    docs: DocumentInput[],
  ): SyncResult<GithubCommitsCursor> {
    const wasSnapshot = cur.snapshotMode === true;
    const enumeration = resumeRepoSnapshot(cur);
    const frontier = takeUnreadRepos(cur);
    const startedAt = cur.cycleStartedAt;
    cur.cycleStartedAt = undefined;
    cur.discoveryQueue = undefined;
    cur.lane = undefined;
    cur.snapshotMode = false;
    cur.snapshotRepos = undefined;
    cur.snapshot = undefined;
    cur.pending = undefined;

    if (wasSnapshot) {
      cur.lastSnapshotAt = new Date(this.now()).toISOString();
      const issue = enumeration.withheldIssue();
      const issues = issue ? [issue] : [];
      if (!enumeration.complete) {
        log.warn(enumeration.withheldReason() ?? "Snapshot withheld");
        const claims = enumeration.claims();
        if (claims.length === 0) return syncPage(docs, cur, { hasMore: false, frontier, issues });
        log.info(
          `Claiming ${claims.length} repositories read in full — deletions are detected inside them and deferred for the rest.`,
        );
        return syncPage(docs, cur, { hasMore: false, frontier, presentClaims: claims, issues });
      }
      const present = enumeration.result();
      // A snapshot that enumerated nothing where commits previously existed is
      // suspicious, and is deliberately still published. Refusing it would not
      // delay the deletion, it would cancel it: a withheld snapshot tells the
      // gateway nothing, so nothing is marked and no deadline runs, and a
      // repository whose history was genuinely rewritten away would stay in
      // the index forever. Magnitude is the gateway's call — it knows how many
      // documents it holds and marks absences with a deadline. What this walk
      // owes it is the `incomplete` answer just above: whether the read
      // actually covered every repository.
      log.info(`Snapshot complete: ${present?.length ?? 0} commits present`);
      return syncPage(docs, cur, {
        hasMore: false,
        frontier,
        issues,
        presentExternalIds: present ?? [],
        // Dated from the start of the walk: what changed in a repository after
        // the walk passed it is not in this enumeration.
        watermark: { guarantee: "snapshot", observedAt: startedAt ?? cur.lastSnapshotAt },
      });
    }
    return syncPage(docs, cur, { hasMore: false, frontier });
  }

  // -------------------------------------------------------------------------
  // Discovery
  // -------------------------------------------------------------------------

  private async runDiscoverySlice(
    cur: GithubCommitsCursor,
    pending: string[],
    pendingSet: Set<string>,
  ): Promise<void> {
    let budget = MAX_LANE_PAGES_PER_CALL;
    while (budget > 0) {
      if (!cur.lane) {
        // Yield to materialization between repositories; see threads.ts for
        // why the entry check in `runSync` alone never does.
        if (pending.length >= MAX_PENDING_BEFORE_MATERIALIZE) return;
        const repo = cur.discoveryQueue?.shift();
        if (!repo) return;
        const state = this.repoState(cur, repo);
        cur.lane = {
          repo,
          since: cur.snapshotMode
            ? this.opts.dataCutoff
            : (marginBefore(state.wm) ?? this.opts.dataCutoff),
        };
      }
      try {
        budget -= 1;
        await this.listStep(cur, pending, pendingSet);
      } catch (err) {
        // A deleted repo or a revoked grant must not wedge the source. During
        // a snapshot the repository is recorded as a gap, so the rest of the
        // account still reconciles. An empty repository never reaches here —
        // the client maps its 409 to an empty listing.
        if (err instanceof SyncError && (err.kind === "permission" || err.kind === "unknown")) {
          const repo = cur.lane?.repo;
          log.warn(`Skipping commit listing for ${repo}: ${err.message}`);
          if (repo) gapRepo(cur, repo, err.message);
          cur.lane = undefined;
          continue;
        }
        throw err;
      }
      // The full-history snapshot walk commits page-by-page.
      if (cur.snapshotMode && cur.lane) return;
    }
  }

  private async listStep(
    cur: GithubCommitsCursor,
    pending: string[],
    pendingSet: Set<string>,
  ): Promise<void> {
    const lane = cur.lane!;
    const state = this.repoState(cur, lane.repo);
    const snapshot = cur.snapshotMode === true;
    if (!lane.queries) {
      const branches = cur.selection?.allBranches
        ? await this.opts.client.listBranches(lane.repo)
        : undefined;
      if (branches && state.branchWm) {
        const live = new Set(branches);
        for (const b of Object.keys(state.branchWm)) if (!live.has(b)) delete state.branchWm[b];
      }
      lane.queries = commitQueries(cur.selection, branches);
      lane.query = 0;
      // A lane resumed from a cursor written before listings existed is the
      // single default-branch listing, already `page` pages in.
      lane.listingPage = lane.page ?? 1;
      delete lane.page;
    }
    const query = lane.queries[lane.query ?? 0];
    const known = new Set(state.knownShas ?? []);
    const { rows, hasNextPage } = query
      ? await this.listQuery(
          lane.repo,
          this.querySince(cur, state, query),
          lane.listingPage ?? 1,
          query,
        )
      : { rows: [], hasNextPage: false };
    const freshShas: string[] = [];
    // Accumulated under this repository, not into one account-wide list: which
    // repository an id came from is what lets a walk that could not read one of
    // them still vouch for the rest.
    const presentThisPage: string[] = [];
    for (const row of rows) {
      const short = row.sha.slice(0, SHORT_SHA_LEN);
      if (snapshot) presentThisPage.push(commitExternalId(lane.repo, row.sha));
      if (!known.has(short)) {
        const ref = `${lane.repo}@${row.sha}`;
        if (pendingSet.has(ref)) {
          // already queued from a previous page/lane
        } else if (pending.length < MAX_PENDING) {
          pending.push(ref);
          pendingSet.add(ref);
          // Recorded as known at DISCOVERY time: pending + knownShas travel in
          // the same cursor, so they commit or are lost together.
          freshShas.push(short);
        } else {
          // Not recorded as known — rediscovered by the next listing. Lane-
          // scoped: any drop on any page withholds the watermark fold below.
          if (!lane.dropped) log.error(`Pending queue at cap — deferring refs to the next cycle`);
          lane.dropped = true;
        }
      }
      const date = row.commit.committer?.date ?? row.commit.author?.date;
      if (date && (!lane.newWm || date > lane.newWm)) lane.newWm = date;
      if (date && query?.branch !== undefined && (!lane.branchNewWm || date > lane.branchNewWm)) {
        lane.branchNewWm = date;
      }
    }
    if (freshShas.length > 0) {
      const merged = [...(state.knownShas ?? []), ...freshShas];
      state.knownShas =
        merged.length > MAX_KNOWN_SHAS ? merged.slice(merged.length - MAX_KNOWN_SHAS) : merged;
    }
    // The repository is read once the last page of its last listing is in.
    const nextQuery = (lane.query ?? 0) + 1;
    const repoDone = !hasNextPage && nextQuery >= lane.queries.length;
    // A branch is read once its last author's listing is (queries run branch
    // by branch). Each branch keeps its own watermark: a branch pushed late
    // carries commits older than another branch's newest, and one shared
    // watermark would list it from past them.
    if (
      !hasNextPage &&
      query?.branch !== undefined &&
      (repoDone || lane.queries[nextQuery]?.branch !== query.branch)
    ) {
      const seen = lane.branchNewWm;
      const prior = state.branchWm?.[query.branch];
      if (!lane.dropped && seen && (!prior || seen > prior)) {
        state.branchWm = { ...state.branchWm, [query.branch]: seen };
      }
      lane.branchNewWm = undefined;
    }
    if (snapshot) {
      withRepoSnapshot(cur, (enumeration) => {
        enumeration.add(lane.repo, presentThisPage);
        // The last page of this repository's last listing is the only place
        // its set becomes complete. Every other way out — a permission error,
        // an unknown error, a cycle that ends mid-listing — leaves before here.
        if (repoDone) enumeration.cover(lane.repo);
      });
    }
    if (hasNextPage) {
      lane.listingPage = (lane.listingPage ?? 1) + 1;
    } else if (!repoDone) {
      lane.query = nextQuery;
      lane.listingPage = 1;
    } else {
      // Fold the observed max committer date into the watermark only on a
      // completed, drop-free walk — an interrupted or capped walk re-runs
      // against the old `since` instead of losing the unseen tail.
      if (!lane.dropped && lane.newWm && (!state.wm || lane.newWm > state.wm)) {
        state.wm = lane.newWm;
      }
      cur.lane = undefined;
    }
  }

  /**
   * Where a listing starts: the lane's `since` for the default branch, and a
   * branch's own watermark for a named branch — or the cutoff for a branch
   * never read and on every snapshot, which reads full history.
   */
  private querySince(
    cur: GithubCommitsCursor,
    state: RepoCommitState,
    query: CommitQuery,
  ): string | undefined {
    if (query.branch === undefined) return cur.lane?.since;
    if (cur.snapshotMode) return this.opts.dataCutoff;
    return marginBefore(state.branchWm?.[query.branch]) ?? this.opts.dataCutoff;
  }

  /**
   * One page of one listing. A branch deleted after the lane listed the
   * repository's branches answers with an error; when a fresh branch list
   * confirms it is gone, it is an empty listing — its commits that are on no
   * other branch are genuinely gone — rather than a repository left unread.
   * A repository that itself vanished fails the fresh list and stays a gap.
   */
  private async listQuery(
    repo: string,
    since: string | undefined,
    page: number,
    query: CommitQuery,
  ) {
    try {
      return await this.opts.client.listCommits(repo, since, page, query);
    } catch (err) {
      if (
        query.branch === undefined ||
        !(err instanceof SyncError && (err.kind === "permission" || err.kind === "unknown"))
      ) {
        throw err;
      }
      const branches = await this.opts.client.listBranches(repo);
      if (branches.includes(query.branch)) throw err;
      log.info(`Branch ${query.branch} of ${repo} was deleted mid-walk — nothing left to list`);
      return { rows: [], hasNextPage: false };
    }
  }

  // -------------------------------------------------------------------------
  // Materialization
  // -------------------------------------------------------------------------

  private async materializeBatch(
    cur: GithubCommitsCursor,
    pending: string[],
  ): Promise<DocumentInput[]> {
    const batch = pending.slice(0, COMMIT_BATCH);
    const docs: DocumentInput[] = [];
    for (const ref of batch) {
      const at = ref.lastIndexOf("@");
      const repo = ref.slice(0, at);
      const sha = ref.slice(at + 1);
      if (!repo || !sha || at < 0) continue;
      try {
        const detail = await this.opts.client.getCommit(repo, sha);
        const committedAt = detail.commit.committer?.date ?? detail.commit.author?.date;
        if (!(this.opts.dataCutoff && committedAt && committedAt < this.opts.dataCutoff)) {
          docs.push(
            inRepository(
              commitToDocument(detail, repo, this.opts.providerId, this.opts.sourceId, {
                selfLogin: this.opts.selfLogin,
              }),
              await this.repositories.idOf(repo),
            ),
          );
        }
      } catch (err) {
        if (err instanceof SyncError && err.kind === "permission") {
          // The commit vanished (force-push) between listing and fetch.
          log.warn(`Commit ${ref} is gone — skipping`);
        } else {
          throw err;
        }
      }
    }
    pending.splice(0, batch.length);
    log.info(`Materialized ${docs.length}/${batch.length} commits (${pending.length} pending)`);
    return docs;
  }
}
