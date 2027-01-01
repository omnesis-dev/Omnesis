// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { assertNever, createLogger } from "@omnesis/core";
import {
  lunchflowAccountsSchema,
  lunchflowBalancesSchema,
  lunchflowTransactionsSchema,
} from "./schemas.js";
import {
  accountIdString,
  accountToRecord,
  balanceToRecord,
  processTransactionsPage,
  toAccountContext,
} from "./normalizer.js";
import {
  LUNCHFLOW_BALANCE_UNAVAILABLE,
  LUNCHFLOW_RECONNECTION_REQUIRED,
  LunchflowAccountGoneError,
  LunchflowAccountUnavailableError,
} from "./client.js";
import type { StructuredSyncResult } from "@omnesis/source-sdk";
import type { ProviderId, SourceId, SyncIssue } from "@omnesis/types";
import type { LunchflowTransport } from "./client.js";
import type { LunchflowCursor, LunchflowCursorAccount } from "./types.js";

const log = createLogger("provider:lunchflow:accounts");

/** Incremental overlap: re-fetch the last 7 days so late-posted entries land. */
const INCREMENTAL_OVERLAP_DAYS = 7;

/** Connection statuses we don't bother fetching transactions/balances for. */
const INACTIVE_STATUSES: ReadonlySet<string> = new Set(["DISCONNECTED", "ERROR"]);

/** Tells the owner that one of their accounts is not being read, and what to do. */
function unreadAccountIssue(name: string, reason: string): SyncIssue {
  return {
    code: "lunchflow-account-unread",
    scope: "partition",
    kind: "auth",
    count: 1,
    subject: name,
    message: `${name} ${reason}; its transactions and balances are not updating.`,
    remediation: {
      summary: `Reconnect ${name} in Lunch Flow`,
      steps: [
        `Sign in to Lunch Flow and reconnect ${name}, or remove it there if you no longer use it.`,
        "Omnesis needs no new sign-in: the next sync reads the account again.",
      ],
      restartRequired: false,
    },
  };
}

/**
 * The report for an account whose request failed, or null for a failure the
 * owner has nothing to learn from. Throws a failure that reaches every account.
 */
function accountFailureIssue(
  account: LunchflowCursorAccount,
  what: "transactions" | "balance",
  err: unknown,
): SyncIssue | null {
  const name = accountName(account);
  // An account that is gone or disconnected is reported once per sync, by the
  // transactions phase, which every sync runs for every account.
  const unread = (reason: string) =>
    what === "transactions" ? unreadAccountIssue(name, reason) : null;
  if (err instanceof LunchflowAccountGoneError) return unread("could not be found in Lunch Flow");
  if (!(err instanceof LunchflowAccountUnavailableError)) throw err;
  if (err.errorCode === LUNCHFLOW_RECONNECTION_REQUIRED) {
    return unread("has to be reconnected in Lunch Flow");
  }
  // Ordinary for an account Lunch Flow has only just connected.
  if (err.errorCode === LUNCHFLOW_BALANCE_UNAVAILABLE) return null;
  return {
    code: `lunchflow-${what}-unavailable`,
    scope: "partition",
    kind: err.kind,
    count: 1,
    subject: name,
    message: `The ${what} of ${name} could not be refreshed: ${err.message}`,
  };
}

/** Whether an account stays unreadable until the owner acts in Lunch Flow. */
function isAccountUnread(err: unknown): boolean {
  return (
    err instanceof LunchflowAccountGoneError ||
    (err instanceof LunchflowAccountUnavailableError &&
      err.errorCode === LUNCHFLOW_RECONNECTION_REQUIRED)
  );
}

/** The name an account goes by, as the owner sees it in Lunch Flow. */
function accountName(account: LunchflowCursorAccount): string {
  return account.name ?? account.institutionName ?? `Account ${account.id}`;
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

export interface LunchflowAccountsSourceOptions {
  /** Injectable clock for deterministic tests. */
  now?: () => Date;
  dataCutoff?: string;
}

type Result = StructuredSyncResult<LunchflowCursor>;

/**
 * Hybrid structured source for one Lunch Flow connection (one API key).
 * Fans out across every account the connection exposes — emitting
 * `lunchflow_accounts` / `lunchflow_balances` / `lunchflow_transactions`
 * rows plus a searchable document per transaction. See `LunchflowCursor` for
 * the phase machine; identity is the Lunch Flow account id throughout.
 */
export class LunchflowAccountsSource {
  private readonly now: () => Date;
  private readonly dataCutoff?: string;

  constructor(
    private readonly client: LunchflowTransport,
    private readonly providerId: ProviderId,
    private readonly sourceId: SourceId,
    /** Stamped on every row so a sibling connection's rows stay distinguishable. */
    private readonly accountId: string,
    opts: LunchflowAccountsSourceOptions = {},
  ) {
    this.now = opts.now ?? (() => new Date());
    this.dataCutoff = opts.dataCutoff;
  }

  async syncStructured(cursor: LunchflowCursor | null): Promise<Result> {
    const phase = cursor?.phase ?? "accounts";
    switch (phase) {
      case "accounts":
        return this.accountsPage(cursor);
      case "transactions":
        return this.transactionsPage(cursor ?? { phase: "transactions" });
      case "balances":
        return this.balancesPage(cursor ?? { phase: "balances" });
      // See #36 — a future `holdings` phase (GET /accounts/{id}/holdings)
      // would snapshot brokerage positions for accounts that support them.
      default:
        return assertNever(phase);
    }
  }

  // ── Phase: accounts ───────────────────────────────────────────────

  private async accountsPage(cursor: LunchflowCursor | null): Promise<Result> {
    const accounts = await this.client.listAccounts();
    const syncedAt = this.now().toISOString();
    // Not every account in /accounts carries its currency; stamp the others
    // from the one learned on a prior cycle (transactions/balances phases), so
    // it lands the cycle after the account's money is first fetched.
    const currencies = cursor?.currencies ?? {};
    const records = accounts.map((a) =>
      accountToRecord(a, {
        syncedAt,
        currency: currencies[accountIdString(a)],
        sourceAccountId: this.accountId,
      }),
    );

    // Fan out only over connected accounts; a DISCONNECTED/ERROR account
    // still gets its row above (so the user sees its status) but no fetch.
    const inactive = (a: (typeof accounts)[number]) =>
      Boolean(a.status && INACTIVE_STATUSES.has(a.status));
    const syncable: LunchflowCursorAccount[] = accounts
      .filter((a) => !inactive(a))
      .map(toAccountContext);
    // Assessed on every cycle, so an empty list says an account has recovered.
    const issues = accounts
      .filter(inactive)
      .map((a) =>
        unreadAccountIssue(accountName(toAccountContext(a)), "is not connected in Lunch Flow"),
      );

    if (syncable.length === 0) {
      return {
        analytics: { tableName: lunchflowAccountsSchema.tableName, records },
        cursor: {
          phase: "accounts",
          lastDates: cursor?.lastDates ?? {},
          lastBalancesDate: cursor?.lastBalancesDate,
          currencies,
        },
        hasMore: false,
        issues,
      };
    }

    return {
      analytics: { tableName: lunchflowAccountsSchema.tableName, records },
      cursor: {
        phase: "transactions",
        accounts: syncable,
        accountIndex: 0,
        lastDates: cursor?.lastDates ?? {},
        lastBalancesDate: cursor?.lastBalancesDate,
        currencies,
      },
      hasMore: true,
      issues,
    };
  }

  // ── Phase: transactions (per-account fanout) ──────────────────────

  /**
   * `skipped` holds the accounts this same page already could not read, and the
   * first failure worth retrying among them.
   */
  private async transactionsPage(
    cursor: LunchflowCursor,
    skipped: { count: number; failure?: unknown } = { count: 0 },
  ): Promise<Result> {
    const accounts = cursor.accounts ?? [];
    const accountIndex = cursor.accountIndex ?? 0;

    if (accountIndex >= accounts.length) {
      // Every account walked. Snapshot balances once per UTC day, else end.
      const balancesDue = utcDateOf(this.now()) !== cursor.lastBalancesDate;
      if (balancesDue) {
        return {
          cursor: {
            phase: "balances",
            accounts,
            accountIndex: 0,
            lastDates: cursor.lastDates ?? {},
            lastBalancesDate: cursor.lastBalancesDate,
            currencies: cursor.currencies ?? {},
          },
          hasMore: true,
        };
      }
      return {
        cursor: {
          phase: "accounts",
          lastDates: cursor.lastDates ?? {},
          lastBalancesDate: cursor.lastBalancesDate,
          currencies: cursor.currencies ?? {},
        },
        hasMore: false,
      };
    }

    const account = accounts[accountIndex];
    const today = utcDateOf(this.now());
    const lastDate = earlierDate(cursor.lastDates?.[account.id], today);
    // First backfill: bound by the configured data cutoff, else full history.
    const from = lastDate
      ? minusDays(lastDate, INCREMENTAL_OVERLAP_DAYS)
      : this.dataCutoff?.slice(0, 10);

    let transactions;
    try {
      transactions = await this.client.getTransactions(account.id, {
        from,
        includePending: false,
      });
    } catch (err) {
      // The watermark stays where it was, so the next sync asks for the same
      // window again.
      const issue = accountFailureIssue(account, "transactions", err);
      const count = skipped.count + 1;
      const failure = skipped.failure ?? (isAccountUnread(err) ? undefined : err);
      // With no account read at all, a failed request is a failed sync, which
      // the collector retries and reports as one. Accounts are skipped within
      // one page, so the cursor still stands at the first of them.
      if (count === accounts.length && failure) throw failure;
      log.warn(
        `Lunch Flow account ${account.id}: transactions unavailable (${(err as Error).message}) — skipping`,
      );
      const next: LunchflowCursor = { ...cursor, accountIndex: accountIndex + 1 };
      const page =
        accountIndex + 1 < accounts.length
          ? await this.transactionsPage(next, { count, failure })
          : { cursor: next, hasMore: true };
      return { ...page, issues: [...(issue ? [issue] : []), ...(page.issues ?? [])] };
    }

    const hashCounts: Record<string, number> = {};
    const processed = processTransactionsPage(transactions, {
      sourceAccountId: this.accountId,
      account,
      providerId: this.providerId,
      sourceId: this.sourceId,
      dataCutoff: this.dataCutoff,
      hashCounts,
    });
    for (const reason of processed.skipped) {
      log.error(`Skipping malformed Lunch Flow transaction for account ${account.id}: ${reason}`);
    }
    if (processed.pending > 0) {
      log.debug(
        `Skipped ${processed.pending}/${processed.total} pending transactions for account ${account.id}`,
      );
    }

    const lastDates = promoteWatermark(cursor.lastDates, account.id, processed.maxDate, today);
    // The account's currency is the currency of its money. /accounts can omit
    // it, so learn it here for the next accounts page to stamp.
    const currencies = rememberCurrency(
      cursor.currencies,
      account.id,
      transactions.find((t) => t.currency)?.currency,
    );
    return {
      analytics: { tableName: lunchflowTransactionsSchema.tableName, records: processed.records },
      documents: processed.documents,
      cursor: {
        phase: "transactions",
        accounts,
        accountIndex: accountIndex + 1,
        lastDates,
        lastBalancesDate: cursor.lastBalancesDate,
        currencies,
      },
      hasMore: true,
    };
  }

  // ── Phase: balances (once per UTC day, ends the tick) ─────────────

  private async balancesPage(cursor: LunchflowCursor): Promise<Result> {
    const accounts = cursor.accounts ?? [];
    const accountIndex = cursor.accountIndex ?? 0;
    const snapshotDate = utcDateOf(this.now());

    if (accountIndex >= accounts.length) {
      // End the tick. The day counts as done only when every balance arrived;
      // otherwise the next sync asks again.
      return {
        cursor: {
          phase: "accounts",
          lastDates: cursor.lastDates ?? {},
          lastBalancesDate: cursor.balancesMissed ? cursor.lastBalancesDate : snapshotDate,
          currencies: cursor.currencies ?? {},
        },
        hasMore: false,
      };
    }

    const account = accounts[accountIndex];
    let records: Record<string, unknown>[] = [];
    let balanceCurrency: string | null | undefined;
    let issue: SyncIssue | null = null;
    let missed = false;
    try {
      const balance = await this.client.getBalance(account.id);
      balanceCurrency = balance.currency;
      const { record, skipped } = balanceToRecord(balance, {
        sourceAccountId: this.accountId,
        accountId: account.id,
        snapshotDate,
      });
      if (skipped) {
        log.error(`Skipping Lunch Flow balance for account ${account.id}: ${skipped}`);
      }
      if (record) records = [record];
    } catch (err) {
      issue = accountFailureIssue(account, "balance", err);
      missed = !isAccountUnread(err);
      log.warn(
        `Lunch Flow account ${account.id}: balance unavailable (${(err as Error).message}) — skipping`,
      );
    }

    return {
      analytics: { tableName: lunchflowBalancesSchema.tableName, records },
      ...(issue ? { issues: [issue] } : {}),
      cursor: {
        phase: "balances",
        accounts,
        accountIndex: accountIndex + 1,
        lastDates: cursor.lastDates ?? {},
        lastBalancesDate: cursor.lastBalancesDate,
        balancesMissed: cursor.balancesMissed || missed || undefined,
        // The balance is the authoritative currency source — refine the map.
        currencies: rememberCurrency(cursor.currencies, account.id, balanceCurrency),
      },
      hasMore: true,
    };
  }
}

/** Record an account's currency in the carried map, skipping absent values. */
function rememberCurrency(
  currencies: Record<string, string> | undefined,
  accountId: string,
  currency: string | null | undefined,
): Record<string, string> {
  if (!currency) return currencies ?? {};
  return { ...(currencies ?? {}), [accountId]: currency };
}

function promoteWatermark(
  lastDates: Record<string, string> | undefined,
  accountId: string,
  windowMax: string | undefined,
  today: string,
): Record<string, string> {
  const next = { ...(lastDates ?? {}) };
  // Never past today: a transaction can be dated ahead, and a window starting
  // from a future date would skip everything before it.
  const promoted = maxDate(earlierDate(next[accountId], today), earlierDate(windowMax, today));
  if (promoted) next[accountId] = promoted;
  return next;
}

/** The earlier of a date that may be absent and a limit. */
function earlierDate(date: string | undefined, limit: string): string | undefined {
  return date !== undefined && date > limit ? limit : date;
}

function maxDate(a: string | undefined, b: string | undefined): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}
