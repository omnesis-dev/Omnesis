// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import { SyncError } from "@omnesis/types";
import { bankAccountsSchema, bankBalancesSchema, bankTransactionsSchema } from "./schemas.js";
import { isWrongTransactionsPeriod } from "./client.js";
import {
  BOOKED_STATUS,
  accountToRecord,
  balancesToRecords,
  laterDate,
  processTransactionsPage,
  retirableFormerKeys,
  seenSince,
  supersededKeys,
} from "./normalizer.js";
import {
  bootstrapAccountDir,
  completedBootstrapMarker,
  invalidateBootstrapCache,
  loadSession,
  migrateBootstrapCaches,
  readBootstrapPage,
  removeBootstrapCaches,
  type BootstrapMarker,
} from "./session.js";
import type { HistoryCoverage, StructuredSyncResult } from "@omnesis/source-sdk";
import type { DocumentInput, ProviderId, SourceId, SyncIssue } from "@omnesis/types";
import type { EnableBankingTransport, TransactionsStrategy } from "./client.js";
import type { SeenTransactions } from "./normalizer.js";
import type {
  EbTransactionsPage,
  EnableBankingCursor,
  StoredSession,
  StoredSessionAccount,
} from "./types.js";

const log = createLogger("provider:enable-banking:accounts");

/** Incremental overlap: re-fetch the last 7 days so late-booked entries land. */
const INCREMENTAL_OVERLAP_DAYS = 7;

/**
 * Network fallback window when the auth-time full-history cache is absent. Some
 * banks serve less than this, so it is always requested with the `longest`
 * strategy, which returns what they do serve instead of failing.
 */
const FALLBACK_WINDOW_DAYS = 90;

/** How long after a refused continuation key a window may start over again. */
const WINDOW_RESTART_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Enable Banking captures full transaction history only in the few minutes
 * after SCA (`prefetchFullHistory`, provider.ts). ASPSPs are not required to
 * hand over an account's complete lifetime even in that window, and nothing
 * in the response says whether they did — so a bootstrap drained from that
 * cache can never be vouched for as `"complete"`, only reported `"unknown"`.
 */
const FULL_HISTORY_COVERAGE_DETAIL =
  "Banks decide how much past history they share, and do not say whether it is all of it. Older transactions the bank did not share are not here.";

/**
 * Coverage claim for a page fetched with an explicit `dateFrom` lower bound —
 * the 90-day fallback window used when the full-history cache is absent,
 * or belongs to a superseded consent, or when an account has no
 * watermark yet. Unlike the cache-drain path, this source knows exactly what
 * it left out: everything before `dateFrom`.
 */
function fallbackWindowCoverage(accountKey: string): {
  coverage: HistoryCoverage;
  detail: string;
  coverageSubject: string;
} {
  return {
    coverage: "partial",
    // What is missing, not what is held. Naming the date a page happened to
    // start from described an account holding three months as holding a week
    // and re-dated itself every tick; naming a span from now is the same error
    // reversed, since an account connected a year ago has since accumulated a
    // year. Only the gap below the connection is fixed, so that is what it
    // says.
    detail: `Account …${accountKey.slice(-6)}: the full-history capture was unavailable when it was connected, so nothing from before roughly ${FALLBACK_WINDOW_DAYS} days prior to that is here. Re-connecting the bank fetches the rest.`,
    // One connection speaks for several accounts, and they can disagree.
    coverageSubject: accountKey,
  };
}

/** YYYY-MM-DD in UTC. */
export function utcDateOf(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Day-aligned date arithmetic on YYYY-MM-DD strings. */
export function minusDays(isoDate: string, days: number): string {
  const t = Date.parse(`${isoDate}T00:00:00.000Z`);
  return new Date(t - days * 86_400_000).toISOString().slice(0, 10);
}

export interface EnableBankingAccountsSourceOptions {
  /** Injectable clock for deterministic tests. */
  now?: () => Date;
  /** Config dir override (tests). */
  configDir?: string;
  dataCutoff?: string;
}

type Result = StructuredSyncResult<EnableBankingCursor>;

/** One normalized transactions page and the window state it leaves behind. */
interface ProcessedPage {
  records: Record<string, unknown>[];
  documents: DocumentInput[];
  /** Keys of stored rows this page replaces. */
  retiredKeys: string[];
  windowFormerKeys?: Record<string, string>;
  windowMaxBookingDate?: string;
  windowHashCounts: Record<string, number>;
  windowSeen: SeenTransactions;
}

/**
 * Hybrid structured source for one connected bank (one Enable Banking
 * session). Emits `bank_accounts` / `bank_balances` / `bank_transactions`
 * rows plus a searchable document per transaction. See the cursor type for
 * the phase machine; identity is `account_key` throughout, with the
 * session-scoped `uid` looked up fresh from `session.json` on every page.
 */
export class EnableBankingAccountsSource {
  private readonly now: () => Date;
  private readonly configDir?: string;
  private readonly dataCutoff?: string;
  private migratedConsent?: string;

  constructor(
    private readonly client: EnableBankingTransport,
    private readonly providerId: ProviderId,
    private readonly sourceId: SourceId,
    private readonly accountId: string,
    opts: EnableBankingAccountsSourceOptions = {},
  ) {
    this.now = opts.now ?? (() => new Date());
    this.configDir = opts.configDir;
    this.dataCutoff = opts.dataCutoff;
  }

  async syncStructured(cursor: EnableBankingCursor | null): Promise<Result> {
    const session = loadSession(this.accountId, this.configDir);
    if (!session) {
      throw new SyncError(
        "auth",
        `No Enable Banking session for ${this.accountId} — re-run the auth flow to re-consent.`,
      );
    }

    if (this.migratedConsent !== session.session_id) {
      migrateBootstrapCaches(this.accountId, this.configDir);
      this.migratedConsent = session.session_id;
    }

    const from = withStatePerAccount(withKnownWindow(cursor), session);
    const phase = from?.phase ?? "accounts";
    switch (phase) {
      case "accounts":
        return this.accountsPage(session, from);
      case "bootstrap":
        return this.bootstrapPage(session, from ?? { phase: "bootstrap" });
      case "balances":
        return this.initialBalancesPage(session, from ?? { phase: "balances" });
      case "incremental":
        return this.incrementalPage(session, from ?? { phase: "incremental" });
    }
  }

  // ── Phase: accounts ───────────────────────────────────────────────

  private accountsPage(session: StoredSession, cursor: EnableBankingCursor | null): Result {
    return {
      analytics: { tableName: bankAccountsSchema.tableName, records: this.accountRecords(session) },
      cursor: {
        phase: "bootstrap",
        accountIndex: 0,
        ...carriedState(cursor),
      },
      hasMore: true,
    };
  }

  private accountRecords(session: StoredSession): Record<string, unknown>[] {
    const syncedAt = this.now().toISOString();
    return session.accounts.map((account) =>
      accountToRecord(account, {
        sourceAccountId: this.accountId,
        bankName: session.aspsp.name,
        country: session.aspsp.country,
        syncedAt,
      }),
    );
  }

  // ── Phase: bootstrap ──────────────────────────────────────────────

  /** `failed` counts the accounts this same page already could not read. */
  private async bootstrapPage(
    session: StoredSession,
    cursor: EnableBankingCursor,
    failed = 0,
  ): Promise<Result> {
    const accountIndex = cursor.accountIndex ?? 0;
    if (accountIndex >= session.accounts.length) {
      return {
        cursor: {
          phase: "balances",
          ...carriedState(cursor),
        },
        hasMore: true,
      };
    }

    const account = session.accounts[accountIndex];
    const cacheDir = bootstrapAccountDir(this.accountId, account.account_key, this.configDir);
    const marker = completedBootstrapMarker(cacheDir, this.configDir);

    // Which way this account is walked is what its coverage claim rests on
    // later; the watermark cannot carry it, because an account with nothing in
    // the window has no watermark either way.
    const reached = (reach: "full" | "window"): EnableBankingCursor => ({
      ...cursor,
      bootstrapReach: { ...(cursor.bootstrapReach ?? {}), [stateKey(session, account)]: reach },
    });

    if (marker !== null) {
      return this.bootstrapFromCache(session, reached("full"), account, cacheDir, marker, failed);
    }
    return this.bootstrapFromNetwork(session, reached("window"), failed);
  }

  /** Drain the raw pages the auth flow prefetched (full history, offline). */
  private async bootstrapFromCache(
    session: StoredSession,
    cursor: EnableBankingCursor,
    account: StoredSessionAccount,
    cacheDir: string,
    marker: BootstrapMarker,
    failed: number,
  ): Promise<Result> {
    // Stale cache: the marker belongs to a consent other than the current
    // one (e.g. a re-consent whose prefetch died before reaching this
    // account). Invalidate and fall back to the network window with clean
    // window state. Unreadable caches instead remain intact for recovery.
    if (marker.sessionId !== session.session_id) {
      log.warn(
        `Bootstrap cache for ${this.accountId} account …${account.account_key.slice(-6)} belongs to a previous consent; falling back to ${FALLBACK_WINDOW_DAYS}d network fetch`,
      );
      invalidateBootstrapCache(cacheDir);
      return this.bootstrapFromNetwork(
        session,
        { ...withoutWindow(cursor), ...givenUpState(cursor, stateKey(session, account)) },
        failed,
      );
    }

    // Stale cursor: it records the consent epoch it started draining, and a
    // re-consent mid-drain wiped and renumbered the cache (and may have
    // reordered session.accounts) underneath it. Restart the bootstrap walk
    // from the first account — idempotent thanks to the
    // [account_key, transaction_key] PK upserts. At most one restart: every
    // epoch the cursor can adopt equals the current session_id (the branch
    // above filters any other cache), so a restarted walk never mismatches.
    if (cursor.bootstrapSessionId !== undefined && cursor.bootstrapSessionId !== marker.sessionId) {
      log.warn(
        `Bootstrap cache for ${this.accountId} was rewritten by a newer consent mid-drain; restarting the bootstrap walk from the first account`,
      );
      return this.bootstrapPage(session, {
        phase: "bootstrap",
        accountIndex: 0,
        ...givenUpState(cursor, stateKey(session, account)),
      });
    }

    const accountIndex = cursor.accountIndex ?? 0;
    const pageIndex = cursor.cachePageIndex ?? 0;
    const totalPages = marker.pages;

    if (pageIndex >= totalPages) {
      // Empty cache (account had no history) — account done.
      return this.advanceBootstrapAccount(
        session,
        { ...cursor, bootstrapSessionId: marker.sessionId },
        account,
        emptyPage(cursor),
        {
          coverage: "unknown",
          detail: FULL_HISTORY_COVERAGE_DETAIL,
          coverageSubject: account.account_key,
        },
      );
    }

    const page = readBootstrapPage(cacheDir, pageIndex, this.configDir);
    const processed = this.processPage(session, account, cursor, page.transactions, true);

    const isLastPage = pageIndex + 1 >= totalPages;
    if (isLastPage) {
      return this.advanceBootstrapAccount(
        session,
        { ...cursor, bootstrapSessionId: marker.sessionId },
        account,
        processed,
        {
          coverage: "unknown",
          detail: FULL_HISTORY_COVERAGE_DETAIL,
          coverageSubject: account.account_key,
        },
      );
    }
    return {
      ...this.transactionOutput(account, processed),
      progress: {
        phase: "bootstrap",
        processed: processed.records.length,
        coverage: "unknown",
        detail: FULL_HISTORY_COVERAGE_DETAIL,
        coverageSubject: account.account_key,
      },
      cursor: {
        phase: "bootstrap",
        accountIndex,
        cachePageIndex: pageIndex + 1,
        bootstrapSessionId: marker.sessionId,
        ...windowState(processed),
        ...carriedState(cursor),
      },
      hasMore: true,
    };
  }

  /** No usable cache — fetch the last 90 days, or what the bank serves of them. */
  private async bootstrapFromNetwork(
    session: StoredSession,
    cursor: EnableBankingCursor,
    failed: number,
  ): Promise<Result> {
    const accountIndex = cursor.accountIndex ?? 0;
    const account = session.accounts[accountIndex];
    const dateFrom = minusDays(utcDateOf(this.now()), FALLBACK_WINDOW_DAYS);

    let page;
    try {
      page = await this.client.getTransactions(account.uid, {
        dateFrom,
        strategy: "longest",
        transactionStatus: BOOKED_STATUS,
        continuationKey: cursor.continuationKey,
      });
    } catch (err) {
      if (this.mayRestartWindow(err, cursor)) {
        return this.restartWindowAfterStaleContinuation(
          account,
          dateFrom,
          {
            phase: "bootstrap",
            accountIndex,
            bootstrapSessionId: cursor.bootstrapSessionId,
            ...givenUpState(cursor, stateKey(session, account), dateFrom),
          },
          err,
        );
      }
      const issue = this.transactionsIssue(session, account, err, failed);
      if (accountIndex + 1 >= session.accounts.length) {
        return {
          issues: [issue],
          cursor: {
            phase: "balances",
            ...givenUpState(cursor, stateKey(session, account), dateFrom),
          },
          hasMore: true,
        };
      }
      return withIssue(
        issue,
        await this.bootstrapPage(
          session,
          {
            phase: "bootstrap",
            accountIndex: accountIndex + 1,
            bootstrapSessionId: cursor.bootstrapSessionId,
            ...givenUpState(cursor, stateKey(session, account), dateFrom),
          },
          failed + 1,
        ),
      );
    }
    const processed = this.processPage(session, account, cursor, page.transactions);

    if (page.continuation_key) {
      return {
        ...this.transactionOutput(account, processed),
        progress: {
          phase: "bootstrap",
          processed: processed.records.length,
          ...fallbackWindowCoverage(account.account_key),
        },
        cursor: {
          phase: "bootstrap",
          accountIndex,
          continuationKey: page.continuation_key,
          bootstrapSessionId: cursor.bootstrapSessionId,
          windowRestartedAt: cursor.windowRestartedAt,
          ...windowState(processed),
          ...carriedState(cursor),
        },
        hasMore: true,
      };
    }
    return this.advanceBootstrapAccount(
      session,
      cursor,
      account,
      processed,
      fallbackWindowCoverage(account.account_key),
      dateFrom,
    );
  }

  /** Current account's window is complete: promote the watermark, move on. */
  private advanceBootstrapAccount(
    session: StoredSession,
    cursor: EnableBankingCursor,
    account: StoredSessionAccount,
    processed: ProcessedPage,
    coverage: { coverage: HistoryCoverage; detail: string; coverageSubject?: string },
    /** Where the window began; the cached history has no lower bound. */
    dateFrom = "",
  ): Result {
    const accountIndex = cursor.accountIndex ?? 0;
    const completed = this.completeWindow(cursor, stateKey(session, account), processed, dateFrom);
    const moreAccounts = accountIndex + 1 < session.accounts.length;
    return {
      ...this.transactionOutput(account, processed, completed.replacedKeys),
      progress: {
        phase: moreAccounts ? "bootstrap" : "balances",
        processed: processed.records.length,
        ...coverage,
      },
      cursor: {
        phase: moreAccounts ? "bootstrap" : "balances",
        accountIndex: moreAccounts ? accountIndex + 1 : undefined,
        bootstrapSessionId: moreAccounts ? cursor.bootstrapSessionId : undefined,
        ...completed.carried,
      },
      hasMore: true,
    };
  }

  // ── Phase: balances (initial snapshot, ends the bootstrap tick) ──

  private async initialBalancesPage(
    session: StoredSession,
    cursor: EnableBankingCursor,
  ): Promise<Result> {
    // Reaching this phase means every bootstrap page (cached or network) has
    // been ingested and its cursor persisted — the prefetched raw history is
    // now redundant on disk, so it goes.
    removeBootstrapCaches(this.accountId, this.configDir);
    const { records, snapshotDate, issues } = await this.fetchAllBalances(session);
    return {
      analytics: { tableName: bankBalancesSchema.tableName, records },
      issues,
      cursor: {
        phase: "incremental",
        ...carriedState(cursor),
        // A balance that could not be fetched is fetched again next tick.
        lastBalancesDate: issues.length === 0 ? snapshotDate : cursor.lastBalancesDate,
      },
      hasMore: false,
    };
  }

  // ── Phase: incremental ────────────────────────────────────────────

  private async incrementalPage(
    session: StoredSession,
    cursor: EnableBankingCursor,
  ): Promise<Result> {
    let stage = cursor.incStage;
    if (!stage) {
      // Tick start: refresh accounts + balances on the first tick of each
      // UTC day (3 calls/account/day nominal — headroom under the 4/day
      // ASPSP cap); otherwise go straight to transactions.
      const balancesDue = utcDateOf(this.now()) !== cursor.lastBalancesDate;
      stage = balancesDue ? "accounts-refresh" : "transactions";
    }

    if (stage === "accounts-refresh") {
      // No API call — re-emits session accounts so the transient uid column
      // (and any renamed accounts) stay fresh after a re-consent.
      return {
        analytics: {
          tableName: bankAccountsSchema.tableName,
          records: this.accountRecords(session),
        },
        cursor: { ...baseIncrementalCursor(cursor), incStage: "balances" },
        hasMore: true,
      };
    }

    if (stage === "balances") {
      const { records, snapshotDate, issues } = await this.fetchAllBalances(session);
      return {
        analytics: { tableName: bankBalancesSchema.tableName, records },
        issues,
        cursor: {
          ...baseIncrementalCursor(cursor),
          // A balance that could not be fetched is fetched again next tick;
          // the transactions go ahead either way.
          lastBalancesDate: issues.length === 0 ? snapshotDate : cursor.lastBalancesDate,
          incStage: "transactions",
          incrementalAccountIndex: 0,
        },
        hasMore: true,
      };
    }

    return this.incrementalTransactionsPage(session, cursor);
  }

  /** `failed` counts the accounts this same page already could not read. */
  private async incrementalTransactionsPage(
    session: StoredSession,
    cursor: EnableBankingCursor,
    failed = 0,
  ): Promise<Result> {
    const accountIndex = cursor.incrementalAccountIndex ?? 0;
    if (accountIndex >= session.accounts.length) {
      return {
        cursor: baseIncrementalCursor(cursor),
        hasMore: false,
      };
    }

    const account = session.accounts[accountIndex];
    const today = utcDateOf(this.now());
    const lastBookingDate = earlierDate(
      cursor.lastBookingDates?.[stateKey(session, account)],
      today,
    );
    // Accounts first seen after bootstrap (e.g. added on re-consent) have no
    // watermark — use the 90-day fallback window rather than full history.
    const dateFrom = lastBookingDate
      ? minusDays(lastBookingDate, INCREMENTAL_OVERLAP_DAYS)
      : minusDays(today, FALLBACK_WINDOW_DAYS);
    // Three cases, and the watermark alone separates only two of them.
    //
    // An account walked from the prefetch cache holds its full history and has
    // nothing to report — even if that history is empty, which is precisely
    // the account the watermark cannot speak for: it never acquires one, and
    // reading its absence as the 90-day fallback tells the operator their
    // bank's full-history capture failed when it succeeded, permanently,
    // because nothing later would revise it.
    //
    // An account walked from the network took the fallback and is missing
    // everything before its window. An account this cursor has never walked at
    // all — one that appeared in the session after bootstrap ran — is on the
    // fallback too, and is the case the recorded reach cannot answer, so the
    // watermark still decides it.
    const reach = cursor.bootstrapReach?.[stateKey(session, account)];
    const coverage =
      reach === "full"
        ? undefined
        : reach === "window" || !lastBookingDate
          ? fallbackWindowCoverage(account.account_key)
          : undefined;

    let page: EbTransactionsPage;
    let windowStrategy = cursor.windowStrategy;
    try {
      ({ page, windowStrategy } = await this.fetchIncrementalPage(account, cursor, {
        dateFrom,
        strategy: windowStrategy ?? (lastBookingDate ? "default" : "longest"),
      }));
    } catch (err) {
      if (this.mayRestartWindow(err, cursor)) {
        return this.restartWindowAfterStaleContinuation(
          account,
          dateFrom,
          {
            ...baseIncrementalCursor(cursor),
            ...givenUpState(cursor, stateKey(session, account), dateFrom),
            incStage: "transactions",
            incrementalAccountIndex: accountIndex,
          },
          err,
        );
      }
      // The watermark stays where it was, so the next sync asks for the whole
      // window again.
      const issue = this.transactionsIssue(session, account, err, failed);
      const next = {
        ...baseIncrementalCursor(cursor),
        ...givenUpState(cursor, stateKey(session, account), dateFrom),
      };
      if (accountIndex + 1 >= session.accounts.length) {
        return { issues: [issue], cursor: next, hasMore: false };
      }
      return withIssue(
        issue,
        await this.incrementalTransactionsPage(
          session,
          { ...next, incStage: "transactions", incrementalAccountIndex: accountIndex + 1 },
          failed + 1,
        ),
      );
    }
    const processed = this.processPage(session, account, cursor, page.transactions);

    if (page.continuation_key) {
      return {
        ...this.transactionOutput(account, processed),
        issues: [],
        progress: coverage
          ? { phase: "incremental", processed: processed.records.length, ...coverage }
          : undefined,
        cursor: {
          ...baseIncrementalCursor(cursor),
          incStage: "transactions",
          incrementalAccountIndex: accountIndex,
          continuationKey: page.continuation_key,
          windowStrategy,
          windowRestartedAt: cursor.windowRestartedAt,
          ...windowState(processed),
        },
        hasMore: true,
      };
    }

    // Window complete for this account — promote the watermark.
    const completed = this.completeWindow(cursor, stateKey(session, account), processed, dateFrom);
    const moreAccounts = accountIndex + 1 < session.accounts.length;
    return {
      ...this.transactionOutput(account, processed, completed.replacedKeys),
      // Said on every page: an empty list is what clears the report of an
      // account that could not be read on an earlier sync.
      issues: [],
      progress: coverage
        ? { phase: "incremental", processed: processed.records.length, ...coverage }
        : undefined,
      cursor: moreAccounts
        ? {
            ...baseIncrementalCursor(cursor),
            ...completed.carried,
            incStage: "transactions",
            incrementalAccountIndex: accountIndex + 1,
          }
        : { ...baseIncrementalCursor(cursor), ...completed.carried },
      hasMore: moreAccounts,
    };
  }

  /**
   * One page of an account's incremental window. A window resumes from the last
   * transaction seen, so an account with no movement for months, or a collector
   * that was off for as long, asks for dates the bank may no longer serve. The
   * same request would be refused on every later sync, so the window starts
   * over with the `longest` strategy and takes what the bank still has.
   */
  private async fetchIncrementalPage(
    account: StoredSessionAccount,
    cursor: EnableBankingCursor,
    window: { dateFrom: string; strategy: TransactionsStrategy },
  ): Promise<{ page: EbTransactionsPage; windowStrategy: EnableBankingCursor["windowStrategy"] }> {
    const fetchPage = (strategy: TransactionsStrategy) =>
      this.client.getTransactions(account.uid, {
        dateFrom: window.dateFrom,
        strategy,
        transactionStatus: BOOKED_STATUS,
        continuationKey: cursor.continuationKey,
      });
    try {
      return {
        page: await fetchPage(window.strategy),
        windowStrategy: cursor.windowStrategy,
      };
    } catch (err) {
      const refusedDates =
        window.strategy === "default" && !cursor.continuationKey && isWrongTransactionsPeriod(err);
      if (!refusedDates) throw err;
      log.info(
        `The bank does not serve transactions from ${window.dateFrom} for ${this.accountId} account …${account.account_key.slice(-6)}; fetching the longest period it does`,
      );
      return { page: await fetchPage("longest"), windowStrategy: "longest" };
    }
  }

  // ── Shared helpers ────────────────────────────────────────────────

  /**
   * Whether a failed request should start its window over: its continuation
   * key was refused, and the window has not already started over recently. Past
   * that the key is not what is wrong, and the failure is the account's.
   */
  private mayRestartWindow(err: unknown, cursor: EnableBankingCursor): boolean {
    const refused = err instanceof SyncError && err.kind === "unknown";
    if (cursor.continuationKey === undefined || !refused) return false;
    if (cursor.windowRestartedAt === undefined) return true;
    const sinceRestart = this.now().getTime() - Date.parse(cursor.windowRestartedAt);
    return !(sinceRestart < WINDOW_RESTART_INTERVAL_MS);
  }

  /**
   * The report for an account whose transactions could not be fetched, so the
   * bank's other accounts still sync. Throws instead when the failure stops
   * the whole connection, or when no account could be read and the sync would
   * otherwise call itself a success. Accounts are skipped within one page, so
   * the cursor then still stands at the first of them and a retry asks for all.
   */
  private transactionsIssue(
    session: StoredSession,
    account: StoredSessionAccount,
    err: unknown,
    failed: number,
  ): SyncIssue {
    if (!isAccountScopedFailure(err) || failed + 1 === session.accounts.length) throw err;
    const subject = accountSubject(account);
    log.warn(
      `Transactions for ${this.accountId} ${subject} unavailable (${err.message}); syncing the other accounts`,
    );
    return {
      code: "transactions-unavailable",
      scope: "partition",
      kind: err.kind,
      count: 1,
      subject,
      message: `The transactions of ${subject} could not be refreshed: ${err.message}`,
      ...(err.remediation ? { remediation: err.remediation } : {}),
    };
  }

  /**
   * A transactions request carrying a continuation key was rejected with a
   * non-auth, non-rate-limit 4xx — the key is dead (expired query handle,
   * or minted against a replaced session). Retrying it would wedge the
   * source forever; instead drop the key and all window state so the next
   * page restarts the current window from its date_from. The
   * [account_key, transaction_key] PK upserts make the re-fetch idempotent.
   */
  private restartWindowAfterStaleContinuation(
    account: StoredSessionAccount,
    dateFrom: string,
    restartCursor: EnableBankingCursor,
    err: unknown,
  ): Result {
    log.warn(
      `Continuation key for ${this.accountId} account …${account.account_key.slice(-6)} was rejected (${(err as Error).message}); restarting the window from ${dateFrom}`,
    );
    return {
      cursor: { ...restartCursor, windowRestartedAt: this.now().toISOString() },
      hasMore: true,
    };
  }

  /**
   * Every account's balances, and an issue for each account whose balances
   * could not be fetched. A balance is a daily snapshot beside the
   * transactions, so a bank failing that one request must not hold back this
   * account's transactions, or any other account's: the failure is reported
   * as an issue of the page — which also clears it once a later fetch
   * succeeds — and the tick goes on. A failure that stops every request on
   * this connection (auth, the bank's rate limit, the network) is still
   * thrown, since the transactions would meet it too.
   */
  private async fetchAllBalances(session: StoredSession): Promise<{
    records: Record<string, unknown>[];
    snapshotDate: string;
    issues: SyncIssue[];
  }> {
    // snapshot_date is ALWAYS the UTC date of the fetch — "latest
    // observation that day". Two same-day fetches upsert the same PK; a
    // midnight-crossing retry leaves one benign extra row.
    const snapshotDate = utcDateOf(this.now());
    const records: Record<string, unknown>[] = [];
    const issues: SyncIssue[] = [];
    for (const account of session.accounts) {
      let balances;
      try {
        balances = await this.client.getBalances(account.uid);
      } catch (err) {
        if (!isAccountScopedFailure(err)) throw err;
        const subject = accountSubject(account);
        log.warn(
          `Balances for ${this.accountId} ${subject} unavailable (${err.message}); syncing transactions anyway`,
        );
        issues.push({
          code: "balances-unavailable",
          scope: "partition",
          kind: err.kind,
          count: 1,
          subject,
          message: `The balance of ${subject} could not be refreshed: ${err.message}`,
          ...(err.remediation ? { remediation: err.remediation } : {}),
        });
        continue;
      }
      const result = balancesToRecords(balances, {
        accountKey: account.account_key,
        sourceAccountId: this.accountId,
        snapshotDate,
        accountCurrency: account.currency,
      });
      for (const reason of result.skipped) {
        log.error(`Skipping balance entry for ${this.accountId}: ${reason}`);
      }
      records.push(...result.records);
    }
    return { records, snapshotDate, issues };
  }

  private processPage(
    session: StoredSession,
    account: StoredSessionAccount,
    cursor: EnableBankingCursor,
    transactions: Parameters<typeof processTransactionsPage>[0],
    fromCache = false,
  ): ProcessedPage {
    const hashCounts = { ...(cursor.windowHashCounts ?? {}) };
    const processed = processTransactionsPage(transactions, {
      account,
      sourceAccountId: this.accountId,
      bankName: session.aspsp.name,
      providerId: this.providerId,
      sourceId: this.sourceId,
      dataCutoff: this.dataCutoff,
      hashCounts,
    });
    for (const reason of processed.skipped) {
      log.error(`Skipping malformed record for ${this.accountId}: ${reason}`);
    }
    if (processed.nonBooked > 0) {
      log.debug(
        `Skipped ${processed.nonBooked}/${processed.total} non-booked transactions for ${this.accountId} (response-path booked-only filter)`,
      );
    }
    log.debug(
      `entry_reference present on ${processed.entryRefPresent}/${processed.total} transactions for ${this.accountId}`,
    );
    const windowMaxBookingDate = laterDate(cursor.windowMaxBookingDate, processed.maxBookingDate);
    const key = stateKey(session, account);
    const previous = cursor.recentSeen?.[key];
    let windowSeen = { ...(cursor.windowSeen ?? {}), ...processed.seen };
    if (fromCache && !previous && !cursor.unfinishedSeen?.[key] && windowMaxBookingDate) {
      // Cached history covers years and there is nothing to compare it with;
      // only what the next window will list again is worth carrying.
      windowSeen = seenSince(windowSeen, this.overlapStart(windowMaxBookingDate));
    }
    return {
      records: processed.records,
      documents: processed.documents,
      // Rows stored by an earlier version can sit under another key. Once an
      // account has a recorded window, its rows are all under current ones.
      retiredKeys: previous ? [] : processed.formerIds,
      windowFormerKeys: previous
        ? undefined
        : { ...(cursor.windowFormerKeys ?? {}), ...processed.formerContentKeys },
      windowMaxBookingDate,
      windowHashCounts: hashCounts,
      windowSeen,
    };
  }

  /** Where the window after one that reached `bookingDate` starts. */
  private overlapStart(bookingDate: string): string {
    return minusDays(
      earlierDate(bookingDate, utcDateOf(this.now())) ?? bookingDate,
      INCREMENTAL_OVERLAP_DAYS,
    );
  }

  /**
   * Close an account's window: promote its watermark, and retire the rows the
   * bank now lists under another key. `dateFrom` is where the window began, or
   * empty when it had no lower bound; `key` is the account's `stateKey`.
   */
  private completeWindow(
    cursor: EnableBankingCursor,
    key: string,
    processed: ProcessedPage,
    dateFrom: string,
  ): { carried: ReturnType<typeof carriedState>; replacedKeys: string[] } {
    const carried = carriedState(cursor);
    // Never past today: a bank can book ahead, and a window starting from a
    // future date would skip everything booked before it.
    const watermark = laterDate(
      earlierDate(carried.lastBookingDates[key], utcDateOf(this.now())),
      earlierDate(processed.windowMaxBookingDate, utcDateOf(this.now())),
    );
    const { [key]: unfinished, ...otherUnfinished } = carried.unfinishedSeen ?? {};
    const previous = { ...(carried.recentSeen?.[key] ?? {}), ...(unfinished ?? {}) };
    const superseded = supersededKeys(previous, processed.windowSeen, dateFrom);
    const gone = new Set(superseded);
    const listed = {
      ...Object.fromEntries(Object.entries(previous).filter(([k]) => !gone.has(k))),
      ...processed.windowSeen,
    };
    return {
      replacedKeys: [
        ...superseded,
        ...retirableFormerKeys(
          processed.windowFormerKeys ?? {},
          processed.windowHashCounts,
          dateFrom,
        ),
      ],
      carried: {
        ...carried,
        unfinishedSeen: Object.keys(otherUnfinished).length > 0 ? otherUnfinished : undefined,
        lastBookingDates: watermark
          ? { ...carried.lastBookingDates, [key]: watermark }
          : carried.lastBookingDates,
        recentSeen: {
          ...(carried.recentSeen ?? {}),
          [key]: watermark ? seenSince(listed, this.overlapStart(watermark)) : listed,
        },
      },
    };
  }

  /** A page's rows and documents, with the ones they replace removed. */
  private transactionOutput(
    account: StoredSessionAccount,
    processed: ProcessedPage,
    replaced: string[] = [],
  ): Pick<Result, "analytics" | "documents" | "deletedExternalIds"> {
    const retired = [...new Set([...processed.retiredKeys, ...replaced])];
    return {
      analytics: {
        tableName: bankTransactionsSchema.tableName,
        records: processed.records,
        ...(retired.length > 0
          ? {
              deletedKeys: retired.map((transaction_key) => ({
                account_key: account.account_key,
                transaction_key,
              })),
            }
          : {}),
      },
      documents: processed.documents,
      ...(retired.length > 0
        ? { deletedExternalIds: retired.map((key) => `${account.account_key}:${key}`) }
        : {}),
    };
  }
}

/**
 * Whether a failed request concerns only the account it was for: a bank-side
 * error, a server error, or a client error about that account. Auth, rate
 * limits and an unreachable network stop every request on the connection.
 */
function isAccountScopedFailure(err: unknown): err is SyncError {
  return err instanceof SyncError && (err.kind === "transient" || err.kind === "unknown");
}

/** The name an account goes by where its full number must not appear. */
function accountSubject(account: StoredSessionAccount): string {
  return `account …${account.account_key.slice(-6)}`;
}

/**
 * What every cursor carries from one account, stage and tick to the next.
 *
 * Cursors are built field by field rather than spread, so that window state
 * never leaks into the next window. Every field is optional, so a typecheck
 * cannot see one left out: a field that has to survive belongs here.
 */
function carriedState(cursor: EnableBankingCursor | null) {
  return {
    lastBookingDates: cursor?.lastBookingDates ?? {},
    bootstrapReach: cursor?.bootstrapReach,
    recentSeen: cursor?.recentSeen,
    unfinishedSeen: cursor?.unfinishedSeen,
  };
}

/**
 * `carriedState` when an account's window is given up, with what it stored.
 * Nothing booked before `dateFrom`, where the window began, is listed again.
 */
function givenUpState(cursor: EnableBankingCursor, key: string, dateFrom = "") {
  const carried = carriedState(cursor);
  const stored = cursor.windowSeen ?? {};
  if (Object.keys(stored).length === 0) return carried;
  return {
    ...carried,
    unfinishedSeen: {
      ...(carried.unfinishedSeen ?? {}),
      [key]: seenSince({ ...(carried.unfinishedSeen?.[key] ?? {}), ...stored }, dateFrom),
    },
  };
}

/**
 * What the cursor's per-account state is filed under: the `account_key`, or
 * the key and what tells the accounts apart where a connection has several
 * under one. Their rows share the key, but each is read on its own, so one
 * account's progress must never stand for another's.
 */
function stateKey(session: StoredSession, account: StoredSessionAccount): string {
  const shared = session.accounts.some(
    (other) => other !== account && other.account_key === account.account_key,
  );
  if (!shared) return account.account_key;
  const { account_key, currency, name, product, cash_account_type } = account;
  return JSON.stringify([account_key, currency, name, product, cash_account_type]);
}

/** The `account_key` and currency a `stateKey` was made from. */
function parseStateKey(key: string): { accountKey: string; currency: string | null } | null {
  if (!key.startsWith("[")) return null;
  try {
    const [accountKey, currency] = JSON.parse(key) as [string, string | null];
    return { accountKey, currency };
  } catch {
    return null;
  }
}

/**
 * The cursor with each account's state under its current `stateKey`. That key
 * changes when a renewed consent renames an account, or changes whether others
 * share its `account_key`; state left behind would make the account look new
 * and skip whatever happened since its watermark.
 */
function withStatePerAccount(
  cursor: EnableBankingCursor | null,
  session: StoredSession,
): EnableBankingCursor | null {
  if (!cursor) return cursor;
  const held = new Set(
    [cursor.lastBookingDates, cursor.bootstrapReach, cursor.recentSeen, cursor.unfinishedSeen]
      .map((state) => Object.keys(state ?? {}))
      .flat(),
  );
  const current = new Set(session.accounts.map((account) => stateKey(session, account)));
  const unclaimed = [...held].filter((key) => !current.has(key));
  const moves = new Map<string, string>();
  const missing = () =>
    session.accounts
      .map((account) => ({ account, to: stateKey(session, account) }))
      .filter(({ to }) => !held.has(to) && !moves.has(to));
  const claim = (matches: (a: string | null, b: string | null) => boolean): void => {
    for (const { account, to } of missing()) {
      const index = unclaimed.findIndex((key) => {
        const parsed = parseStateKey(key);
        return (
          parsed?.accountKey === account.account_key && matches(parsed.currency, account.currency)
        );
      });
      if (index >= 0) moves.set(to, unclaimed.splice(index, 1)[0]);
    }
  };
  claim((a, b) => a === b);
  claim((a, b) => a === null || b === null);
  for (const { account, to } of missing()) {
    // Filed when the accounts sharing the key were not told apart: it is every
    // one of theirs.
    if (held.has(account.account_key)) moves.set(to, account.account_key);
  }
  if (moves.size === 0) return cursor;
  const move = <T>(state: Record<string, T> | undefined): Record<string, T> | undefined => {
    if (!state) return state;
    const next = { ...state };
    for (const from of moves.values()) delete next[from];
    for (const [to, from] of moves) if (from in state) next[to] = state[from];
    return next;
  };
  return {
    ...cursor,
    lastBookingDates: move(cursor.lastBookingDates),
    bootstrapReach: move(cursor.bootstrapReach),
    recentSeen: move(cursor.recentSeen),
    unfinishedSeen: move(cursor.unfinishedSeen),
  };
}

/** The cursor at the start of the window it is in. */
function withoutWindow(cursor: EnableBankingCursor): EnableBankingCursor {
  return {
    ...cursor,
    cachePageIndex: undefined,
    continuationKey: undefined,
    windowStrategy: undefined,
    windowMaxBookingDate: undefined,
    windowHashCounts: undefined,
    windowSeen: undefined,
    windowFormerKeys: undefined,
  };
}

/**
 * A window in progress without `windowSeen` stored its first pages under keys
 * an earlier version derived. It starts over, so those rows are listed again
 * and replaced rather than left beside their new ones.
 */
function withKnownWindow(cursor: EnableBankingCursor | null): EnableBankingCursor | null {
  const inProgress = cursor?.continuationKey !== undefined || cursor?.cachePageIndex !== undefined;
  return cursor && inProgress && !cursor.windowSeen ? withoutWindow(cursor) : cursor;
}

/** A page with the report of an account skipped on the way to it. */
function withIssue(issue: SyncIssue, page: Result): Result {
  return { ...page, issues: [issue, ...(page.issues ?? [])] };
}

/** What a window carries from one of its pages to the next. */
function windowState(processed: ProcessedPage) {
  return {
    windowMaxBookingDate: processed.windowMaxBookingDate,
    windowHashCounts: processed.windowHashCounts,
    windowSeen: processed.windowSeen,
    windowFormerKeys: processed.windowFormerKeys,
  };
}

/** A page that adds nothing to the window `cursor` is in. */
function emptyPage(cursor: EnableBankingCursor): ProcessedPage {
  return {
    records: [],
    documents: [],
    retiredKeys: [],
    windowMaxBookingDate: cursor.windowMaxBookingDate,
    windowHashCounts: cursor.windowHashCounts ?? {},
    windowSeen: cursor.windowSeen ?? {},
    windowFormerKeys: cursor.windowFormerKeys,
  };
}

/** Incremental cursor with all transient in-tick/window state cleared. */
function baseIncrementalCursor(cursor: EnableBankingCursor): EnableBankingCursor {
  return {
    phase: "incremental",
    lastBalancesDate: cursor.lastBalancesDate,
    ...carriedState(cursor),
  };
}

/** The earlier of a date that may be absent and a limit. */
function earlierDate(date: string | undefined, limit: string): string | undefined {
  return date !== undefined && date > limit ? limit : date;
}
