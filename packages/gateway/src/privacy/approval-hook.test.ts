// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, createHmac, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectWindowsPrivatePathSync } from "@omnesis/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApprovalHookService,
  type ApprovalHookAdapter,
  type ApprovalHookKind,
  type ApprovalHookDecision,
  type ApprovalHookEvent,
  type ApprovalHookPending,
  type ApprovalHookRequest,
  type ApprovalHookSettledEvent,
} from "./approval-hook.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function harness(
  options: {
    signed?: boolean;
    fail?: boolean;
    kind?: ApprovalHookKind;
    noExpiry?: boolean;
    removeAfterResolve?: boolean;
  } = {},
) {
  const configDir = await mkdtemp(join(tmpdir(), "omnesis-hook-test-"));
  directories.push(configDir);
  let now = 1_000_000;
  const pending: ApprovalHookPending = {
    kind: options.kind ?? "answer",
    id: "approval-example",
    status: "pending",
    expiresAt: options.noExpiry ? null : now + 600_000,
    disclosure: {
      requestingAgent: "Example agent",
      purpose: "Answer a question",
      candidateAnswer: "A fictional disclosure.",
    },
  };
  const resolve = vi.fn(async (_id: string, decision: "approve" | "deny") => {
    if (pending.status === "pending")
      pending.status = decision === "approve" ? "approved" : "denied";
  });
  const adapter: ApprovalHookAdapter = {
    kind: pending.kind,
    list: () => [pending],
    get: (id) =>
      id === pending.id && (!options.removeAfterResolve || pending.status === "pending")
        ? pending
        : null,
    resolve,
  };
  const events: ApprovalHookEvent[] = [];
  const settled: ApprovalHookSettledEvent[] = [];
  /** What the service answers a settled notice with; null fails the connection. */
  let settledReply: number | null = 204;
  const send = vi.fn<typeof fetch>(async (_url, init) => {
    const payload = JSON.parse(init!.body as string) as
      | ApprovalHookEvent
      | ApprovalHookSettledEvent
      | { type: "approval-hook.challenge"; challenge: string; expiresAt: number };
    if (payload.type === "approval-hook.challenge") {
      const created = Math.floor(now / 1000);
      const parameters = `("@status" "@method";req "@target-uri";req);created=${created};expires=${created + 60};nonce="${payload.challenge}";alg="ed25519";tag="omnesis-approval-recipient"`;
      const base = `"@status": 204\n"@method";req: POST\n"@target-uri";req: ${new URL(String(_url)).href}\n"@signature-params": ${parameters}`;
      return new Response(null, {
        status: 204,
        headers: {
          "signature-input": `omnesis=${parameters}`,
          signature: `omnesis=:${sign(null, Buffer.from(base), privateKey).toString("base64")}:`,
        },
      });
    }
    if (payload.type === "approval.settled") {
      settled.push(payload);
      if (settledReply === null) throw new Error("sensitive network detail");
      return new Response(null, { status: settledReply });
    }
    events.push(payload);
    if (options.fail) throw new Error("sensitive network detail");
    return new Response(null, { status: 204 });
  });
  const service = new ApprovalHookService({
    configDir,
    adapters: [adapter],
    now: () => now,
    fetch: send,
  });
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const configured = await service.configure({
    url: "https://approvals.example.com/events",
    ...(options.signed
      ? { publicKey: publicKey.export({ type: "spki", format: "pem" }).toString() }
      : {}),
  });
  function callback(decision: "approve" | "deny" = "approve"): ApprovalHookDecision {
    const event = events.at(-1)!;
    const body: ApprovalHookDecision = {
      ...event.decisionContext,
      decision,
      timestamp: now,
    };
    return body;
  }
  function context(body: ApprovalHookDecision): ApprovalHookRequest {
    const raw = JSON.stringify(body);
    const url = "https://gateway.example.com/privacy/approval-hook/decisions";
    const created = Math.floor(now / 1000);
    const contentDigest = `sha-256=:${createHash("sha256").update(raw).digest("base64")}:`;
    const parameters = `("@method" "@target-uri" "content-digest");created=${created};expires=${created + 300};nonce="${body.receipt}";alg="ed25519";tag="omnesis-approval-decision"`;
    const base = `"@method": POST\n"@target-uri": ${url}\n"content-digest": ${contentDigest}\n"@signature-params": ${parameters}`;
    return {
      method: "POST",
      url,
      body: raw,
      headers: new Headers({
        "content-digest": contentDigest,
        "signature-input": `omnesis=${parameters}`,
        signature: `omnesis=:${sign(null, Buffer.from(base), privateKey).toString("base64")}:`,
      }),
    };
  }
  return {
    configDir,
    service,
    pending,
    resolve,
    events,
    settled,
    answerSettledWith: (status: number | null) => {
      settledReply = status;
    },
    send,
    configured,
    callback,
    context,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("approval hook", () => {
  it("binds private writer guards without disclosing them to the service", async () => {
    const h = await harness();
    h.pending.guard = { privatePlan: "gateway-only-plan-fixture" };
    await h.service.poll();
    expect(JSON.stringify(h.events[0])).not.toContain("gateway-only-plan-fixture");
    expect(h.events[0]).not.toHaveProperty("guard");
    const decision = h.callback();
    h.pending.guard = { privatePlan: "changed-gateway-only-plan-fixture" };
    await expect(h.service.decide(h.configured.bearerToken, decision)).rejects.toMatchObject({
      status: 409,
    });
    expect(h.resolve).not.toHaveBeenCalled();
  });

  it("honors shutdown while scanning a large approval backlog", async () => {
    const h = await harness();
    const proposals = Array.from({ length: 128 }, (_, index) => ({
      ...h.pending,
      id: `approval-backlog-${index}`,
    }));
    const service = new ApprovalHookService({
      configDir: h.configDir,
      adapters: [
        { kind: "answer", list: () => proposals, get: () => h.pending, resolve: h.resolve },
      ],
      now: () => 1_000_000,
      fetch: h.send,
    });
    await service.configure({ url: "https://approvals.example.com/events" });
    const scanning = service.poll();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await Promise.all([service.stop(), scanning]);
    expect(h.send).not.toHaveBeenCalled();
  });

  it("lets a generic client approve an unfamiliar registered kind by echoing its decision context", async () => {
    const h = await harness({ kind: "future-private-review", noExpiry: true });
    h.pending.review = {
      title: "Review a fictional disclosure",
      text: "An example agent asks to disclose these exact fictional project notes: The fictional project is scheduled for Friday.",
    };
    await h.service.poll();
    const event = h.events[0]!;
    expect(event.review).toEqual(h.pending.review);
    expect(event.decisionContext).toEqual({
      kind: event.kind,
      approvalId: event.approvalId,
      expiresAt: event.expiresAt,
      disclosureDigest: event.disclosureDigest,
      receipt: event.receipt,
    });
    // No knowledge of the kind or structured disclosure is needed by the UI.
    const decision: ApprovalHookDecision = {
      ...event.decisionContext,
      decision: "approve",
      timestamp: 1_000_000,
    };
    await expect(h.service.decide(h.configured.bearerToken, decision)).resolves.toMatchObject({
      status: "resolved",
    });
    expect(h.resolve).toHaveBeenCalledTimes(1);
  });

  it("authenticates a generic event using the receiver's decision credential without exposing it", async () => {
    const h = await harness({ kind: "future-private-review", noExpiry: true });
    await h.service.poll();
    const init = h.send.mock.calls[0]![1]!;
    const raw = init.body as string;
    const headers = new Headers(init.headers);
    const event = h.events[0]!;
    const digest = `sha-256=:${createHash("sha256").update(raw, "utf8").digest("base64")}:`;
    const params = `("@method" "@target-uri" "content-digest");created=1000;expires=1300;nonce="${event.receipt}";alg="hmac-sha256";tag="omnesis-approval-event"`;
    const base = `"@method": POST\n"@target-uri": https://approvals.example.com/events\n"content-digest": ${digest}\n"@signature-params": ${params}`;
    const expected = createHmac(
      "sha256",
      createHash("sha256").update(h.configured.bearerToken).digest(),
    )
      .update(base)
      .digest("base64");
    expect(headers.get("signature-input")).toBe(`omnesis=${params}`);
    expect(headers.get("signature")).toBe(`omnesis=:${expected}:`);
    expect(headers.get("content-digest")).toBe(digest);
    expect(raw).not.toContain(h.configured.bearerToken);
    expect(JSON.stringify([...headers])).not.toContain(h.configured.bearerToken);
  });

  it("binds the exact human review text as well as the structured disclosure", async () => {
    const h = await harness({ kind: "future-private-review" });
    h.pending.review = {
      title: "Fictional request",
      text: "Disclose the fictional project summary.",
    };
    await h.service.poll();
    const event = h.events[0]!;
    const oldDecision = h.callback();
    const changedReview = { ...event.review, text: "Another fictional disclosure is requested." };
    const tamperedDigest = createHash("sha256")
      .update(JSON.stringify({ review: changedReview, disclosure: event.disclosure }))
      .digest("hex");
    await expect(
      h.service.decide(h.configured.bearerToken, {
        ...oldDecision,
        disclosureDigest: tamperedDigest,
      }),
    ).rejects.toMatchObject({ status: 401 });
    h.pending.review = changedReview;
    await expect(h.service.decide(h.configured.bearerToken, oldDecision)).rejects.toMatchObject({
      status: 409,
    });
    expect(h.resolve).not.toHaveBeenCalled();
  });

  it("supplies a complete JSON review when an adapter has no custom text", async () => {
    const h = await harness({ kind: "future-private-review" });
    h.pending.disclosure = {
      requestingAgent: "Example agent",
      proposed: {
        title: "A fictional title",
        text: "Fictional project notes.",
        details: ["first", "second"],
      },
    };
    await h.service.poll();
    const event = h.events[0]!;
    expect(event.review.title).toBe("Approval requested");
    expect(JSON.parse(event.review.text)).toEqual(h.pending.disclosure);
    expect(event.disclosureDigest).toBe(
      createHash("sha256")
        .update(JSON.stringify({ review: event.review, disclosure: event.disclosure }))
        .digest("hex"),
    );
  });

  it("handles a Watch instruction approval with no intrinsic expiry while requiring fresh signed decisions", async () => {
    const h = await harness({ kind: "watch-instructions", noExpiry: true, signed: true });
    await h.service.poll();
    expect(h.events[0]?.kind).toBe("watch-instructions");
    expect(h.events[0]?.expiresAt).toBeNull();
    const stale = h.callback();
    const staleContext = h.context(stale);
    h.advance(300_001);
    await expect(
      h.service.decide(h.configured.bearerToken, stale, staleContext),
    ).rejects.toMatchObject({ status: 401 });
    expect(h.resolve).not.toHaveBeenCalled();
    const fresh = h.callback();
    await expect(
      h.service.decide(h.configured.bearerToken, fresh, h.context(fresh)),
    ).resolves.toMatchObject({ status: "resolved" });
    expect(h.resolve).toHaveBeenCalledTimes(1);
  });

  it("binds a null-expiry approval receipt to its exact approval family", async () => {
    const h = await harness({ kind: "watch-instructions", noExpiry: true });
    await h.service.poll();
    const callback = h.callback();
    for (const kind of ["answer", "subscription"] as const) {
      await expect(
        h.service.decide(h.configured.bearerToken, { ...callback, kind }),
      ).rejects.toMatchObject({ status: 401 });
    }
    expect(h.resolve).not.toHaveBeenCalled();
  });

  it("safely refuses a retried instruction decision after the canonical pending change is removed", async () => {
    const h = await harness({
      kind: "watch-instructions",
      noExpiry: true,
      removeAfterResolve: true,
    });
    await h.service.poll();
    const callback = h.callback();
    await expect(h.service.decide(h.configured.bearerToken, callback)).resolves.toMatchObject({
      status: "resolved",
    });
    await expect(h.service.decide(h.configured.bearerToken, callback)).rejects.toMatchObject({
      status: 410,
    });
    expect(h.resolve).toHaveBeenCalledTimes(1);
  });

  it("is disabled until configured and stores only a protected credential hash", async () => {
    const h = await harness();
    const path = join(h.configDir, "privacy-approval-hook.json");
    const stored = await readFile(path, "utf8");
    expect(stored).not.toContain(h.configured.bearerToken);
    expect(h.configured.bearerToken).toHaveLength(43);
    if (process.platform === "win32") {
      expect(inspectWindowsPrivatePathSync(path, "file").private).toBe(true);
    } else {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
    expect(h.service.settings()).not.toHaveProperty("tokenHash");
    const restarted = new ApprovalHookService({ configDir: h.configDir, adapters: [] });
    await restarted.load();
    expect(restarted.settings().enabled).toBe(true);
    await h.service.revoke();
    await restarted.load();
    expect(restarted.settings().enabled).toBe(false);
    await expect(
      h.service.decide(h.configured.bearerToken, {} as ApprovalHookDecision),
    ).rejects.toMatchObject({ status: 401 });
  });

  it.each([false, true])(
    "replaces unchanged settings with a fresh credential (signed: %s)",
    async (signed) => {
      const h = await harness({ signed });
      await h.service.poll();
      const previous = h.callback();
      const settings = h.service.settings();
      const next = await h.service.configure({
        url: settings.url!,
        ...(settings.publicKey ? { publicKey: settings.publicKey } : {}),
      });
      expect(next.bearerToken).not.toBe(h.configured.bearerToken);
      expect(h.service.settings()).toEqual(settings);
      await expect(
        h.service.decide(h.configured.bearerToken, previous, h.context(previous)),
      ).rejects.toMatchObject({ status: 401 });
      await expect(
        h.service.decide(next.bearerToken, previous, h.context(previous)),
      ).rejects.toMatchObject({ status: 401 });
      await h.service.poll();
      const fresh = h.callback();
      expect(fresh.receipt).not.toBe(previous.receipt);
      await expect(
        h.service.decide(next.bearerToken, fresh, h.context(fresh)),
      ).resolves.toMatchObject({ status: "resolved" });
    },
  );

  it("delivers the full disclosure separately from the decision and safely accepts retries", async () => {
    const h = await harness();
    await h.service.poll();
    expect(h.events[0]?.disclosure).toEqual(h.pending.disclosure);
    expect(h.pending.status).toBe("pending");
    const headers = new Headers(h.send.mock.calls[0]![1]?.headers);
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.has("Authorization")).toBe(false);
    expect(headers.get("Signature-Input")).toContain(
      'alg="hmac-sha256";tag="omnesis-approval-event"',
    );
    expect(h.send.mock.calls[0]![1]?.redirect).toBe("error");
    await h.service.poll();
    expect(h.send).toHaveBeenCalledTimes(1);
    const callback = h.callback();
    await expect(h.service.decide(h.configured.bearerToken, callback)).resolves.toMatchObject({
      status: "resolved",
    });
    await expect(h.service.decide(h.configured.bearerToken, callback)).resolves.toMatchObject({
      status: "already_resolved",
    });
    expect(h.resolve).toHaveBeenCalledTimes(1);
  });

  it("preserves an app decision when a callback arrives later", async () => {
    const h = await harness();
    await h.service.poll();
    h.pending.status = "denied";
    await expect(h.service.decide(h.configured.bearerToken, h.callback())).resolves.toMatchObject({
      status: "already_resolved",
    });
    expect(h.pending.status).toBe("denied");
    expect(h.resolve).not.toHaveBeenCalled();
  });

  it("recognizes a concurrent app decision that wins inside the canonical resolver", async () => {
    const h = await harness();
    await h.service.poll();
    h.resolve.mockImplementationOnce(async () => {
      h.pending.status = "denied";
      throw new Error("Approval already resolved.");
    });
    await expect(h.service.decide(h.configured.bearerToken, h.callback())).resolves.toMatchObject({
      status: "already_resolved",
    });
    expect(h.pending.status).toBe("denied");
  });

  it.each(["review", "disclosure", "expiry"] as const)(
    "reports a changed %s as a conflict when the canonical writer refuses it",
    async (field) => {
      const h = await harness();
      await h.service.poll();
      h.resolve.mockImplementationOnce(async () => {
        if (field === "review")
          h.pending.review = {
            title: "Changed fictional request",
            text: "Review the new fictional proposal.",
          };
        if (field === "disclosure")
          h.pending.disclosure = { candidateAnswer: "Changed fictional answer." };
        if (field === "expiry") h.pending.expiresAt = h.pending.expiresAt! + 60_000;
        throw new Error("Canonical proposal changed.");
      });
      await expect(h.service.decide(h.configured.bearerToken, h.callback())).rejects.toMatchObject({
        status: 409,
      });
      expect(h.pending.status).toBe("pending");
      expect(h.resolve).toHaveBeenCalledTimes(1);
    },
  );

  it("preserves operational failures when the canonical proposal remains identical", async () => {
    const h = await harness();
    await h.service.poll();
    const failure = new Error("Fictional writer unavailable.");
    h.resolve.mockRejectedValueOnce(failure);
    await expect(h.service.decide(h.configured.bearerToken, h.callback())).rejects.toBe(failure);
    expect(h.pending.status).toBe("pending");
  });

  it("reports an unavailable proposal when it disappears before a refused canonical write", async () => {
    const h = await harness({ kind: "watch-instructions", removeAfterResolve: true });
    await h.service.poll();
    h.resolve.mockImplementationOnce(async () => {
      h.pending.status = "denied";
      throw new Error("The pending change was removed by another decision.");
    });
    await expect(h.service.decide(h.configured.bearerToken, h.callback())).rejects.toMatchObject({
      status: 410,
    });
    expect(h.resolve).toHaveBeenCalledTimes(1);
  });

  it("reports expiry when the writer expires the proposal instead of authorizing it", async () => {
    const h = await harness();
    await h.service.poll();
    h.resolve.mockImplementationOnce(async () => {
      h.pending.status = "expired";
    });
    await expect(h.service.decide(h.configured.bearerToken, h.callback())).rejects.toMatchObject({
      status: 410,
    });
  });

  it("preserves a contrary app decision returned by an idempotent canonical resolver", async () => {
    const h = await harness();
    await h.service.poll();
    h.resolve.mockImplementationOnce(async () => {
      h.pending.status = "denied";
    });
    await expect(h.service.decide(h.configured.bearerToken, h.callback())).resolves.toMatchObject({
      status: "already_resolved",
    });
  });

  it("requires both the bearer and a valid decision HTTP signature when configured", async () => {
    const h = await harness({ signed: true });
    await h.service.poll();
    const callback = h.callback();
    const context = h.context(callback);
    await expect(h.service.decide("wrong", callback, context)).rejects.toMatchObject({
      status: 401,
    });
    await expect(h.service.decide(h.configured.bearerToken, callback)).rejects.toMatchObject({
      status: 401,
    });
    await expect(
      h.service.decide(h.configured.bearerToken, { ...callback, decision: "deny" }, context),
    ).rejects.toMatchObject({ status: 401 });
    const invalid = { ...context, headers: new Headers(context.headers) };
    invalid.headers.set("signature", "invalid");
    await expect(
      h.service.decide(h.configured.bearerToken, callback, invalid),
    ).rejects.toMatchObject({ status: 401 });
    expect(h.resolve).not.toHaveBeenCalled();
    await expect(
      h.service.decide(h.configured.bearerToken, callback, context),
    ).resolves.toMatchObject({ status: "resolved" });
  });

  it("proves recipient key possession before sending any sensitive event", async () => {
    const h = await harness({ signed: true });
    h.send.mockImplementationOnce(async () => Response.json({ signature: "invalid" }));
    await h.service.poll();
    expect(h.events).toEqual([]);
    expect(h.send).toHaveBeenCalledTimes(1);
    const challenge = JSON.parse(h.send.mock.calls[0]![1]!.body as string);
    expect(challenge).toMatchObject({ version: 1, type: "approval-hook.challenge" });
    expect(challenge).not.toHaveProperty("approvalId");
    expect(challenge).not.toHaveProperty("disclosureDigest");
    expect(challenge).not.toHaveProperty("disclosure");
    h.advance(5_000);
    await h.service.poll();
    expect(h.events).toHaveLength(1);
    expect(h.send).toHaveBeenCalledTimes(3);
    expect(JSON.parse(h.send.mock.calls[1]![1]!.body as string).type).toBe(
      "approval-hook.challenge",
    );
    expect(JSON.parse(h.send.mock.calls[2]![1]!.body as string).type).toBe("approval.pending");
  });

  it("stops disclosure if the credential rotates while recipient proof is in flight", async () => {
    const h = await harness({ signed: true });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = h.send.getMockImplementation()!;
    h.send.mockImplementationOnce(async (...args) => {
      const response = await original(...args);
      await gate;
      return response;
    });
    const poll = h.service.poll();
    await vi.waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
    await h.service.rotate();
    release();
    await poll;
    expect(h.events).toEqual([]);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send.mock.calls[0]![1]!.signal!.aborted).toBe(true);
  });

  it("stops disclosure if an app decision resolves the proposal during recipient proof", async () => {
    const h = await harness({ signed: true });
    const original = h.send.getMockImplementation()!;
    h.send.mockImplementationOnce(async (...args) => {
      const response = await original(...args);
      h.pending.status = "denied";
      return response;
    });
    await h.service.poll();
    expect(h.events).toEqual([]);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("rejects a missing recipient proof without sending a proposal", async () => {
    const h = await harness({ signed: true });
    h.send.mockImplementationOnce(async () => new Response(null, { status: 204 }));
    await h.service.poll();
    expect(h.events).toEqual([]);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("binds callbacks to the exact proposal, receipt, expiry, and freshness", async () => {
    const h = await harness();
    await h.service.poll();
    const body = h.callback();
    await expect(
      h.service.decide(h.configured.bearerToken, { ...body, expiresAt: body.expiresAt! + 1 }),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      h.service.decide(h.configured.bearerToken, { ...body, approvalId: "another-approval" }),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      h.service.decide(h.configured.bearerToken, { ...body, timestamp: body.timestamp - 300_001 }),
    ).rejects.toMatchObject({ status: 401 });
    h.pending.disclosure = { candidateAnswer: "Another fictional disclosure." };
    await expect(h.service.decide(h.configured.bearerToken, body)).rejects.toMatchObject({
      status: 409,
    });
    h.advance(600_001);
    await expect(
      h.service.decide(h.configured.bearerToken, { ...body, timestamp: body.timestamp + 600_001 }),
    ).rejects.toMatchObject({ status: 410 });
    expect(h.resolve).not.toHaveBeenCalled();
  });

  it("rotates credentials and receipts without retaining the old authority", async () => {
    const h = await harness();
    await h.service.poll();
    const oldBody = h.callback();
    const rotated = await h.service.rotate();
    await expect(h.service.decide(h.configured.bearerToken, oldBody)).rejects.toMatchObject({
      status: 401,
    });
    await expect(h.service.decide(rotated.bearerToken, oldBody)).rejects.toMatchObject({
      status: 401,
    });
    await h.service.poll();
    expect(h.events).toHaveLength(2);
    await expect(h.service.decide(rotated.bearerToken, h.callback())).resolves.toMatchObject({
      status: "resolved",
    });
  });

  it("finishes admitted decisions before revocation returns, then refuses the old credential", async () => {
    const h = await harness();
    await h.service.poll();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.resolve.mockImplementationOnce(async () => {
      await gate;
      h.pending.status = "approved";
    });
    const body = h.callback();
    const decision = h.service.decide(h.configured.bearerToken, body);
    await vi.waitFor(() => expect(h.resolve).toHaveBeenCalledTimes(1));
    // Invalid credentials never queue behind a legitimate decision's writer wait.
    await expect(h.service.decide("invalid-credential", body)).rejects.toMatchObject({
      status: 401,
    });
    let revoked = false;
    const revoke = h.service.revoke().then(() => {
      revoked = true;
    });
    await Promise.resolve();
    expect(revoked).toBe(false);
    release();
    await decision;
    await revoke;
    expect(h.pending.status).toBe("approved");
    await expect(h.service.decide(h.configured.bearerToken, body)).rejects.toMatchObject({
      status: 401,
    });
  });

  it("does not starve later proposals behind slow failed deliveries", async () => {
    const h = await harness();
    let now = 1_000_000;
    const pending = Array.from({ length: 40 }, (_, index): ApprovalHookPending => ({
      ...h.pending,
      id: `approval-${index}`,
      expiresAt: now + 10_000_000,
    }));
    const seen = new Set<string>();
    const service = new ApprovalHookService({
      configDir: h.configDir,
      now: () => now,
      adapters: [
        {
          kind: "answer",
          list: () => pending,
          get: (id) => pending.find((item) => item.id === id) ?? null,
          resolve: async () => undefined,
        },
      ],
      fetch: async (_url, init) => {
        seen.add((JSON.parse(init!.body as string) as ApprovalHookEvent).approvalId);
        now += 10_000;
        throw new Error("Unreachable recipient");
      },
    });
    await service.load();
    await service.poll();
    expect(seen.size).toBe(32);
    await service.poll();
    expect(seen.size).toBe(40);
  });

  it("retries failed delivery with backoff while leaving the approval pending", async () => {
    const h = await harness({ fail: true });
    await h.service.poll();
    await h.service.poll();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.pending.status).toBe("pending");
    h.advance(5_000);
    await h.service.poll();
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.resolve).not.toHaveBeenCalled();
  });

  describe("an approval that stopped waiting", () => {
    it.each(["approved", "denied", "expired"] as const)(
      "is named with its outcome, %s, and nothing it was about",
      async (status) => {
        const h = await harness({ signed: true });
        await h.service.poll();
        expect(h.settled).toEqual([]);
        h.pending.status = status;
        await h.service.poll();
        const { kind, approvalId, disclosureDigest, receipt } = h.events[0]!;
        expect(h.settled).toEqual([
          {
            version: 1,
            type: "approval.settled",
            kind,
            approvalId,
            disclosureDigest,
            receipt,
            status,
          },
        ]);
        const sent = h.send.mock.calls.at(-1)![1]!;
        expect(String(sent.body)).not.toContain("fictional");
        expect(new Headers(sent.headers).get("Signature-Input")).toContain(
          'tag="omnesis-approval-event"',
        );
        await h.service.poll();
        expect(h.settled).toHaveLength(1);
      },
    );

    it("expires at its deadline, before the record says so", async () => {
      const h = await harness();
      await h.service.poll();
      h.advance(600_001);
      await h.service.poll();
      expect(h.settled).toMatchObject([{ status: "expired" }]);
    });

    it("is closed when its record is gone", async () => {
      const h = await harness({ removeAfterResolve: true });
      await h.service.poll();
      h.pending.status = "denied";
      await h.service.poll();
      expect(h.settled).toMatchObject([{ status: "closed" }]);
    });

    it("is replaced when the request changed, which is delivered again", async () => {
      const h = await harness();
      await h.service.poll();
      h.pending.disclosure = { candidateAnswer: "Another fictional disclosure." };
      await h.service.poll();
      expect(h.events).toHaveLength(2);
      expect(h.settled).toMatchObject([
        { status: "replaced", disclosureDigest: h.events[0]!.disclosureDigest },
      ]);
    });

    it("is not announced to a service that never received it", async () => {
      const h = await harness({ fail: true });
      await h.service.poll();
      h.pending.status = "approved";
      await h.service.poll();
      expect(h.settled).toEqual([]);
    });

    it("is announced once to a service that refuses event types it does not know", async () => {
      const h = await harness();
      h.answerSettledWith(400);
      await h.service.poll();
      h.pending.status = "approved";
      await h.service.poll();
      h.advance(60_000);
      await h.service.poll();
      expect(h.settled).toHaveLength(1);
    });

    it("is retried a few times while the service is unreachable, then left", async () => {
      const h = await harness();
      h.answerSettledWith(null);
      await h.service.poll();
      h.pending.status = "approved";
      for (let i = 0; i < 12; i += 1) {
        await h.service.poll();
        h.advance(300_000);
      }
      expect(h.settled).toHaveLength(5);
    });

    it("is not announced under a credential that replaced the one it was sent with", async () => {
      const h = await harness();
      await h.service.poll();
      await h.service.rotate();
      h.pending.status = "approved";
      await h.service.poll();
      expect(h.settled).toEqual([]);
    });
  });

  it("redelivers pending approvals after restart", async () => {
    const h = await harness();
    await h.service.poll();
    const restarted = new ApprovalHookService({
      configDir: h.configDir,
      adapters: [
        { kind: "answer", list: () => [h.pending], get: () => h.pending, resolve: h.resolve },
      ],
      fetch: h.send,
    });
    await restarted.load();
    // Use the test's future-independent deadline for the restarted clock.
    h.pending.expiresAt = Date.now() + 60_000;
    await restarted.poll();
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it("rejects insecure destinations and unsupported signing keys", async () => {
    const h = await harness();
    for (const url of [
      "http://approvals.example.com",
      "https://user:password@example.com",
      "https://example.com/#fragment",
    ]) {
      await expect(
        Promise.resolve().then(() => h.service.configure({ url })),
      ).rejects.toMatchObject({ status: 400 });
    }
    await expect(
      Promise.resolve().then(() =>
        h.service.configure({ url: "https://example.com", publicKey: "bad-key" }),
      ),
    ).rejects.toMatchObject({ status: 400 });
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    await expect(
      Promise.resolve().then(() =>
        h.service.configure({
          url: "https://example.com",
          publicKey: publicKey.export({ format: "pem", type: "spki" }).toString(),
        }),
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});
