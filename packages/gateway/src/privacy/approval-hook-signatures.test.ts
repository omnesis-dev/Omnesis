// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, createHmac, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  verifyApprovalHookDecision,
  verifyApprovalHookRecipient,
  signApprovalHookEvent,
} from "./approval-hook-signatures.js";

const keys = generateKeyPairSync("ed25519");
const publicKey = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
const now = 1_800_000_000_000;
const challenge = "fictional-recipient-challenge";
const receipt = "b".repeat(64);
const hookUrl = "https://approvals.example.org/hook?channel=fictional";
const callbackUrl = "https://gateway.example.org/privacy/approval-hook/decisions";
const body = '{"decision":"approve","approvalId":"fictional-approval","note":"Résumé"}';

// Independent RFC 9421 signature bases: each line is serialized explicitly
// according to section 2.5, including response request components (section 2.4).
const recipientParameters =
  '("@status" "@method";req "@target-uri";req);created=1800000000;expires=1800000060;nonce="fictional-recipient-challenge";alg="ed25519";tag="omnesis-approval-recipient"';
const recipientBase =
  '"@status": 204\n' +
  '"@method";req: POST\n' +
  '"@target-uri";req: https://approvals.example.org/hook?channel=fictional\n' +
  `"@signature-params": ${recipientParameters}`;
const contentDigest = `sha-256=:${createHash("sha256").update(body).digest("base64")}:`;
const decisionParameters = `("@method" "@target-uri" "content-digest");created=1800000000;expires=1800000300;nonce="${receipt}";alg="ed25519";tag="omnesis-approval-decision"`;
const decisionBase =
  '"@method": POST\n' +
  '"@target-uri": https://gateway.example.org/privacy/approval-hook/decisions\n' +
  `"content-digest": ${contentDigest}\n` +
  `"@signature-params": ${decisionParameters}`;

function headersFor(base: string, parameters: string): Headers {
  return new Headers({
    "Signature-Input": `omnesis=${parameters}`,
    Signature: `omnesis=:${sign(null, Buffer.from(base), keys.privateKey).toString("base64")}:`,
  });
}
function recipient(
  response = new Response(null, {
    status: 204,
    headers: headersFor(recipientBase, recipientParameters),
  }),
) {
  return { publicKey, url: hookUrl, challenge, response, now };
}
function decision() {
  const headers = headersFor(decisionBase, decisionParameters);
  headers.set("Content-Digest", contentDigest);
  return { publicKey, method: "POST", url: callbackUrl, body, headers, now, receipt };
}

describe("approval hook RFC 9421 profile", () => {
  it("verifies an independent response signature base with request component parameters", () => {
    expect(verifyApprovalHookRecipient(recipient())).toBe(true);
  });

  it("binds recipient proof to its challenge, exact URI and response status", () => {
    expect(verifyApprovalHookRecipient({ ...recipient(), challenge: "another-challenge" })).toBe(
      false,
    );
    expect(verifyApprovalHookRecipient({ ...recipient(), url: hookUrl + "-other" })).toBe(false);
    expect(
      verifyApprovalHookRecipient(
        recipient(
          new Response(null, {
            status: 200,
            headers: headersFor(recipientBase, recipientParameters),
          }),
        ),
      ),
    ).toBe(false);
    expect(
      verifyApprovalHookRecipient(
        recipient(
          new Response(null, {
            status: 503,
            headers: headersFor(recipientBase, recipientParameters),
          }),
        ),
      ),
    ).toBe(false);
  });

  it("normalizes effective HTTPS target URIs and refuses unsafe targets", () => {
    expect(
      verifyApprovalHookRecipient({
        ...recipient(),
        url: "https://APPROVALS.example.org:443/hook?channel=fictional",
      }),
    ).toBe(true);
    expect(
      verifyApprovalHookRecipient({ ...recipient(), url: hookUrl.replace("https:", "http:") }),
    ).toBe(false);
    expect(
      verifyApprovalHookRecipient({ ...recipient(), url: "https://name:secret@example.org/hook" }),
    ).toBe(false);
    expect(verifyApprovalHookRecipient({ ...recipient(), url: hookUrl + "#fragment" })).toBe(false);
  });

  it("verifies an independent request signature base and exact UTF-8 content digest", () => {
    expect(verifyApprovalHookDecision(decision())).toBe(true);
    expect(verifyApprovalHookDecision({ ...decision(), body: body + " " })).toBe(false);
    expect(
      verifyApprovalHookDecision({ ...decision(), body: body.replace("approve", "deny") }),
    ).toBe(false);
  });

  it("binds decisions to the method, gateway URI and approval receipt", () => {
    expect(verifyApprovalHookDecision({ ...decision(), method: "GET" })).toBe(false);
    expect(
      verifyApprovalHookDecision({
        ...decision(),
        url: callbackUrl.replace("gateway.", "another."),
      }),
    ).toBe(false);
    expect(
      verifyApprovalHookDecision({ ...decision(), url: callbackUrl + "?audience=other" }),
    ).toBe(false);
    expect(verifyApprovalHookDecision({ ...decision(), receipt: "c".repeat(64) })).toBe(false);
  });

  it("requires every signature and digest header, rejecting malformed or duplicate values", () => {
    for (const name of ["signature", "signature-input", "content-digest"]) {
      const value = decision();
      value.headers.delete(name);
      expect(verifyApprovalHookDecision(value)).toBe(false);
      const duplicate = decision();
      duplicate.headers.append(name, duplicate.headers.get(name)!);
      expect(verifyApprovalHookDecision(duplicate)).toBe(false);
    }
    for (const malformed of [
      "omnesis=:not-base64:",
      "omnesis=:" + "A".repeat(88) + ":",
      "x".repeat(10_000),
    ]) {
      const value = decision();
      value.headers.set("signature", malformed);
      expect(verifyApprovalHookDecision(value)).toBe(false);
    }
    const malformedDigest = decision();
    malformedDigest.headers.set("content-digest", "sha-256=:invalid:");
    expect(verifyApprovalHookDecision(malformedDigest)).toBe(false);
  });

  it("enforces profile, algorithm and signed parameter ordering", () => {
    for (const [before, after] of [
      ['alg="ed25519"', 'alg="rsa-pss-sha512"'],
      ['tag="omnesis-approval-decision"', 'tag="omnesis-approval-recipient"'],
      ['"@target-uri" "content-digest"', '"content-digest" "@target-uri"'],
      [";created=1800000000", ";created=01800000000"],
      [";created=1800000000", ";created=9999999999999999"],
      ["omnesis=", "other="],
    ]) {
      const value = decision();
      value.headers.set(
        "signature-input",
        value.headers.get("signature-input")!.replace(before!, after!),
      );
      expect(verifyApprovalHookDecision(value)).toBe(false);
    }
  });

  it("rejects expired signatures, excessive lifetimes and future-created signatures", () => {
    expect(verifyApprovalHookRecipient({ ...recipient(), now: now + 60_000 })).toBe(false);
    expect(verifyApprovalHookDecision({ ...decision(), now: now + 300_000 })).toBe(false);
    expect(verifyApprovalHookDecision({ ...decision(), now: now - 31_000 })).toBe(false);
    const extended = decision();
    const parameters = decisionParameters.replace("expires=1800000300", "expires=1800000301");
    extended.headers = headersFor(decisionBase.replace(decisionParameters, parameters), parameters);
    extended.headers.set("content-digest", contentDigest);
    expect(verifyApprovalHookDecision(extended)).toBe(false);
    for (const invalidNow of [NaN, Infinity, -1, 1.5]) {
      expect(verifyApprovalHookDecision({ ...decision(), now: invalidNow })).toBe(false);
    }
  });

  it("refuses wrong keys and malformed keys without throwing", () => {
    const otherKey = generateKeyPairSync("ed25519")
      .publicKey.export({ type: "spki", format: "pem" })
      .toString();
    expect(verifyApprovalHookRecipient({ ...recipient(), publicKey: otherKey })).toBe(false);
    expect(verifyApprovalHookDecision({ ...decision(), publicKey: otherKey })).toBe(false);
    expect(verifyApprovalHookRecipient({ ...recipient(), publicKey: "invalid" })).toBe(false);
    expect(
      verifyApprovalHookDecision({ ...decision(), publicKey: "invalid", url: "invalid" }),
    ).toBe(false);
  });
});

describe("outbound approval event authentication", () => {
  const bearer = "fictional-hook-credential";
  const tokenHash = createHash("sha256").update(bearer, "utf8").digest("hex");
  const eventBody =
    '{"version":1,"kind":"future-private-review","review":{"title":"Résumé","text":"Fictional notes."}}';

  it("uses a standard HTTP HMAC signature over the exact UTF-8 body and destination", () => {
    const headers = signApprovalHookEvent({
      tokenHash,
      url: hookUrl,
      body: eventBody,
      receipt,
      now,
      expiresAt: null,
    });
    const digest = `sha-256=:${createHash("sha256").update(eventBody, "utf8").digest("base64")}:`;
    const params = `("@method" "@target-uri" "content-digest");created=1800000000;expires=1800000300;nonce="${receipt}";alg="hmac-sha256";tag="omnesis-approval-event"`;
    const base = `"@method": POST\n"@target-uri": ${hookUrl}\n"content-digest": ${digest}\n"@signature-params": ${params}`;
    // The receiver independently derives its event key from its decision bearer.
    const key = createHash("sha256").update(bearer, "utf8").digest();
    const expected = createHmac("sha256", key).update(base, "utf8").digest("base64");
    expect(headers.get("content-digest")).toBe(digest);
    expect(headers.get("signature-input")).toBe(`omnesis=${params}`);
    expect(headers.get("signature")).toBe(`omnesis=:${expected}:`);
    expect(JSON.stringify([...headers])).not.toContain(bearer);
    expect(JSON.stringify([...headers])).not.toContain(tokenHash);
    expect(headers.has("authorization")).toBe(false);
  });

  it("bounds signature freshness by both five minutes and the approval expiry", () => {
    const headers = signApprovalHookEvent({
      tokenHash,
      url: hookUrl,
      body: eventBody,
      receipt,
      now,
      expiresAt: now + 45_999,
    });
    expect(headers.get("signature-input")).toContain(";expires=1800000045;");
    expect(() =>
      signApprovalHookEvent({
        tokenHash,
        url: hookUrl,
        body: eventBody,
        receipt,
        now,
        expiresAt: now,
      }),
    ).toThrow();
    expect(() =>
      signApprovalHookEvent({
        tokenHash: "invalid",
        url: hookUrl,
        body: eventBody,
        receipt,
        now,
        expiresAt: null,
      }),
    ).toThrow();
  });

  it("changes authentication when rotating credentials, modifying content or changing destination", () => {
    const input = { tokenHash, url: hookUrl, body: eventBody, receipt, now, expiresAt: null };
    const old = signApprovalHookEvent(input).get("signature");
    expect(
      signApprovalHookEvent({
        ...input,
        tokenHash: createHash("sha256").update("another-fictional-credential").digest("hex"),
      }).get("signature"),
    ).not.toBe(old);
    expect(signApprovalHookEvent({ ...input, body: eventBody + " " }).get("signature")).not.toBe(
      old,
    );
    expect(
      signApprovalHookEvent({ ...input, url: hookUrl + "&other=destination" }).get("signature"),
    ).not.toBe(old);
  });
});
