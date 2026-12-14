// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomBytes } from "node:crypto";
import Database from "better-sqlite3";
import { generateKeyPair, SignJWT } from "jose";
import { expect, test, vi } from "vitest";
import { testAccountAdmission } from "../test/account-admission.js";
import { AccountAuthentication } from "./account-authentication.js";
import { NoAccount } from "./account-admission.js";
import {
  accountId,
  appleIdentityProvider,
  officialAppleClients,
  RelaySessions,
} from "./identity.js";
import { NativeAccountAuthentication } from "./native-account-authentication.js";
import { OmnesisAccounts } from "./omnesis-accounts.js";
import { Passkeys } from "./passkeys.js";

const origin = "https://relay.example.test";
const issuer = "https://appleid.apple.com";
const identity = () => ({
  issuer,
  subject: "fictional-subject",
  expiresAt: Math.floor(Date.now() / 1000) + 600,
});
test("Apple verifies issuer, audience, lifetime and operation nonce without requesting profile claims", async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const verifier = appleIdentityProvider(officialAppleClients.web, async () => publicKey);
  const sign = (fields: Record<string, unknown> = {}) =>
    new SignJWT({
      iss: issuer,
      aud: officialAppleClients.web,
      sub: "fictional-subject",
      nonce: "bound",
      exp: identity().expiresAt,
      ...fields,
    })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuedAt()
      .sign(privateKey);
  const token = await sign();
  expect(await verifier.verify(token, "bound")).toEqual({
    ...identity(),
    expiresAt: expect.any(Number),
  });
  await expect(
    verifier.verify(token, "bound", { at: identity().expiresAt + 60 }),
  ).rejects.toThrow();
  await expect(verifier.verify(token)).rejects.toThrow();
  await expect(verifier.verify(token, "different")).rejects.toThrow();
  for (const fields of [
    { iss: origin },
    { aud: officialAppleClients.ios },
    { aud: [officialAppleClients.web, "another"] },
    { exp: 1 },
    { nonce: null },
  ]) {
    await expect(verifier.verify(await sign(fields), "bound")).rejects.toThrow();
  }
});
function fixture() {
  const db = new Database(":memory:");
  const accounts = new OmnesisAccounts(db),
    sessions = new RelaySessions(randomBytes(32));
  const google = { verify: async () => ({ ...identity(), issuer: "https://accounts.google.com" }) };
  const apple = { verify: vi.fn(async () => identity()) };
  const legacy = vi.fn();
  const auth = new AccountAuthentication(
    origin,
    accounts,
    sessions,
    google,
    undefined,
    legacy,
    apple,
  );
  return { db, accounts, sessions, apple, auth, legacy };
}
test("matching subjects stay separate until an authenticated owner explicitly links Apple", async () => {
  const { db, auth, accounts, legacy } = fixture();
  try {
    const first = await auth.googleSignIn("google", "nonce", undefined, testAccountAdmission());
    await expect(auth.appleSignIn("apple", "nonce")).rejects.toBeInstanceOf(NoAccount);
    expect(legacy).not.toHaveBeenCalled();
    const linked = await auth.appleSignIn("apple", "nonce", first.token);
    expect((await auth.authenticate(linked.token)).method).toBe("apple");
    expect((await auth.appleSignIn("apple", "nonce")).accountId).toBe(first.accountId);
    expect(accounts.federatedDigests(first.accountId, "apple")).toEqual([accountId(identity())]);
    accounts.unlinkFederated(first.accountId, "apple", accountId(identity()), ["apple", "google"]);
    await expect(auth.appleSignIn("apple", "nonce")).rejects.toBeInstanceOf(NoAccount);
  } finally {
    db.close();
  }
});
test("linking rechecks the session after verification and refuses a credential owned elsewhere", async () => {
  const { db, auth, apple } = fixture();
  try {
    const first = await auth.googleSignIn("google", "nonce", undefined, testAccountAdmission());
    apple.verify.mockImplementationOnce(async () => {
      await auth.logout(first.token);
      return identity();
    });
    await expect(auth.appleSignIn("apple", "nonce", first.token)).rejects.toMatchObject({
      status: 401,
    });
    const created = await auth.appleSignIn("apple", "nonce", undefined, testAccountAdmission());
    expect(created.accountId).not.toBe(first.accountId);
    const again = await auth.googleSignIn("google", "nonce");
    await expect(auth.appleSignIn("apple", "nonce", again.token)).rejects.toMatchObject({
      status: 409,
    });
  } finally {
    db.close();
  }
});
test("native Apple authorizes one discovery for the initiating device only", async () => {
  const { db, auth, accounts, sessions, apple } = fixture();
  const passkeys = new Passkeys(accounts, { origin });
  const native = new NativeAccountAuthentication({
    origin,
    accounts,
    sessions,
    passkeys,
    googleAuthentication: auth,
  });
  try {
    const { accountId } = await auth.appleSignIn(
      "apple",
      "nonce",
      undefined,
      testAccountAdmission(),
    );
    const verifier = randomBytes(32).toString("base64url"),
      nonce = randomBytes(32).toString("base64url");
    const op = native.start({
      kind: "ios",
      nonce,
      challenge: createHash("sha256").update(verifier).digest("base64url"),
    });
    const complete = () => native.apple(op.operationId, op.ticket, verifier, "native");
    const result = await complete();
    expect(apple.verify).toHaveBeenLastCalledWith("native", op.googleNonce);
    expect(await native.authenticate(result.discoveryToken)).toMatchObject({ accountId, nonce });
    await expect(auth.authenticate(result.discoveryToken)).rejects.toThrow();
    await expect(complete()).rejects.toThrow();
  } finally {
    native.close();
    passkeys.close();
    db.close();
  }
});

test("Apple fails closed without configuration or with a Google issuer", async () => {
  const { db, accounts, sessions, apple, auth } = fixture();
  try {
    await expect(
      new AccountAuthentication(origin, accounts, sessions).appleSignIn("token", "nonce"),
    ).rejects.toMatchObject({ status: 503 });
    apple.verify.mockResolvedValueOnce({ ...identity(), issuer: "https://accounts.google.com" });
    await expect(auth.appleSignIn("token", "nonce")).rejects.toMatchObject({ status: 400 });
  } finally {
    db.close();
  }
});
