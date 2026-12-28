// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  gatewayAddressesOf,
  type WebCaptureGatewayAddress,
  type WebCapturePolicy,
} from "@omnesis/provider-web/capture-policy";
import type { BrowserPairing } from "./pairing-record.js";

/**
 * Which of the paired gateway's addresses requests go to.
 *
 * The pairing keeps the address the browser paired with for as long as it
 * lasts: that address names the pairing wherever data is keyed by it. Every
 * service builds its requests on it, and {@link GatewayRoute.fetch} is the one
 * place that sends them to the address in use instead.
 *
 * The other addresses come only from the capture policy, which the gateway
 * gives this browser over an authenticated connection Chrome checked the
 * certificate of. Before a credential goes to one, and again every few minutes
 * while it is used, it must prove that it is the paired gateway (see
 * `gateway-proof.ts`), so a name now given to another server gets nothing. An
 * address that proves nothing is not used, which leaves the paired one, trusted
 * by its name and certificate as it was at pairing. What remains: a server with
 * a trusted certificate for a listed name that passes the question on to the
 * real gateway, or that is given the name between two proofs, gets the token.
 *
 * Chrome stops the worker at any time, so the address in use and when to try a
 * better one again are kept in storage. The worker is the only writer.
 */

export const GATEWAY_ROUTE_KEY = "omnesis.gateway.route.v1";

/** A request with no answer after this long is worth checking on. */
const SLOW_MS = 1_000;
/** An address that has not answered its check by then counts as unreachable. */
const CHECK_MS = 2_500;
/** How long an address other than the paired one is used on one proof. */
const PROOF_MS = 10 * 60_000;
/** Once one address has answered, how much longer a better one is waited for. */
const GRACE_MS = 500;
/** Between attempts to go back to a better address: doubles up to the maximum. */
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;
/**
 * How long an address the gateway stopped listing is still a fallback. A gateway
 * lists only the ways it sees working, so one read while Tailscale is starting
 * or slow to answer must not cost the browser its only other way.
 */
const UNLISTED_MS = 24 * 60 * 60_000;
/** Hosts remembered for one pairing, the most recent first. */
const MAX_HOSTS = 50;

/** What is stored for one pairing. */
interface RouteRecord {
  /** The pairing the record belongs to; another pairing starts without one. */
  pairing: string;
  /** What the gateway listed last. */
  addresses: WebCaptureGatewayAddress[];
  /** What it listed before that, each until it is no longer used. */
  unlisted: Array<WebCaptureGatewayAddress & { until: number }>;
  /** Every host it ever listed; a portal kept open on one is still never captured. */
  hosts: string[];
  /** The origin in use. */
  active: string;
  /** When the origin in use last proved to be the gateway; the paired one needs none. */
  provenAt: number;
  /** Failed attempts in a row to go back to a better address, and when to try next. */
  misses: number;
  retryAt: number;
}

export interface GatewayRouteDeps {
  pairing(): Promise<Pick<BrowserPairing, "gatewayUrl" | "deviceId"> | null>;
  read(): Promise<unknown>;
  write(record: string | null): Promise<void>;
  fetch: typeof fetch;
  /** Whether the server at `origin` proves to be the paired gateway, asked without a credential. */
  proves(origin: string, pairing: Pairing, signal: AbortSignal): Promise<boolean>;
  /** Whether Chrome lets the extension reach this origin; asked, never requested. */
  permitted(origin: string): Promise<boolean>;
  now?: () => number;
}

type Pairing = Pick<BrowserPairing, "gatewayUrl" | "deviceId">;

const identityOf = (pairing: Pairing): string => `${pairing.gatewayUrl}\0${pairing.deviceId}`;

/** Every address requests may go to besides the paired one. */
const usable = (
  record: Pick<RouteRecord, "addresses" | "unlisted">,
): WebCaptureGatewayAddress[] => [...record.addresses, ...record.unlisted];

/** The stored record when it is this pairing's; a fresh one otherwise. */
function recordFor(pairing: Pairing, stored: unknown, now: number): RouteRecord {
  const fresh: RouteRecord = {
    pairing: identityOf(pairing),
    addresses: [],
    unlisted: [],
    hosts: [],
    active: pairing.gatewayUrl,
    provenAt: 0,
    misses: 0,
    retryAt: 0,
  };
  if (typeof stored !== "string") return fresh;
  let record: Partial<RouteRecord> | null;
  try {
    record = JSON.parse(stored) as Partial<RouteRecord> | null;
  } catch {
    return fresh;
  }
  if (!record || record.pairing !== fresh.pairing) return fresh;
  const addresses = gatewayAddressesOf({ gatewayAddresses: record.addresses ?? [] });
  const hosts = Array.isArray(record.hosts)
    ? record.hosts.filter((host) => typeof host === "string")
    : [];
  const until = new Map(
    (Array.isArray(record.unlisted) ? record.unlisted : []).map((entry) => [
      entry?.origin,
      entry?.until,
    ]),
  );
  const unlisted = gatewayAddressesOf({ gatewayAddresses: record.unlisted ?? [] }).flatMap(
    (address) => {
      const end = until.get(address.origin);
      return typeof end === "number" && end > now ? [{ ...address, until: end }] : [];
    },
  );
  const known = usable({ addresses, unlisted }).some(({ origin }) => origin === record.active);
  return {
    ...fresh,
    addresses,
    unlisted,
    hosts,
    active: known ? record.active! : pairing.gatewayUrl,
    provenAt: typeof record.provenAt === "number" ? record.provenAt : 0,
    misses: typeof record.misses === "number" ? record.misses : 0,
    retryAt: typeof record.retryAt === "number" ? record.retryAt : 0,
  };
}

/** Every origin of the gateway, the preferred first: direct before the relay, the paired one first of its kind. */
function originsOf(pairing: Pairing, record: RouteRecord): string[] {
  const paired = pairing.gatewayUrl;
  const via = (origin: string) =>
    usable(record).find((address) => address.origin === origin)?.via ?? "direct";
  const all = [paired, ...usable(record).map(({ origin }) => origin)];
  return [
    ...new Set([
      ...all.filter((origin) => via(origin) === "direct"),
      ...all.filter((origin) => via(origin) === "relay"),
    ]),
  ];
}

/** Whether requests currently go through the Omnesis relay although the browser paired elsewhere. */
export function usesRelay(
  pairing: Pairing | null,
  stored: unknown,
  now: number = Date.now(),
): boolean {
  if (!pairing) return false;
  const record = recordFor(pairing, stored, now);
  const { active } = record;
  return (
    active !== pairing.gatewayUrl &&
    usable(record).some(({ origin, via }) => origin === active && via === "relay")
  );
}

type Outcome = { response: Response } | { error: unknown };

export class GatewayRoute {
  private writes: Promise<unknown> = Promise.resolve();
  private finding: { from: string; found: Promise<string | null> } | null = null;
  private returning: Promise<void> | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: GatewayRouteDeps) {
    this.now = deps.now ?? Date.now;
  }

  /**
   * `fetch` for the paired gateway. A request that gets no connection moves to
   * an address that answers and is sent there once more, unless it is a PATCH: an
   * edit the first address may already have applied is left to the caller. An
   * HTTP answer is the gateway's and stands, except a 404 from an address that
   * no longer serves the gateway at all, as a public Tailscale name open to
   * agents only answers outside the owner's network.
   */
  readonly fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const pairing = await this.deps.pairing();
    const url = new URL(input);
    if (!pairing || url.origin !== pairing.gatewayUrl) return this.deps.fetch(input, init);
    const current = await this.route(pairing);
    if (current.origins.length < 2) return this.deps.fetch(input, init);
    if (current.active !== current.origins[0]) void this.goBack();
    const active = current.proven ? current.active : await this.prove(pairing, current.active);

    const path = `${url.pathname}${url.search}`;
    const caller = init.signal ?? undefined;
    caller?.throwIfAborted();
    const attempt = new AbortController();
    const abort = () => attempt.abort(caller?.reason);
    caller?.addEventListener("abort", abort, { once: true });
    const sent: Promise<Outcome> = this.deps
      .fetch(`${active}${path}`, { ...init, redirect: "error", signal: attempt.signal })
      .then(
        (response) => ({ response }),
        (error: unknown) => ({ error }),
      );

    const first = await Promise.race([sent, wait(SLOW_MS)]);
    let next: string | null;
    // Set once the answer is a 404 from somewhere that is not the gateway, which applied nothing.
    let refused = false;
    if (first && "response" in first) {
      if (first.response.status !== 404 || (await this.answers(pairing, active)))
        return first.response;
      refused = true;
      next = await this.findOther(pairing, active);
    } else if (first) {
      next = caller?.aborted ? null : await this.findOther(pairing, active);
    } else {
      // Still no answer. It may only be slow: the address in use keeps the request if it answers its check.
      const checked = this.findOther(pairing, active);
      const answered = sent.then((outcome) => {
        if ("response" in outcome) return outcome.response;
        if (caller?.aborted) throw outcome.error;
        return checked.then(() => null);
      });
      const early = await Promise.race([answered, checked.then(() => null)]);
      if (early && early.status !== 404) return early;
      next = await checked;
      if (early && next === null) return early;
      refused = early !== null;
    }

    if (next === null || caller?.aborted || (init.method === "PATCH" && !refused)) {
      if (next !== null) attempt.abort();
      const outcome = await sent;
      if ("response" in outcome) return outcome.response;
      throw outcome.error;
    }
    attempt.abort();
    caller?.removeEventListener("abort", abort);
    return this.deps.fetch(`${next}${path}`, { ...init, redirect: "error" });
  };

  /**
   * Take the addresses of a policy the paired gateway just returned; one it no
   * longer lists is a fallback for a while yet, then dropped. A policy that says nothing of addresses — the
   * gateway has not looked yet, or predates them — changes nothing.
   */
  async learn(pairing: Pairing, policy: WebCapturePolicy): Promise<void> {
    if (policy.gatewayAddresses === undefined) return;
    const addresses = gatewayAddressesOf(policy);
    await this.update(pairing, (record) => {
      const hosts = addresses.map(({ origin }) => new URL(origin).hostname);
      const listed = (origin: string) => addresses.some((address) => address.origin === origin);
      const until = this.now() + UNLISTED_MS;
      const unlisted = [
        ...record.addresses.map((address) => ({ ...address, until })),
        ...record.unlisted,
      ].filter(({ origin }) => !listed(origin));
      const added = addresses.some(
        ({ origin }) => !usable(record).some((known) => known.origin === origin),
      );
      return {
        ...record,
        addresses,
        unlisted,
        hosts: [...new Set([...hosts, ...record.hosts])].slice(0, MAX_HOSTS),
        ...(added ? { misses: 0, retryAt: 0 } : {}),
      };
    });
  }

  /** The paired gateway's origins as it lists them now, each one Chrome lets the extension reach. */
  async origins(): Promise<string[]> {
    const pairing = await this.deps.pairing();
    if (!pairing) return [];
    const { addresses } = recordFor(pairing, await this.deps.read(), this.now());
    const listed = new Set([pairing.gatewayUrl, ...addresses.map(({ origin }) => origin)]);
    return (await this.route(pairing)).origins.filter((origin) => listed.has(origin));
  }

  /** Every host the gateway has listed for this pairing, none of whose pages may be captured. */
  async hosts(): Promise<string[]> {
    const pairing = await this.deps.pairing();
    if (!pairing) return [];
    return recordFor(pairing, await this.deps.read(), this.now()).hosts;
  }

  /**
   * Go back to a better address when one answers again. Unless `now`, only once
   * the wait since the last failed attempt is over.
   */
  goBack(options: { now?: boolean } = {}): Promise<void> {
    this.returning ??= (async () => {
      const pairing = await this.deps.pairing();
      if (!pairing) return;
      const { active, origins, retryAt } = await this.route(pairing);
      const better = origins.slice(0, origins.indexOf(active));
      if (better.length === 0 || (!options.now && this.now() < retryAt)) return;
      const found = await this.firstAnswering(pairing, better);
      await this.update(pairing, (record) => {
        if (record.active !== active) return record;
        if (found) {
          return { ...record, active: found, provenAt: this.now(), misses: 0, retryAt: 0 };
        }
        const misses = record.misses + 1;
        const pause = Math.min(RETRY_BASE_MS * 2 ** (misses - 1), RETRY_MAX_MS);
        return { ...record, misses, retryAt: this.now() + pause };
      });
    })()
      .catch(() => undefined)
      .finally(() => {
        this.returning = null;
      });
    return this.returning;
  }

  /** Forget every address; the pairing they belonged to is gone. */
  clear(): Promise<void> {
    return this.serialize(() => this.deps.write(null));
  }

  private async route(
    pairing: Pairing,
  ): Promise<{ active: string; proven: boolean; origins: string[]; retryAt: number }> {
    const now = this.now();
    const record = recordFor(pairing, await this.deps.read(), now);
    const allowed = await Promise.all(
      originsOf(pairing, record).map(async (origin) =>
        origin === pairing.gatewayUrl || (await this.deps.permitted(origin)) ? [origin] : [],
      ),
    );
    const origins = allowed.flat();
    const active = origins.includes(record.active) ? record.active : pairing.gatewayUrl;
    const age = now - record.provenAt;
    const proven = active === pairing.gatewayUrl || (age >= 0 && age < PROOF_MS);
    return { active, proven, origins, retryAt: record.retryAt };
  }

  /** `active` if it proves again to be the gateway, else another address that does, else the paired one. */
  private async prove(pairing: Pairing, active: string): Promise<string> {
    const other = await this.findOther(pairing, active);
    if (other !== null) return other;
    const now = await this.route(pairing);
    return now.proven ? now.active : pairing.gatewayUrl;
  }

  /**
   * The address to use instead of `from`, already recorded as the one in use, or
   * null while `from` answers or nothing else does. Requests failing together
   * share one look, and its result holds even when they give up waiting.
   */
  private findOther(pairing: Pairing, from: string): Promise<string | null> {
    if (this.finding?.from === from) return this.finding.found;
    const found = (async () => {
      const { active, proven, origins } = await this.route(pairing);
      // Another request has moved on already.
      if (active !== from && proven) return active;
      const answering = await this.firstAnswering(pairing, [
        from,
        ...origins.filter((origin) => origin !== from),
      ]);
      if (answering === null) return null;
      await this.update(pairing, (record) => ({
        ...record,
        provenAt: this.now(),
        ...(record.active === answering
          ? {}
          : { active: answering, misses: 0, retryAt: this.now() + RETRY_BASE_MS }),
      }));
      return answering === from ? null : answering;
    })()
      .catch(() => null)
      .finally(() => {
        this.finding = null;
      });
    this.finding = { from, found };
    return found;
  }

  /** The first of `origins` in order that answers; one that answers late gives way to a later one after a short wait. */
  private async firstAnswering(pairing: Pairing, origins: string[]): Promise<string | null> {
    const answered = new Set<string>();
    const checks = origins.map(async (origin) => {
      const answers = await this.answers(pairing, origin);
      if (answers) answered.add(origin);
      return answers;
    });
    const any = Promise.any(
      checks.map(async (check) => {
        if (!(await check)) throw new Error("no answer");
      }),
    ).then(
      () => wait(GRACE_MS),
      () => undefined,
    );
    for (const [index, origin] of origins.entries()) {
      if (await Promise.race([checks[index]!, any.then(() => answered.has(origin))])) return origin;
    }
    return null;
  }

  /**
   * Whether the gateway answers at `origin`: the paired address by its health
   * check, any other by its proof. Sends no credential.
   */
  private answers(pairing: Pairing, origin: string): Promise<boolean> {
    const signal = AbortSignal.timeout(CHECK_MS);
    if (origin !== pairing.gatewayUrl) return this.deps.proves(origin, pairing, signal);
    return this.deps
      .fetch(`${origin}/health`, {
        method: "GET",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        headers: { accept: "application/json" },
        signal,
      })
      .then(async (response) => {
        const body = (await response.json()) as { status?: unknown; version?: unknown } | null;
        return response.status === 200 && body?.status === "ok" && typeof body.version === "string";
      })
      .catch(() => false);
  }

  /** Change the record on one lane, and only while the pairing it is about is in force. */
  private update(pairing: Pairing, change: (record: RouteRecord) => RouteRecord): Promise<void> {
    return this.serialize(async () => {
      const current = await this.deps.pairing();
      if (!current || identityOf(current) !== identityOf(pairing)) return;
      const stored = await this.deps.read();
      const next = JSON.stringify(change(recordFor(pairing, stored, this.now())));
      if (next !== stored) await this.deps.write(next);
    });
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const result = this.writes.then(task, task);
    this.writes = result.catch(() => undefined);
    return result;
  }
}

function wait(ms: number): Promise<undefined> {
  return new Promise((resolve) => setTimeout(resolve, ms, undefined));
}
