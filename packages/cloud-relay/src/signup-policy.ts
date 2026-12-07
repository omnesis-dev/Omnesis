// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import { z } from "zod";

const log = createLogger("cloud-relay:signup-policy");

/**
 * Who may create an account here. `closed` creates no account; `invite` creates one per unused
 * invite the operator signed; `open` lets anyone. The policy governs creating accounts only: an
 * account that already exists signs in and connects its gateways under every policy.
 */
export const signupPolicySchema = z.enum(["closed", "invite", "open"]);
export type SignupPolicy = z.infer<typeof signupPolicySchema>;

/** Where the relay keeps the last policy it learned, so a restart during an outage keeps it. */
export interface SignupPolicyStore {
  load(): SignupPolicy | undefined;
  save(policy: SignupPolicy): void;
}

/** A Cloudflare Flagship string flag whose value is the policy. */
export interface FlagshipSignupFlag {
  accountId: string;
  appId: string;
  token: string;
  flagKey: string;
  /** The evaluation API's base, overridable so tests can stand in for Cloudflare on loopback. */
  apiBase?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const FLAGSHIP_API_BASE = "https://api.cloudflare.com/client/v4";
const DEFAULT_TIMEOUT_MS = 2000;
/** After a failed evaluation the relay keeps its last policy this long before asking again. */
const RETRY_AFTER_FAILURE_MS = 30_000;
/**
 * After an answer the relay asks again no sooner than this, so requests from anyone on the internet
 * can't make it call Cloudflare without bound. It is also the longest a change of the flag takes
 * to apply.
 */
const REUSE_ANSWER_MS = 5_000;
const evaluation = z
  .object({ flagKey: z.string().optional(), value: z.unknown(), reason: z.string().optional() })
  .passthrough();

/**
 * The relay's current sign-up policy. Without a flag it is the configured policy. With one,
 * `refresh()` asks the flag, at most every few seconds, and the answer becomes the last known
 * policy, kept in memory and in the store. When the flag cannot be read the last known policy stays in force until it can; a
 * relay that has never read it uses the configured policy.
 */
export class SignupPolicySource {
  private known: SignupPolicy | undefined;
  private inFlight: Promise<SignupPolicy> | undefined;
  private askAfter = 0;
  private failing = false;

  constructor(
    private readonly options: {
      /** The configured policy: the answer without a flag, and before a flag was ever read. */
      configured: SignupPolicy;
      flag?: FlagshipSignupFlag;
      store?: SignupPolicyStore;
      now?: () => number;
    },
  ) {
    if (options.flag) this.known = options.store?.load();
  }

  /** The policy in force now, without asking the flag. */
  current(): SignupPolicy {
    return this.known ?? this.options.configured;
  }

  /** Whether a flag decides the policy, so it can change while the relay runs. */
  dynamic(): boolean {
    return this.options.flag !== undefined;
  }

  /**
   * Asks the flag and returns the policy in force. Concurrent callers share one request, and an
   * answer is reused for a few seconds.
   */
  refresh(): Promise<SignupPolicy> {
    const { flag } = this.options;
    if (!flag || this.now() < this.askAfter) return Promise.resolve(this.current());
    this.inFlight ??= this.evaluate(flag).finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async evaluate(flag: FlagshipSignupFlag): Promise<SignupPolicy> {
    try {
      const url = new URL(
        `${flag.apiBase ?? FLAGSHIP_API_BASE}/accounts/${encodeURIComponent(flag.accountId)}/flagship/apps/${encodeURIComponent(flag.appId)}/evaluate`,
      );
      url.searchParams.set("flagKey", flag.flagKey);
      const response = await (flag.fetch ?? fetch)(url, {
        headers: { authorization: `Bearer ${flag.token}`, accept: "application/json" },
        signal: AbortSignal.timeout(flag.timeoutMs ?? DEFAULT_TIMEOUT_MS),
        redirect: "error",
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const answer = evaluation.parse(await response.json());
      // An evaluation that failed on Flagship's side answers a default, which is not the flag.
      if (answer.reason === "ERROR") throw new Error("evaluation error");
      if (answer.flagKey !== undefined && answer.flagKey !== flag.flagKey)
        throw new Error("answer for another flag");
      const policy = signupPolicySchema.parse(answer.value);
      this.askAfter = this.now() + REUSE_ANSWER_MS;
      if (this.failing) log.info(`Sign-up flag readable again: ${policy}`);
      this.failing = false;
      if (policy !== this.known) {
        log.info(`Sign-up policy is now ${policy} (was ${this.current()})`);
        this.known = policy;
        try {
          this.options.store?.save(policy);
        } catch (error) {
          log.warn(
            `Sign-up policy not saved: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      return policy;
    } catch (error) {
      this.askAfter = this.now() + RETRY_AFTER_FAILURE_MS;
      if (!this.failing)
        log.warn(
          `Sign-up flag unreadable (${error instanceof Error ? error.message : String(error)}); keeping ${this.current()}`,
        );
      this.failing = true;
      return this.current();
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}
