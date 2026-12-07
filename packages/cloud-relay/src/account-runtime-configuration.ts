// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { dirname, join } from "node:path";
import { stat } from "node:fs/promises";
import { z } from "zod";
import { loadAccountEnrollmentAuthority } from "./account-authority-key.js";
import { AppAssociations } from "./app-associations.js";
import { readPrivateJson } from "./google-credentials.js";
import { bindingOrigin } from "./gateway-binding.js";
import { signupPolicySchema, type FlagshipSignupFlag } from "./signup-policy.js";
import { configuredConnectShortUrl } from "./connect-short-url.js";
import { InviteVerifier } from "./invites.js";
import type { AccountSignInConfiguration } from "./account-services.js";
import type { IdentityProvider } from "./identity.js";

/** Settings an older relay read, which now must not quietly stop applying. */
const RETIRED_SIGNUP_SETTINGS = [
  "OMNESIS_CLOUD_RELAY_SIGNUP_ALLOWLIST_FILE",
  "OMNESIS_CLOUD_RELAY_SIGNUP_GOOGLE_GROUP",
  "OMNESIS_CLOUD_RELAY_SIGNUP_GOOGLE_GROUP_CREDENTIALS_FILE",
  "OMNESIS_CLOUD_RELAY_SIGNUP_GOOGLE_GROUP_JOIN_URL",
] as const;

/** Account coordination keeps its signing key independent from the routing session root. */
export async function accountRuntimeConfiguration(options: {
  env: NodeJS.ProcessEnv;
  origin?: string;
  database: string;
  nativeGoogleIdentity?: IdentityProvider;
}): Promise<AccountSignInConfiguration | undefined> {
  const retiredPolicy = options.env.OMNESIS_CLOUD_RELAY_SIGNUP_POLICY?.trim();
  if (retiredPolicy === "allowlist" || retiredPolicy === "invitation")
    throw new Error(
      `OMNESIS_CLOUD_RELAY_SIGNUP_POLICY=${retiredPolicy} is no longer supported: use invite (with OMNESIS_CLOUD_RELAY_INVITE_KEYS), closed or open`,
    );
  // Legacy routes link Google accounts that later become Omnesis accounts without an invite, and
  // a sign-up flag can make the policy invite-only at any time.
  if (
    options.env.OMNESIS_CLOUD_RELAY_LEGACY_ROUTES === "1" &&
    (options.env.OMNESIS_CLOUD_RELAY_SIGNUP_POLICY?.trim() === "invite" ||
      options.env.OMNESIS_CLOUD_RELAY_SIGNUP_FLAGSHIP_FILE !== undefined ||
      (options.env.OMNESIS_CLOUD_RELAY_SIGNUP_POLICY === undefined &&
        options.env.OMNESIS_CLOUD_RELAY_INVITE_KEYS !== undefined))
  )
    throw new Error(
      "The invite signup policy and a sign-up flag cannot be combined with OMNESIS_CLOUD_RELAY_LEGACY_ROUTES=1",
    );
  for (const name of RETIRED_SIGNUP_SETTINGS)
    if (options.env[name] !== undefined)
      throw new Error(
        `${name} is no longer supported: new accounts need an invite. Remove it and set OMNESIS_CLOUD_RELAY_INVITE_KEYS`,
      );
  // A routing-only relay does not need an account authority or a browser origin.
  if (options.origin === undefined) {
    if (
      options.env.OMNESIS_CLOUD_RELAY_ACCOUNT_KEY_FILE !== undefined ||
      options.env.OMNESIS_CLOUD_RELAY_APP_ASSOCIATIONS_FILE !== undefined ||
      options.env.OMNESIS_CLOUD_RELAY_SIGNUP_POLICY !== undefined ||
      options.env.OMNESIS_CLOUD_RELAY_INVITE_KEYS !== undefined ||
      options.env.OMNESIS_CLOUD_RELAY_SIGNUP_FLAGSHIP_FILE !== undefined ||
      options.env.OMNESIS_CLOUD_RELAY_CONNECT_SHORT_URL !== undefined
    )
      throw new Error("Account sign-in requires the relay's public HTTPS origin");
    return undefined;
  }
  const origin = bindingOrigin(options.origin).origin;
  const paths = z
    .object({
      OMNESIS_CLOUD_RELAY_ACCOUNT_KEY_FILE: z.string().trim().min(1).optional(),
      OMNESIS_CLOUD_RELAY_APP_ASSOCIATIONS_FILE: z.string().trim().min(1).optional(),
      OMNESIS_CLOUD_RELAY_SIGNUP_POLICY: signupPolicySchema.optional(),
      OMNESIS_CLOUD_RELAY_INVITE_KEYS: z.string().trim().min(1).optional(),
      OMNESIS_CLOUD_RELAY_SIGNUP_FLAGSHIP_FILE: z.string().trim().min(1).optional(),
    })
    .parse(options.env);
  const inviteKeys = paths.OMNESIS_CLOUD_RELAY_INVITE_KEYS?.split(",").map((key) => key.trim());
  // Invite keys alone make the relay invite-only. With a flag, this is the policy until the relay
  // first reads the flag. A relay that sets none of these chooses no policy: public sign-up stays
  // shut and only gateways its operator registered create accounts.
  const policy = paths.OMNESIS_CLOUD_RELAY_SIGNUP_POLICY ?? (inviteKeys ? "invite" : "closed");
  const chosen =
    paths.OMNESIS_CLOUD_RELAY_SIGNUP_POLICY !== undefined ||
    inviteKeys !== undefined ||
    paths.OMNESIS_CLOUD_RELAY_SIGNUP_FLAGSHIP_FILE !== undefined;
  const flag = paths.OMNESIS_CLOUD_RELAY_SIGNUP_FLAGSHIP_FILE
    ? await signupFlag(paths.OMNESIS_CLOUD_RELAY_SIGNUP_FLAGSHIP_FILE)
    : undefined;
  // The flag may turn invite-only at any moment, so the keys that check invites must be there.
  if ((policy === "invite" || flag) && !inviteKeys)
    throw new Error(
      flag
        ? "A sign-up flag requires OMNESIS_CLOUD_RELAY_INVITE_KEYS"
        : "The invite signup policy requires OMNESIS_CLOUD_RELAY_INVITE_KEYS",
    );
  let invites: InviteVerifier | undefined;
  if (inviteKeys)
    try {
      invites = new InviteVerifier(origin, inviteKeys);
    } catch {
      throw new Error(
        "OMNESIS_CLOUD_RELAY_INVITE_KEYS must list one to eight base64url Ed25519 public keys, separated by commas",
      );
    }
  const connectShortUrl = configuredConnectShortUrl(
    options.env.OMNESIS_CLOUD_RELAY_CONNECT_SHORT_URL,
  );
  const associations = paths.OMNESIS_CLOUD_RELAY_APP_ASSOCIATIONS_FILE
    ? new AppAssociations(await readPrivateJson(paths.OMNESIS_CLOUD_RELAY_APP_ASSOCIATIONS_FILE))
    : undefined;
  const enrollmentAuthority = await loadAccountEnrollmentAuthority(
    origin,
    paths.OMNESIS_CLOUD_RELAY_ACCOUNT_KEY_FILE ??
      join(dirname(options.database), "account-authority.pem"),
  );
  return {
    associations,
    enrollmentAuthority,
    nativeGoogleIdentity: options.nativeGoogleIdentity,
    ...(connectShortUrl ? { connectShortUrl } : {}),
    ...(chosen
      ? { signup: { policy, ...(invites ? { invites } : {}), ...(flag ? { flag } : {}) } }
      : {}),
  };
}

const flagshipFile = z
  .object({
    accountId: z.string().regex(/^[a-f0-9]{32}$/),
    appId: z.string().uuid(),
    token: z.string().min(1).max(4096),
    flagKey: z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,64}$/)
      .default("signup-policy"),
    /** For tests only: a stand-in for Cloudflare's API, on loopback unless it is HTTPS. */
    apiBase: z.string().url().optional(),
  })
  .strict();

/** The Cloudflare Flagship flag that decides the sign-up policy, from a private JSON file. */
async function signupFlag(path: string): Promise<FlagshipSignupFlag> {
  // It holds an API token, so no one but the relay's user may read it.
  if (process.platform !== "win32" && ((await stat(path)).mode & 0o077) !== 0)
    throw new Error("OMNESIS_CLOUD_RELAY_SIGNUP_FLAGSHIP_FILE must be private (mode 600)");
  const parsed = flagshipFile.safeParse(await readPrivateJson(path));
  if (!parsed.success)
    throw new Error(
      "OMNESIS_CLOUD_RELAY_SIGNUP_FLAGSHIP_FILE must hold accountId (32 lowercase hex), appId (a UUID) and token, and may name flagKey",
    );
  const { apiBase, ...flag } = parsed.data;
  if (apiBase !== undefined) {
    const url = new URL(apiBase);
    if (
      url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))
    )
      throw new Error("A sign-up flag's apiBase must be HTTPS or on loopback");
    return { ...flag, apiBase: apiBase.replace(/\/+$/, "") };
  }
  return flag;
}
