// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { atomicWriteFile, createLogger } from "@omnesis/core";
import { z } from "zod";
import {
  verifyApprovalHookRecipient,
  verifyApprovalHookDecision,
  signApprovalHookEvent,
} from "./approval-hook-signatures.js";
import type { ApprovalDecisionAuthority } from "./approval-authority.js";

const log = createLogger("gateway:privacy:approval-hook");
const FRESHNESS_MS = 5 * 60_000;
const DELIVERY_TIMEOUT_MS = 10_000;
const POLL_MS = 5_000;
const MAX_DELIVERIES_PER_POLL = 32;
/** Deliveries of one settled notice before the service is left to learn the outcome from its callback. */
const MAX_SETTLED_ATTEMPTS = 5;

/** Opaque registry key; integrations echo it without knowing its meaning. */
export type ApprovalHookKind = string;
export interface ApprovalHookReview {
  title: string;
  /** Plain text for literal display, never executable markup. */
  text: string;
}
export interface ApprovalHookPending {
  kind: ApprovalHookKind;
  id: string;
  status: "pending" | "approved" | "denied" | "expired";
  expiresAt: number | null;
  /** The exact, stable decision surface; lifecycle fields belong outside it. */
  disclosure: unknown;
  /** Gateway-only writer guard. Never included in a webhook or review. */
  guard?: unknown;
  /** Human-readable exact decision surface; absent adapters use the complete JSON. */
  review?: ApprovalHookReview;
}
export interface ApprovalHookAdapter {
  kind: ApprovalHookKind;
  list(): readonly ApprovalHookPending[] | Promise<readonly ApprovalHookPending[]>;
  get(id: string): ApprovalHookPending | null | Promise<ApprovalHookPending | null>;
  /**
   * The approval of this kind that waits on one watch, for adapters whose
   * approvals belong to a watch. A connection's watch tools find the
   * approvals of its own watches through it.
   */
  forWatch?(watchId: string): ApprovalHookPending | null | Promise<ApprovalHookPending | null>;
  /**
   * Apply the owner's decision on exactly the proposal `pending` describes.
   * `authority` names where it was made: the approval hook or a surface in
   * the agent's own client.
   */
  resolve(
    id: string,
    decision: "approve" | "deny",
    pending: ApprovalHookPending,
    authority: ApprovalDecisionAuthority,
  ): Promise<unknown>;
}
export interface ApprovalHookSettings {
  enabled: boolean;
  url: string | null;
  publicKey: string | null;
}
export const approvalHookConfigureSchema = z
  .object({
    url: z.string().max(4096),
    publicKey: z.string().max(4096).optional(),
  })
  .strict();
const hexDigest = z.string().regex(/^[0-9a-f]{64}$/);
export const approvalHookDecisionSchema = z
  .object({
    kind: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    approvalId: z.string().min(1).max(256),
    expiresAt: z.number().int().positive().nullable(),
    disclosureDigest: hexDigest,
    receipt: hexDigest,
    decision: z.enum(["approve", "deny"]),
    timestamp: z.number().int().positive(),
  })
  .strict();
export type ApprovalHookDecision = z.infer<typeof approvalHookDecisionSchema>;
export type ApprovalHookDecisionContext = Omit<ApprovalHookDecision, "decision" | "timestamp">;
export interface ApprovalHookEvent {
  version: 1;
  type: "approval.pending";
  kind: ApprovalHookKind;
  approvalId: string;
  expiresAt: number | null;
  disclosure: unknown;
  review: ApprovalHookReview;
  decisionContext: ApprovalHookDecisionContext;
  disclosureDigest: string;
  receipt: string;
}
/**
 * How a delivered approval stopped waiting: decided, expired, `replaced` by a
 * changed request, or `closed` when its record is gone (withdrawn, or decided
 * for a kind whose record a decision removes).
 */
export type ApprovalHookSettledStatus = "approved" | "denied" | "expired" | "replaced" | "closed";
/** Tells the service to take an approval off its screen. It carries nothing the approval was about. */
export interface ApprovalHookSettledEvent {
  version: 1;
  type: "approval.settled";
  kind: ApprovalHookKind;
  approvalId: string;
  disclosureDigest: string;
  receipt: string;
  status: ApprovalHookSettledStatus;
}
/** One delivered approval, as its settled notice names it. */
type DeliveredApproval = Pick<
  ApprovalHookEvent,
  "kind" | "approvalId" | "disclosureDigest" | "receipt"
>;
const storedSchema = z
  .object({
    url: z.string(),
    publicKey: z.string().optional(),
    tokenHash: hexDigest,
  })
  .strict();
type StoredHook = z.infer<typeof storedSchema>;

export class ApprovalHookError extends Error {
  constructor(
    readonly status: 400 | 401 | 409 | 410 | 503,
    message: string,
  ) {
    super(message);
    this.name = "ApprovalHookError";
  }
}

export interface ApprovalHookRequest {
  method: string;
  url: string;
  body: string;
  headers: Headers;
}
function deadlinePassed(expiresAt: number | null, now: number): boolean {
  return expiresAt !== null && expiresAt <= now;
}
function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
/** Bind both the literal review the person sees and its complete structured disclosure. */
function presentation(pending: ApprovalHookPending): {
  review: ApprovalHookReview;
  disclosureDigest: string;
} {
  const review = pending.review ?? {
    title: "Approval requested",
    text: JSON.stringify(pending.disclosure, null, 2) ?? "null",
  };
  return {
    review,
    disclosureDigest: digest(
      JSON.stringify({ review, disclosure: pending.disclosure, guard: pending.guard }),
    ),
  };
}
/**
 * The digest of exactly what an approval asks: its review, its structured
 * disclosure and its writer guard. A decision is applied only while the
 * pending approval still has the digest the deciding surface showed.
 */
export function approvalDisclosureDigest(pending: ApprovalHookPending): string {
  return presentation(pending).disclosureDigest;
}
function retryDelay(failures: number): number {
  return Math.min(300_000, POLL_MS * 2 ** Math.min(failures - 1, 6));
}
function equal(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
function receipt(
  config: StoredHook,
  value: Pick<ApprovalHookEvent, "kind" | "approvalId" | "expiresAt" | "disclosureDigest">,
): string {
  return createHmac("sha256", Buffer.from(config.tokenHash, "hex"))
    .update(
      JSON.stringify([1, value.kind, value.approvalId, value.expiresAt, value.disclosureDigest]),
    )
    .digest("hex");
}
function validateConfiguration(input: z.infer<typeof approvalHookConfigureSchema>): void {
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    throw new ApprovalHookError(400, "A valid HTTPS hook URL is required.");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new ApprovalHookError(
      400,
      "The hook URL must use HTTPS without credentials or a fragment.",
    );
  }
  if (input.publicKey !== undefined) {
    try {
      if (
        !input.publicKey.startsWith("-----BEGIN PUBLIC KEY-----") ||
        createPublicKey(input.publicKey).asymmetricKeyType !== "ed25519"
      )
        throw new Error();
    } catch {
      throw new ApprovalHookError(
        400,
        "The signing key must be an Ed25519 public key in PEM format.",
      );
    }
  }
}

/** One owner-controlled disclosure recipient with decision-only callback authority. */
export class ApprovalHookService {
  private readonly path: string;
  private readonly now: () => number;
  private readonly send: typeof fetch;
  private config: StoredHook | null = null;
  private stopped = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private pollInFlight: Promise<void> | null = null;
  private delivery: AbortController | null = null;
  private mutation: Promise<unknown> = Promise.resolve();
  private readonly attempts = new Map<
    string,
    { acknowledged: DeliveredApproval | null; failures: number; nextAt: number }
  >();
  /** Delivered approvals no longer waiting, until the service has been told. */
  private readonly settled = new Map<
    string,
    { approval: DeliveredApproval; failures: number; nextAt: number }
  >();

  constructor(
    private readonly deps: {
      configDir: string;
      adapters: readonly ApprovalHookAdapter[];
      now?: () => number;
      fetch?: typeof fetch;
    },
  ) {
    this.path = join(deps.configDir, "privacy-approval-hook.json");
    this.now = deps.now ?? Date.now;
    this.send = deps.fetch ?? fetch;
  }

  async load(): Promise<void> {
    try {
      const raw: unknown = JSON.parse(await readFile(this.path, "utf8"));
      if (raw === null) {
        this.config = null;
        return;
      }
      const parsed = storedSchema.parse(raw);
      validateConfiguration(parsed);
      this.config = { ...parsed, url: new URL(parsed.url).href };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      // A corrupt or unsupported file cannot silently create callback authority.
      throw new ApprovalHookError(503, "The approval hook configuration could not be loaded.");
    }
  }

  settings(): ApprovalHookSettings {
    return {
      enabled: this.config !== null,
      url: this.config?.url ?? null,
      publicKey: this.config?.publicKey ?? null,
    };
  }

  configure(
    input: z.infer<typeof approvalHookConfigureSchema>,
  ): Promise<ApprovalHookSettings & { bearerToken: string }> {
    const parsed = approvalHookConfigureSchema.safeParse(input);
    if (!parsed.success)
      return Promise.reject(new ApprovalHookError(400, "Invalid hook configuration."));
    validateConfiguration(parsed.data);
    return this.mutate(async () => {
      const bearerToken = randomBytes(32).toString("base64url");
      const config = {
        ...parsed.data,
        url: new URL(parsed.data.url).href,
        tokenHash: digest(bearerToken),
      };
      await this.persist(config);
      this.install(config);
      return { ...this.settings(), bearerToken };
    });
  }

  rotate(): Promise<ApprovalHookSettings & { bearerToken: string }> {
    return this.mutate(async () => {
      if (!this.config) throw new ApprovalHookError(409, "No approval hook is configured.");
      const bearerToken = randomBytes(32).toString("base64url");
      const config = { ...this.config, tokenHash: digest(bearerToken) };
      await this.persist(config);
      this.install(config);
      return { ...this.settings(), bearerToken };
    });
  }

  revoke(): Promise<void> {
    return this.mutate(async () => {
      // A null tombstone is atomic with replacement and survives restarts.
      await atomicWriteFile(this.path, "null\n", { mode: 0o600, ensureDir: true });
      this.install(null);
    });
  }

  private async persist(config: StoredHook): Promise<void> {
    await atomicWriteFile(this.path, `${JSON.stringify(config)}\n`, {
      mode: 0o600,
      ensureDir: true,
    });
  }
  private install(config: StoredHook | null): void {
    this.delivery?.abort();
    this.config = config;
    this.attempts.clear();
    this.settled.clear();
  }
  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutation.then(operation);
    this.mutation = result.catch(() => undefined);
    return result;
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      void this.poll().catch(() =>
        log.warn("Approval hook scan failed; app approvals remain available"),
      );
    }, POLL_MS);
    this.timer.unref();
    void this.poll().catch(() =>
      log.warn("Approval hook scan failed; app approvals remain available"),
    );
  }
  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
    this.delivery?.abort();
    await this.pollInFlight;
  }

  poll(): Promise<void> {
    if (this.pollInFlight) return this.pollInFlight;
    this.pollInFlight = this.deliverPending().finally(() => {
      this.pollInFlight = null;
    });
    return this.pollInFlight;
  }
  private async deliverPending(): Promise<void> {
    const config = this.config;
    if (!config || this.stopped) return;
    let delivered = 0;
    let failed = 0;
    let scanned = 0;
    const live = new Set<string>();
    const candidates: {
      pending: ApprovalHookPending;
      review: ApprovalHookReview;
      disclosureDigest: string;
      key: string;
    }[] = [];
    for (const adapter of this.deps.adapters) {
      for (const pending of await adapter.list()) {
        if (++scanned % 32 === 0) await yieldToEventLoop();
        if (this.config !== config || this.stopped) return;
        if (pending.status !== "pending" || deadlinePassed(pending.expiresAt, this.now())) continue;
        const { review, disclosureDigest } = presentation(pending);
        const key = `${pending.kind}:${pending.id}:${disclosureDigest}`;
        live.add(key);
        candidates.push({ pending, review, disclosureDigest, key });
      }
    }
    // New proposals precede retries, and retries run by their due time. A slow
    // failing recipient cannot keep the first batch ahead of every later one.
    candidates.sort(
      (a, b) => (this.attempts.get(a.key)?.nextAt ?? 0) - (this.attempts.get(b.key)?.nextAt ?? 0),
    );
    for (const { pending, review, disclosureDigest, key } of candidates) {
      if (this.config !== config || this.stopped) return;
      if (deadlinePassed(pending.expiresAt, this.now())) continue;
      const attempt = this.attempts.get(key);
      if (
        attempt?.acknowledged ||
        (attempt && attempt.nextAt > this.now()) ||
        delivered >= MAX_DELIVERIES_PER_POLL
      )
        continue;
      const decisionContext: ApprovalHookDecisionContext = {
        kind: pending.kind,
        approvalId: pending.id,
        expiresAt: pending.expiresAt,
        disclosureDigest,
        receipt: "",
      };
      decisionContext.receipt = receipt(config, decisionContext);
      const event: ApprovalHookEvent = {
        version: 1,
        type: "approval.pending",
        ...decisionContext,
        disclosure: pending.disclosure,
        review,
        decisionContext,
      };
      const { signal, release } = this.beginDelivery();
      delivered++;
      try {
        if (config.publicKey) await this.verifyRecipient(config, signal);
        if (this.config !== config || this.stopped) return;
        const current = await this.deps.adapters
          .find((adapter) => adapter.kind === pending.kind)
          ?.get(pending.id);
        if (this.config !== config || this.stopped) return;
        if (
          !current ||
          current.status !== "pending" ||
          deadlinePassed(current.expiresAt, this.now()) ||
          current.expiresAt !== pending.expiresAt ||
          presentation(current).disclosureDigest !== disclosureDigest
        )
          continue;
        const response = await this.post(config, event, pending.expiresAt, signal);
        if (this.config !== config || this.stopped) return;
        if (!response.ok) throw new Error();
        this.attempts.set(key, {
          acknowledged: {
            kind: event.kind,
            approvalId: event.approvalId,
            disclosureDigest,
            receipt: event.receipt,
          },
          failures: 0,
          nextAt: 0,
        });
      } catch {
        if (this.config !== config || this.stopped) return;
        const failures = (attempt?.failures ?? 0) + 1;
        this.attempts.set(key, {
          acknowledged: null,
          failures,
          nextAt: this.now() + retryDelay(failures),
        });
        failed++;
      } finally {
        release();
      }
    }
    for (const [key, { acknowledged }] of this.attempts) {
      if (live.has(key)) continue;
      this.attempts.delete(key);
      if (acknowledged) this.settled.set(key, { approval: acknowledged, failures: 0, nextAt: 0 });
    }
    if (failed > 0)
      log.warn(
        `Approval hook delivery failed for ${failed} event(s); app approvals remain available`,
      );
    await this.deliverSettled(config, MAX_DELIVERIES_PER_POLL - delivered);
  }

  /**
   * Tells the service which of its approvals no longer wait, so it can take
   * them off its screen. A courtesy with no bearing on any decision: it names
   * the approval and its outcome alone, so it needs no recipient proof, and a
   * service that answers at all, even to refuse an event type it does not
   * know, is not asked again.
   */
  private async deliverSettled(config: StoredHook, budget: number): Promise<void> {
    for (const [key, entry] of this.settled) {
      if (budget <= 0 || this.config !== config || this.stopped) return;
      if (entry.nextAt > this.now()) continue;
      const status = await this.settledStatus(entry.approval);
      if (this.config !== config || this.stopped) return;
      if (!status) {
        this.settled.delete(key);
        continue;
      }
      budget--;
      const event: ApprovalHookSettledEvent = {
        version: 1,
        type: "approval.settled",
        ...entry.approval,
        status,
      };
      const { signal, release } = this.beginDelivery();
      try {
        const response = await this.post(config, event, null, signal);
        if (response.status >= 500) throw new Error();
        this.settled.delete(key);
      } catch {
        if (this.config !== config || this.stopped) return;
        entry.failures++;
        entry.nextAt = this.now() + retryDelay(entry.failures);
        if (entry.failures >= MAX_SETTLED_ATTEMPTS) this.settled.delete(key);
      } finally {
        release();
      }
    }
  }

  /** How a delivered approval stands now; null while exactly it still waits. */
  private async settledStatus(
    approval: DeliveredApproval,
  ): Promise<ApprovalHookSettledStatus | null> {
    const current = await this.deps.adapters
      .find((adapter) => adapter.kind === approval.kind)
      ?.get(approval.approvalId);
    if (!current) return "closed";
    if (current.status !== "pending") return current.status;
    if (deadlinePassed(current.expiresAt, this.now())) return "expired";
    return presentation(current).disclosureDigest === approval.disclosureDigest ? null : "replaced";
  }

  /** One bounded delivery; revoking, replacing or stopping the hook aborts it. */
  private beginDelivery(): { signal: AbortSignal; release: () => void } {
    const controller = new AbortController();
    this.delivery = controller;
    const timeout = setTimeout(() => controller.abort(), DELIVERY_TIMEOUT_MS);
    timeout.unref();
    return {
      signal: controller.signal,
      release: () => {
        clearTimeout(timeout);
        if (this.delivery === controller) this.delivery = null;
      },
    };
  }

  /** Sends one signed event; the response's body is never read. */
  private async post(
    config: StoredHook,
    event: ApprovalHookEvent | ApprovalHookSettledEvent,
    expiresAt: number | null,
    signal: AbortSignal,
  ): Promise<Response> {
    const body = JSON.stringify(event);
    const headers = signApprovalHookEvent({
      tokenHash: config.tokenHash,
      url: config.url,
      body,
      receipt: event.receipt,
      now: this.now(),
      expiresAt,
    });
    headers.set("Content-Type", "application/json");
    const response = await this.send(config.url, {
      method: "POST",
      redirect: "error",
      signal,
      headers,
      body,
    });
    await response.body?.cancel();
    return response;
  }

  /** A signed, content-free challenge proves possession before any disclosure. */
  private async verifyRecipient(config: StoredHook, signal: AbortSignal): Promise<void> {
    const challenge = randomBytes(32).toString("base64url");
    const expiresAt = this.now() + 60_000;
    const response = await this.send(config.url, {
      method: "POST",
      redirect: "error",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: 1, type: "approval-hook.challenge", challenge, expiresAt }),
    });
    const valid =
      this.now() < expiresAt &&
      verifyApprovalHookRecipient({
        publicKey: config.publicKey!,
        url: config.url,
        challenge,
        response,
        now: this.now(),
      });
    await response.body?.cancel();
    if (!valid) throw new Error("Recipient proof invalid");
  }

  decide(
    bearerToken: string,
    input: ApprovalHookDecision,
    request?: ApprovalHookRequest,
  ): Promise<{ status: "resolved" | "already_resolved"; approvalId: string }> {
    const config = this.config;
    if (!config || !equal(digest(bearerToken), config.tokenHash)) {
      return Promise.reject(new ApprovalHookError(401, "Invalid approval hook credential."));
    }
    // Configuration changes and callback admission share one order. Revocation
    // waits for previously admitted decisions, so no old credential can finish
    // a queued writer operation after revocation has returned.
    return this.mutate(() => this.decideCurrent(bearerToken, input, request));
  }

  private async decideCurrent(
    bearerToken: string,
    input: ApprovalHookDecision,
    request?: ApprovalHookRequest,
  ): Promise<{ status: "resolved" | "already_resolved"; approvalId: string }> {
    const config = this.config;
    if (!config || !equal(digest(bearerToken), config.tokenHash)) {
      throw new ApprovalHookError(401, "Invalid approval hook credential.");
    }
    const parsed = approvalHookDecisionSchema.safeParse(input);
    if (!parsed.success) throw new ApprovalHookError(400, "Invalid approval decision.");
    const decision = parsed.data;
    if (Math.abs(this.now() - decision.timestamp) > FRESHNESS_MS) {
      throw new ApprovalHookError(
        401,
        "Approval decision timestamp is outside the freshness window.",
      );
    }
    if (!equal(receipt(config, decision), decision.receipt)) {
      throw new ApprovalHookError(401, "Invalid approval receipt.");
    }
    if (config.publicKey) {
      let matches = false;
      try {
        const signed = approvalHookDecisionSchema.safeParse(JSON.parse(request?.body ?? ""));
        matches = signed.success && JSON.stringify(signed.data) === JSON.stringify(decision);
      } catch {
        /* Malformed signed content cannot authorize another decision. */
      }
      if (
        !request ||
        !matches ||
        !verifyApprovalHookDecision({
          ...request,
          publicKey: config.publicKey,
          now: this.now(),
          receipt: decision.receipt,
        })
      )
        throw new ApprovalHookError(401, "A valid approval decision HTTP signature is required.");
    }
    const adapter = this.deps.adapters.find((candidate) => candidate.kind === decision.kind);
    const pending = await adapter?.get(decision.approvalId);
    if (!pending) throw new ApprovalHookError(410, "Approval is no longer available.");
    if (this.config !== config)
      throw new ApprovalHookError(401, "Approval hook credential was revoked.");
    if (pending.status === "expired" || deadlinePassed(pending.expiresAt, this.now())) {
      throw new ApprovalHookError(410, "Approval has expired.");
    }
    if (pending.status !== "pending") return { status: "already_resolved", approvalId: pending.id };
    if (
      pending.expiresAt !== decision.expiresAt ||
      !equal(presentation(pending).disclosureDigest, decision.disclosureDigest)
    ) {
      throw new ApprovalHookError(409, "The proposed disclosure changed; review its new event.");
    }
    try {
      await adapter!.resolve(pending.id, decision.decision, pending, "hook");
    } catch (error) {
      // An app tap or a changed proposal may have won while the domain
      // service awaited its writer. Translate canonical state without exposing
      // domain errors through the integration's decision protocol.
      const current = await adapter!.get(pending.id);
      if (current?.status === "approved" || current?.status === "denied") {
        return { status: "already_resolved", approvalId: pending.id };
      }
      if (
        current?.status === "expired" ||
        (current && deadlinePassed(current.expiresAt, this.now()))
      ) {
        throw new ApprovalHookError(410, "Approval has expired.");
      }
      if (!current) throw new ApprovalHookError(410, "Approval is no longer available.");
      if (
        current.status === "pending" &&
        (current.expiresAt !== decision.expiresAt ||
          !equal(presentation(current).disclosureDigest, decision.disclosureDigest))
      ) {
        throw new ApprovalHookError(409, "The proposed disclosure changed; review its new event.");
      }
      throw error;
    }
    const current = await adapter!.get(pending.id);
    if (
      current?.status === "expired" ||
      (current && deadlinePassed(current.expiresAt, this.now()))
    ) {
      throw new ApprovalHookError(410, "Approval has expired.");
    }
    if (current?.status === (decision.decision === "approve" ? "denied" : "approved")) {
      return { status: "already_resolved", approvalId: pending.id };
    }
    return { status: "resolved", approvalId: pending.id };
  }
}
