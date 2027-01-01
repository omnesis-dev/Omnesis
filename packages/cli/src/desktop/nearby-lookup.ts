// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  createLogger,
  findNearbyServices,
  ManagedDesktopNearbyCleanupError,
  type ManagedDesktopNearbySnapshot,
  type NearbyService,
} from "@omnesis/core";
import { directCandidateSchema, type DirectCandidate } from "@omnesis/cloud-relay";
import { DesktopNearbyHints } from "./nearby-hints.js";
import { desktopPlatform } from "./platform/index.js";
import type { DesktopProfile } from "./environment.js";

const log = createLogger("cli:desktop:nearby");

/** Where a joined computer gets addresses to try. None of them says who answers there. */
export type DesktopNearbyProvider = Pick<
  DesktopNearbyHints,
  "state" | "snapshot" | "remaining" | "close" | "joinRetained"
>;

const SERVICE = "_omnesis._tcp.local";
const SEARCH_MS = 2000;
/** From the start of one search to the next, and how long what one found is offered. */
const SEARCH_EVERY_MS = 30_000;
/** A caller waits this long at most; a slower search serves the next one. */
const ANSWER_MS = 600;
const MAX_CANDIDATES = 8;

const localHost = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+local\.?$/iu;

/**
 * The addresses worth trying in what the network announced: a private address and a port of an
 * Omnesis library that speaks HTTPS. One announcement cannot push the others out, because every
 * service gives its first address before any gives a second.
 */
export function nearbyLibraryAddresses(services: readonly NearbyService[]): DirectCandidate[] {
  const libraries = services
    .filter(({ host, text }) => localHost.test(host) && text.v === "1" && text.scheme === "https")
    .map(({ addresses, port }) =>
      addresses.flatMap((address) => {
        const candidate = directCandidateSchema.safeParse({ address, port });
        return candidate.success ? [candidate.data] : [];
      }),
    );
  const found = new Map<string, DirectCandidate>();
  const longest = Math.max(0, ...libraries.map((addresses) => addresses.length));
  for (let turn = 0; turn < longest; turn++) {
    for (const candidate of libraries.map((addresses) => addresses[turn])) {
      if (candidate) found.set(`${candidate.address}:${candidate.port}`, candidate);
    }
  }
  return [...found.values()];
}

/**
 * Looks for the library where no helper keeps a browser open: short searches, started only when a
 * connection asks for addresses. One that cannot run means "not available" and nothing else, since
 * every other route to the library works without it.
 */
export class DesktopNearbyLookup implements DesktopNearbyProvider {
  private readonly closed = new AbortController();
  private readonly generation = randomUUID();
  private sequence = 0;
  private offset = 0;
  private found: { candidates: DirectCandidate[]; until: number } = { candidates: [], until: 0 };
  private available = true;
  private nextSearch = -Infinity;
  private searching?: Promise<void>;

  constructor(
    private readonly find: typeof findNearbyServices = findNearbyServices,
    private readonly now: () => number = performance.now.bind(performance),
  ) {}

  get state(): ManagedDesktopNearbySnapshot["state"] {
    if (!this.available) return "unavailable";
    return this.current().length > 0 ? "ready" : "finding";
  }

  private current(): DirectCandidate[] {
    return this.now() < this.found.until ? this.found.candidates : [];
  }

  remaining(): ManagedDesktopNearbySnapshot | undefined {
    if (this.closed.signal.aborted) return undefined;
    const { state } = this;
    const remainingMs = Math.floor(this.found.until - this.now());
    const all = state === "ready" && remainingMs >= 1 ? this.current() : [];
    // With more than fit, each answer starts one further, so that every address gets its turn.
    const start = all.length > MAX_CANDIDATES ? this.offset % all.length : 0;
    return {
      format: 1,
      generation: this.generation,
      sequence: this.sequence,
      state,
      candidates: [...all.slice(start), ...all.slice(0, start)]
        .slice(0, MAX_CANDIDATES)
        .map((candidate) => ({ ...candidate, remainingMs })),
    };
  }

  async snapshot(signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted();
    this.closed.signal.throwIfAborted();
    if (!this.searching && this.now() >= this.nextSearch) {
      this.nextSearch = this.now() + SEARCH_EVERY_MS;
      this.searching = this.search().finally(() => {
        this.searching = undefined;
      });
    }
    if (this.searching && this.current().length === 0) {
      await within(this.searching, AbortSignal.any([signal, AbortSignal.timeout(ANSWER_MS)]));
      signal.throwIfAborted();
    }
    this.offset++;
    this.sequence++;
    return this.remaining()?.candidates.map(({ address, port }) => ({ address, port })) ?? [];
  }

  private async search(): Promise<void> {
    try {
      const candidates = nearbyLibraryAddresses(
        await this.find(SERVICE, SEARCH_MS, this.closed.signal),
      );
      this.found = { candidates, until: this.now() + SEARCH_EVERY_MS };
      this.available = true;
    } catch (error) {
      if (this.closed.signal.aborted) return;
      if (this.available) log.info(`Can't search this network for the library: ${String(error)}`);
      this.found = { candidates: [], until: 0 };
      this.available = false;
    }
  }

  async close(): Promise<void> {
    this.closed.abort();
    await this.searching;
  }

  /** A search ends by itself, so nothing of it is ever left to wait for. */
  async joinRetained(): Promise<void> {
    await this.searching;
  }
}

/** Settles with the work or with the signal, whichever comes first. The work goes on. */
function within(work: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      signal.removeEventListener("abort", done);
      resolve();
    };
    signal.addEventListener("abort", done, { once: true });
    void work.then(done);
    if (signal.aborted) done();
  });
}

export function desktopNearbyProvider(profile: DesktopProfile): DesktopNearbyProvider {
  return desktopPlatform.name === "macos"
    ? new DesktopNearbyHints(profile)
    : new DesktopNearbyLookup();
}

let retained: DesktopNearbyLookup | undefined;

/**
 * For a connection that is replaced at every check while the library is out of reach. What a
 * search found, and when the last one ran, outlives each of them.
 */
export function desktopTransportNearbyProvider(profile: DesktopProfile): DesktopNearbyProvider {
  if (desktopPlatform.name === "macos") return new DesktopNearbyHints(profile);
  const lookup = (retained ??= new DesktopNearbyLookup());
  return {
    get state() {
      return lookup.state;
    },
    snapshot: (signal) => lookup.snapshot(signal),
    remaining: () => lookup.remaining(),
    close: async () => {},
    joinRetained: async () => {},
  };
}

/**
 * Closes the provider, and returns only once no query of it can still be running: the background
 * process must neither end nor start a successor while one may be.
 */
export async function closeNearbyProvider(
  provider: Pick<DesktopNearbyProvider, "close" | "joinRetained">,
): Promise<void> {
  try {
    await provider.close();
  } catch (error) {
    if (!(error instanceof ManagedDesktopNearbyCleanupError)) throw error;
    await provider.joinRetained();
  }
}
