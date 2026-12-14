// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { jwtVerify } from "jose";
import { expect, test, vi } from "vitest";
import { appleConfiguration } from "./apple-configuration.js";
import { appleAuthorizationCode } from "./apple-token.js";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const options = {
  teamId: "TESTTEAM01",
  keyId: "TESTKEY001",
  privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  clientId: "test.example.web",
  code: "single+use&code",
};

test("Apple code redemption binds the client secret to its team and Services ID and drops refresh tokens", async () => {
  const transport = vi.fn<typeof fetch>(async () =>
    Response.json({ id_token: "identity", access_token: "unused", refresh_token: "unused" }),
  );
  const redirectUri = "https://relay.example.test/_relay/apple/callback";
  await expect(appleAuthorizationCode({ ...options, fetch: transport, redirectUri })).resolves.toBe(
    "identity",
  );
  expect(transport).toHaveBeenCalledOnce();
  const [url, request] = transport.mock.calls[0]!;
  expect(url).toBe("https://appleid.apple.com/auth/token");
  expect(request).toMatchObject({
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });
  expect(request?.signal).toBeInstanceOf(AbortSignal);
  const params = Object.fromEntries(new URLSearchParams(String(request?.body)));
  expect(params).toEqual({
    grant_type: "authorization_code",
    code: options.code,
    client_id: options.clientId,
    client_secret: expect.any(String),
    redirect_uri: redirectUri,
  });
  const { payload, protectedHeader } = await jwtVerify(params.client_secret!, publicKey, {
    algorithms: ["ES256"],
    audience: "https://appleid.apple.com",
    issuer: options.teamId,
    subject: options.clientId,
  });
  expect(protectedHeader.kid).toBe(options.keyId);
  expect(payload.exp! - payload.iat!).toBe(300);
});

test("Apple token failures expose no provider details and reject oversized or malformed responses", async () => {
  for (const response of [
    Response.json({ id_token: "fake", error: "denied" }),
    Response.json({ error: "invalid_grant" }, { status: 400 }),
    Response.json({ access_token: "secret" }),
    Response.json({ id_token: "fake", extra: "a".repeat(32768) }),
    new Response("secret"),
  ]) {
    await expect(
      appleAuthorizationCode({ ...options, fetch: async () => response }),
    ).rejects.toThrow(/^Apple authorization code exchange failed$/);
  }
  const transport = vi.fn<typeof fetch>();
  await expect(
    appleAuthorizationCode({ ...options, privateKey: "invalid", fetch: transport }),
  ).rejects.toThrow(/^Apple authorization code exchange failed$/);
  expect(transport).not.toHaveBeenCalled();
});

test("only a configured HTTPS relay can enable Apple, and malformed key material stays private", async () => {
  const dir = await mkdtemp(join(tmpdir(), "apple-config-"));
  const path = join(dir, "signing.json");
  const origin = "https://relay.example.test";
  try {
    await expect(appleConfiguration(undefined, origin, false)).resolves.toBeUndefined();
    await writeFile(
      path,
      JSON.stringify({
        teamId: options.teamId,
        keyId: options.keyId,
        privateKey: options.privateKey,
      }),
      { mode: 0o600 },
    );
    await expect(appleConfiguration(path, origin, false)).resolves.toMatchObject({
      clientId: "dev.omnesis.signin",
    });
    await expect(appleConfiguration(path, origin, true)).rejects.toThrow("real identity");
    await expect(appleConfiguration(path, "http://relay.example.test", false)).rejects.toThrow(
      "HTTPS",
    );
    await writeFile(
      path,
      JSON.stringify({ teamId: options.teamId, keyId: options.keyId, privateKey: "invalid" }),
    );
    await expect(appleConfiguration(path, origin, false)).rejects.toThrow(
      /^Invalid Apple sign-in credential file$/,
    );
    if (process.platform !== "win32") {
      await chmod(path, 0o644);
      await expect(appleConfiguration(path, origin, false)).rejects.toThrow("private");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the default transport sends an Apple code without an optional redirect URI", async () => {
  const transport = vi.fn<typeof fetch>(async () => Response.json({ id_token: "identity" }));
  vi.stubGlobal("fetch", transport);
  try {
    await expect(appleAuthorizationCode(options)).resolves.toBe("identity");
    expect(transport).toHaveBeenCalledOnce();
    const [url, request] = transport.mock.calls[0]!;
    expect(url).toBe("https://appleid.apple.com/auth/token");
    expect(new URLSearchParams(String(request?.body)).has("redirect_uri")).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
