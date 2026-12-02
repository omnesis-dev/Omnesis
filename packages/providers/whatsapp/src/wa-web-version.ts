// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  DEFAULT_CONNECTION_CONFIG,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  type WAVersion,
} from "@whiskeysockets/baileys";

/**
 * The status WhatsApp closes a connection with when it refuses the WhatsApp
 * Web client version the socket advertised (`<failure reason="405">`,
 * "client too old"). Baileys surfaces it as a `Connection Failure` with this
 * status code; it is not one of Baileys' own `DisconnectReason` values.
 */
export const CLIENT_VERSION_REJECTED_STATUS = 405;

/** Where a resolved WhatsApp Web version came from. */
export type WaWebVersionSource = "whatsapp-web" | "baileys-published" | "bundled";

export interface ResolvedWaWebVersion {
  version: WAVersion;
  source: WaWebVersionSource;
}

/** The shape both Baileys version lookups resolve to. */
export interface WaVersionLookupResult {
  version: number[];
  isLatest: boolean;
  error?: unknown;
}

/**
 * The lookups the resolver consults, in order. Injected so tests run without
 * a network.
 */
export interface WaWebVersionLookups {
  /** The client revision web.whatsapp.com serves right now. */
  live(signal: AbortSignal): Promise<WaVersionLookupResult>;
  /** The version Baileys' maintainers last published on their default branch. */
  published(): Promise<WaVersionLookupResult>;
  /** The version compiled into the installed Baileys release. */
  bundled: WAVersion;
}

export const defaultWaWebVersionLookups: WaWebVersionLookups = {
  live: (signal) => fetchLatestWaWebVersion({ signal }),
  published: () => fetchLatestBaileysVersion(),
  bundled: DEFAULT_CONNECTION_CONFIG.version,
};

export interface WaWebVersionResolverOptions {
  lookups?: WaWebVersionLookups;
  /** How long a resolved version is reused before it is looked up again. */
  ttlMs?: number;
  /** The shortest gap between two lookups, even after a rejection. */
  minLookupIntervalMs?: number;
  /** Per-lookup time limit, so an unreachable host cannot stall a connect. */
  lookupTimeoutMs?: number;
  now?: () => number;
}

export function formatWaWebVersion(version: readonly number[]): string {
  return version.join(".");
}

function asWaVersion(version: readonly number[]): WAVersion | null {
  if (version.length !== 3) return null;
  if (!version.every((part) => Number.isSafeInteger(part) && part >= 0)) return null;
  return [version[0], version[1], version[2]];
}

async function withTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Decides which WhatsApp Web client version a new socket advertises.
 *
 * WhatsApp refuses connections from client versions it considers too old with
 * a 405, and the version Baileys publishes lags behind WhatsApp's own rollouts
 * by weeks. A long-lived connection survives that lag, so the refusal only
 * shows once the process restarts. The resolver therefore prefers the
 * revision web.whatsapp.com currently serves, falls back to Baileys' published
 * version and then to the one bundled with the installed release, caches the
 * answer, and looks again as soon as WhatsApp rejects the version it handed out.
 */
export class WaWebVersionResolver {
  private readonly lookups: WaWebVersionLookups;
  private readonly ttlMs: number;
  private readonly minLookupIntervalMs: number;
  private readonly lookupTimeoutMs: number;
  private readonly now: () => number;

  private cached: ResolvedWaWebVersion | null = null;
  private cachedAt = 0;
  private lastLookupAt: number | null = null;
  private stale = false;
  private inFlight: Promise<ResolvedWaWebVersion> | null = null;

  constructor(opts: WaWebVersionResolverOptions = {}) {
    this.lookups = opts.lookups ?? defaultWaWebVersionLookups;
    this.ttlMs = opts.ttlMs ?? 6 * 60 * 60_000;
    this.minLookupIntervalMs = opts.minLookupIntervalMs ?? 60_000;
    this.lookupTimeoutMs = opts.lookupTimeoutMs ?? 10_000;
    this.now = opts.now ?? Date.now;
  }

  /**
   * The version to advertise on the next connection. Errors from the lookups
   * never escape: the bundled version is the last resort.
   */
  async resolve(): Promise<ResolvedWaWebVersion> {
    if (this.cached && !this.needsLookup()) return this.cached;
    if (!this.inFlight) {
      this.inFlight = this.lookup().finally(() => {
        this.inFlight = null;
      });
    }
    return this.inFlight;
  }

  /**
   * WhatsApp refused `version` (as `formatWaWebVersion` writes it). The next `resolve()` looks the version up
   * again (subject to the minimum interval) instead of reusing it.
   */
  markRejected(version: string): void {
    if (this.cached && formatWaWebVersion(this.cached.version) === version) {
      this.stale = true;
    }
  }

  private needsLookup(): boolean {
    const now = this.now();
    if (this.lastLookupAt !== null && now - this.lastLookupAt < this.minLookupIntervalMs) {
      return false;
    }
    return this.stale || now - this.cachedAt >= this.ttlMs;
  }

  private async lookup(): Promise<ResolvedWaWebVersion> {
    this.lastLookupAt = this.now();
    const resolved = await this.lookupOnce();
    this.cached = resolved;
    this.cachedAt = this.now();
    this.stale = false;
    return resolved;
  }

  private async lookupOnce(): Promise<ResolvedWaWebVersion> {
    try {
      const live = await withTimeout((signal) => this.lookups.live(signal), this.lookupTimeoutMs);
      const version = live.isLatest ? asWaVersion(live.version) : null;
      if (version) return { version, source: "whatsapp-web" };
    } catch {
      // Fall through to the published version.
    }
    try {
      const published = await withTimeout(() => this.lookups.published(), this.lookupTimeoutMs);
      const version = published.isLatest ? asWaVersion(published.version) : null;
      if (version) return { version, source: "baileys-published" };
    } catch {
      // Fall through to the bundled version.
    }
    return { version: [...this.lookups.bundled], source: "bundled" };
  }
}

/**
 * The connection error shown once the reconnect burst has spent itself on
 * WhatsApp refusing the client version. It names the version and what the
 * operator can do, instead of the generic "Connection Failure".
 */
export function clientVersionRejectedMessage(
  attempts: number,
  version: string | undefined,
): string {
  const advertised = version ? ` WhatsApp Web ${version}` : "";
  return (
    `WhatsApp refused this client as outdated (statusCode=${CLIENT_VERSION_REJECTED_STATUS}) ` +
    `after ${attempts} attempts with${advertised || " its WhatsApp Web version"}. ` +
    "Omnesis looks up the current WhatsApp Web version before each retry; make sure this " +
    "machine can reach web.whatsapp.com, and update Omnesis if the error persists."
  );
}
