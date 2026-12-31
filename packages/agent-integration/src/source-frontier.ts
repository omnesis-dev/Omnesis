// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readGatewayCapabilities } from "./gateway-capabilities.js";
import { IntegrationHttpError, type PinnedGatewayHttpClient } from "./http.js";
import type { GatewayTrust } from "./trust.js";

/**
 * How often an integration with nothing new says so again, and how long a
 * gateway that does not take these reports is left alone before it is asked
 * again.
 */
export const FRONTIER_INTERVAL_MS = 60 * 60 * 1000;

/** An agent is talked to when its owner likes, so a day without a word is ordinary. */
const NORMAL_DELAY_MS = 24 * 60 * 60 * 1000;

/** A report is worth less than the ingestion it would hold up. */
const FRONTIER_TIMEOUT_MS = 5_000;

/** How one round of reading and uploading transcripts ended. */
export interface TranscriptRound {
  /** When the round began: everything said before it was there to read. */
  startedAt: number;
  uploaded: number;
  /** Parts of the transcripts that could not be read. */
  gaps?: string[];
  /** Messages read but not delivered. */
  queued?: { count: number; oldestAt: number };
}

export interface SourceFrontierGateway {
  /** Whether the gateway takes these reports. Throws when it could not say. */
  offered(signal: AbortSignal): Promise<boolean>;
  send(report: Record<string, unknown>, signal: AbortSignal): Promise<void>;
}

/** The two requests a report needs, made with the credential that uploads the source. */
export function sourceFrontierGateway(options: {
  gatewayUrl: string;
  trust: GatewayTrust;
  http: PinnedGatewayHttpClient;
  sourceId: string;
}): SourceFrontierGateway {
  return {
    async offered(signal) {
      const capabilities = await readGatewayCapabilities(
        options.gatewayUrl,
        options.trust,
        FRONTIER_TIMEOUT_MS,
        signal,
      );
      return capabilities.sourceFrontiers === true;
    },
    async send(report, signal) {
      await options.http.postJson(
        `/sync-state/${encodeURIComponent(options.sourceId)}/frontier`,
        report,
        signal,
        { timeoutMs: FRONTIER_TIMEOUT_MS },
      );
    },
  };
}

/**
 * Tells the gateway how current each round leaves the integration's source. It
 * never fails its caller, because a lost report only makes the source look
 * older than it is.
 */
export class SourceFrontierReporter {
  private last: { attemptedAt: number; standing: string } | null = null;
  private support: { offered: boolean; at: number } | null = null;

  constructor(
    private readonly gateway: SourceFrontierGateway,
    private readonly now: () => number = Date.now,
  ) {}

  async report(round: TranscriptRound, signal: AbortSignal): Promise<void> {
    if (this.support?.offered === false && this.recent(this.support.at)) return;
    const gaps = round.gaps ?? [];
    const standing = JSON.stringify([round.queued !== undefined, gaps]);
    const unchanged = round.uploaded === 0 && this.last?.standing === standing;
    if (this.last && unchanged && this.recent(this.last.attemptedAt)) return;
    this.last = { attemptedAt: this.now(), standing };
    try {
      if (!this.support?.offered) {
        this.support = { offered: await this.gateway.offered(signal), at: this.now() };
        if (!this.support.offered) return;
      }
      await this.gateway.send(
        {
          readStartedAt: new Date(round.startedAt).toISOString(),
          sentAt: new Date(this.now()).toISOString(),
          normalDelayMs: NORMAL_DELAY_MS,
          ...(gaps.length > 0 ? { gaps } : {}),
          ...(round.queued
            ? {
                queued: {
                  count: round.queued.count,
                  oldestAt: new Date(round.queued.oldestAt).toISOString(),
                },
              }
            : {}),
        },
        signal,
      );
    } catch (error) {
      // A gateway without the route, or one that keeps this source under another
      // device, has no use for more; any other failure is left for a later round.
      if (error instanceof IntegrationHttpError && [400, 403, 404, 405].includes(error.status)) {
        this.support = { offered: false, at: this.now() };
      }
    }
  }

  private recent(at: number): boolean {
    return Math.abs(this.now() - at) < FRONTIER_INTERVAL_MS;
  }
}
