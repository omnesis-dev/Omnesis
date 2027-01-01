// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Stand-ins for the three bank bridges, served over HTTP on loopback and
 * written from each bridge's published API contract. Requests the contract
 * would refuse are refused here, so a client that drifts from it fails.
 *
 * The providers under test are the real ones and name the real hosts;
 * {@link BankBridges.start} sends those three hosts here and refuses any other
 * host that is not this machine.
 */

import { createPublicKey, createVerify, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { KeyObject } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { AddressInfo } from "node:net";

const HOSTS: Record<string, BridgeName> = {
  "api.enablebanking.com": "enableBanking",
  "www.lunchflow.app": "lunchFlow",
  "sandbox.plaid.com": "plaid",
};

type BridgeName = "enableBanking" | "lunchFlow" | "plaid";
type Json = Record<string, unknown>;

export interface BridgeRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Json;
  headers: IncomingMessage["headers"];
}

export interface Reply {
  status: number;
  body: Json;
}

export const ok = (body: Json): Reply => ({ status: 200, body });

interface Bridge {
  handle(request: BridgeRequest): Reply;
}

/** One transaction as Enable Banking serves it, plus the account it is on. */
export type EbRow = Json & { booking_date: string | null; value_date: string };

/** https://enablebanking.com/docs/api/reference/ */
export class FakeEnableBanking implements Bridge {
  readonly applicationId = randomUUID();
  publicKey?: KeyObject;
  accounts: Json[] = [];
  transactions = new Map<string, EbRow[]>();
  balances = new Map<string, Json[]>();
  /** An account (by uid) whose requests the bank fails. */
  failures = new Map<string, Reply>();
  readonly requests: BridgeRequest[] = [];
  private readonly pageSize = 2;
  private readonly continuations = new Map<string, { scope: string; offset: number }>();

  handle(request: BridgeRequest): Reply {
    this.requests.push(request);
    if (!this.authorized(request.headers.authorization)) return ebError(401, "UNAUTHORIZED");
    if (request.path === "/aspsps") {
      return ok({ aspsps: [{ name: "Northstar Bank", country: "DE", psu_types: ["personal"] }] });
    }
    if (request.path === "/auth") return ok({ url: "https://bank.example.com/approve" });
    if (request.path === "/sessions") {
      if (request.body.code !== "approved") return ebError(400, "WRONG_AUTHORIZATION_CODE");
      return ok({
        session_id: randomUUID(),
        accounts: this.accounts,
        aspsp: { name: "Northstar Bank", country: "DE" },
        psu_type: "personal",
        access: { valid_until: new Date(Date.now() + 180 * 86_400_000).toISOString() },
      });
    }
    const [, uid, what] = /^\/accounts\/([^/]+)\/(balances|transactions)$/.exec(request.path) ?? [];
    if (!uid) return ebError(404, "NOT_FOUND");
    const failure = this.failures.get(uid);
    if (failure) return failure;
    return what === "balances"
      ? ok({ balances: this.balances.get(uid) ?? [] })
      : this.transactionsPage(uid, request.query);
  }

  /** The application's own RS256 token, with the claims the API checks. */
  private authorized(header: string | undefined): boolean {
    const [head, payload, signature] = header?.replace("Bearer ", "").split(".") ?? [];
    if (!head || !payload || !signature || !this.publicKey) return false;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as Json;
    const { kid } = JSON.parse(Buffer.from(head, "base64url").toString()) as Json;
    return (
      kid === this.applicationId &&
      claims.aud === "api.enablebanking.com" &&
      createVerify("RSA-SHA256")
        .update(`${head}.${payload}`)
        .verify(this.publicKey, signature, "base64url")
    );
  }

  private transactionsPage(uid: string, query: URLSearchParams): Reply {
    // A continuation key only answers the query it was issued for.
    const key = query.get("continuation_key");
    const scope = JSON.stringify([uid, query.get("date_from"), query.get("strategy")]);
    const resumed = key ? this.continuations.get(key) : { scope, offset: 0 };
    if (!resumed || resumed.scope !== scope) return ebError(400, "WRONG_CONTINUATION_KEY");
    const from = query.get("date_from") ?? "";
    const rows = (this.transactions.get(uid) ?? []).filter(
      (row) => (row.booking_date ?? row.value_date) >= from,
    );
    const end = resumed.offset + this.pageSize;
    const next = end < rows.length ? randomUUID() : null;
    if (next) this.continuations.set(next, { scope, offset: end });
    return ok({ transactions: rows.slice(resumed.offset, end), continuation_key: next });
  }
}

export function ebError(status: number, error: string): Reply {
  return { status, body: { code: status, message: error, error } };
}

/** https://docs.lunchflow.app */
export class FakeLunchFlow implements Bridge {
  readonly apiKey = `lf-${randomUUID()}`;
  accounts: Json[] = [];
  transactions = new Map<string, Json[]>();
  balances = new Map<string, Json>();
  /** Replies that stand in for `<account id>/<transactions|balance>`. */
  failures = new Map<string, Reply>();

  handle(request: BridgeRequest): Reply {
    if (request.headers["x-api-key"] !== this.apiKey) return lfError(401, "unauthorized");
    if (request.path === "/api/v1/accounts") {
      return ok({ accounts: this.accounts, total: this.accounts.length });
    }
    const [, id, what] =
      /^\/api\/v1\/accounts\/([^/]+)\/(balance|transactions)$/.exec(request.path) ?? [];
    if (!id || !this.accounts.some((a) => String(a.id) === id)) return lfError(404, "not_found");
    const failure = this.failures.get(`${id}/${what}`);
    if (failure) return failure;
    if (what === "balance") return ok({ balance: this.balances.get(id) ?? null });
    const from = request.query.get("from") ?? "";
    const rows = (this.transactions.get(id) ?? []).filter((t) => String(t.date) >= from);
    return ok({ transactions: rows, total: rows.length });
  }
}

export function lfError(status: number, code: string): Reply {
  return { status, body: { error: true, code, message: `Request failed: ${code}` } };
}

type PlaidChange = { kind: "added" | "modified"; row: Json } | { kind: "removed"; id: string };

/**
 * https://plaid.com/docs/api/products/transactions/#transactionssync
 *
 * Updates are a log and a cursor is a position in it. Like the real API, a page
 * reports the net difference from the cursor: a transaction both added and
 * removed since then is in neither list.
 */
export class FakePlaid implements Bridge {
  readonly clientId = randomUUID();
  readonly secret = randomUUID();
  readonly accessToken = `access-sandbox-${randomUUID()}`;
  readonly itemId = `item-${randomUUID()}`;
  accounts: Json[] = [];
  /** A reply that stands in for a path. */
  failures = new Map<string, Reply>();
  /** Runs before a `/transactions/sync` page that continues an earlier one. */
  onContinuation?: () => void;
  readonly syncCursors: (string | undefined)[] = [];
  private readonly log: PlaidChange[] = [];
  /** Cursors handed out with `has_more`, with the log length they were cut at. */
  private readonly runs = new Map<string, { from: number; logLength: number; offset: number }>();
  private readonly pageSize = 2;

  add(row: Json): void {
    this.log.push({ kind: "added", row });
  }
  remove(id: string): void {
    this.log.push({ kind: "removed", id });
  }

  handle(request: BridgeRequest): Reply {
    const { client_id, secret, access_token } = request.body;
    if (client_id !== this.clientId || secret !== this.secret) {
      return plaidError("INVALID_INPUT", "INVALID_API_KEYS");
    }
    if (access_token !== this.accessToken) {
      return plaidError("INVALID_INPUT", "INVALID_ACCESS_TOKEN");
    }
    const failure = this.failures.get(request.path);
    if (failure) return failure;
    switch (request.path) {
      case "/transactions/sync":
        return this.sync(request.body.cursor as string | undefined);
      case "/accounts/get":
        return ok({ accounts: this.accounts, item: { item_id: this.itemId }, request_id: "r" });
      case "/item/get":
        return ok({ item: { item_id: this.itemId, consent_expiration_time: null } });
      case "/investments/holdings/get":
        return plaidError("ITEM_ERROR", "NO_INVESTMENT_ACCOUNTS");
      default:
        return plaidError("INVALID_REQUEST", "NOT_FOUND");
    }
  }

  private sync(cursor: string | undefined): Reply {
    this.syncCursors.push(cursor);
    if (cursor === "") return plaidError("INVALID_REQUEST", "INVALID_FIELD");
    const run = cursor ? this.runs.get(cursor) : undefined;
    if (run) {
      this.onContinuation?.();
      if (this.log.length !== run.logLength) {
        return plaidError("TRANSACTIONS_ERROR", "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION");
      }
    }
    const from = run?.from ?? (cursor ? Number(cursor.slice("at-".length)) : 0);
    const offset = run?.offset ?? 0;
    const changes = this.netChanges(from);
    const end = offset + this.pageSize;
    const has_more = end < changes.length;
    const next_cursor = has_more ? `run-${randomUUID()}` : `at-${this.log.length}`;
    if (has_more) this.runs.set(next_cursor, { from, logLength: this.log.length, offset: end });
    const page = changes.slice(offset, end);
    const rows = (kind: "added" | "modified") =>
      page.flatMap((change) => (change.kind === kind ? [change.row] : []));
    return ok({
      added: rows("added"),
      modified: rows("modified"),
      removed: page.flatMap((c) => (c.kind === "removed" ? [{ transaction_id: c.id }] : [])),
      next_cursor,
      has_more,
      transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
      request_id: "r",
    });
  }

  private netChanges(from: number): PlaidChange[] {
    const net = new Map<string, PlaidChange>();
    for (const change of this.log.slice(from)) {
      const id = change.kind === "removed" ? change.id : String(change.row.transaction_id);
      if (change.kind === "removed" && net.get(id)?.kind === "added") net.delete(id);
      else net.set(id, change);
    }
    return [...net.values()];
  }
}

export function plaidError(error_type: string, error_code: string): Reply {
  return {
    status: 400,
    body: {
      error_type,
      error_code,
      error_message: "invented detail",
      display_message: null,
      request_id: "r",
    },
  };
}

export class BankBridges {
  readonly enableBanking = new FakeEnableBanking();
  readonly lunchFlow = new FakeLunchFlow();
  readonly plaid = new FakePlaid();
  private server?: Server;
  private readonly realFetch = globalThis.fetch;

  async start(publicKeyPem: string): Promise<void> {
    this.enableBanking.publicKey = createPublicKey(publicKeyPem);
    this.server = createServer((req, res) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const [, name, rest] = /^\/(\w+)(\/.*)$/.exec(req.url ?? "") ?? [];
        const url = new URL(rest ?? "/", "http://bridge");
        const text = Buffer.concat(chunks).toString();
        const reply = this[name as BridgeName].handle({
          method: req.method ?? "GET",
          path: url.pathname,
          query: url.searchParams,
          body: text ? (JSON.parse(text) as Json) : {},
          headers: req.headers,
        });
        res.writeHead(reply.status, { "content-type": "application/json" });
        res.end(JSON.stringify(reply.body));
      })().catch((err: unknown) => res.writeHead(599).end(String(err)));
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    const { port } = this.server.address() as AddressInfo;
    globalThis.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const bridge = HOSTS[url.host];
      if (bridge) {
        return this.realFetch(
          `http://127.0.0.1:${port}/${bridge}${url.pathname}${url.search}`,
          init,
        );
      }
      if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
        return Promise.reject(new Error(`a test asked for ${url.host}`));
      }
      return this.realFetch(input, init);
    };
  }

  async stop(): Promise<void> {
    globalThis.fetch = this.realFetch;
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve(),
    );
  }
}
