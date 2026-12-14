// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createPublicKey, randomBytes } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import {
  atomicWriteFileSync,
  ownedProcessCleanupReceipt,
  serializeSecretFileValue,
} from "@omnesis/core";
import { z } from "zod";
import {
  ManagedAccountBrowser,
  type AccountBrowserPending,
  type AccountBrowserPort,
} from "./account-browser-client.js";
import { bindingOrigin } from "./gateway-binding.js";
import { gatewayKeyAccount } from "./gateway-key-auth.js";
import { readOrCreateGatewayOwnerKey, type registerGatewayKey } from "./gateway-key-client.js";
import { readPrivateJson } from "./google-credentials.js";
import { gatewayCredentialOptions } from "./gateway-secret-storage.js";
import { installationRelayUrl } from "./installation-relay.js";
import {
  accountId,
  appleIdentityProvider,
  officialAppleClients,
  googleIdentityProvider,
  type IdentityProvider,
} from "./identity.js";
import { CloudRelayManagementFailure } from "./management.js";
import { RelayError } from "./tunnels.js";
import { EnrollmentChallenges } from "./enrollment-challenges.js";
import {
  GatewaySignInVerifier,
  confirmedSignInSchema,
  trustedSignInSchema,
  type ConfirmedSignIn,
  type SignInPin,
  type TrustedSignIn,
  type TrustedSignInSource,
  type VerifiedSignIn,
} from "./gateway-sign-in-proof.js";
import {
  googleBrowserTrust,
  OFFICIAL_ANDROID_PASSKEY_ORIGINS,
  type GoogleBrowserTrust,
} from "./google-browser-trust.js";
import { hostedGatewayOrigin } from "./hosted-name.js";
import {
  gatewayPasskeyChallenge,
  gatewayPasskeyPinBinding,
  gatewayPasskeySignInProofSchema,
  signInDigest,
  type GatewayPasskeySignInProof,
  type GatewayPasskeyPurpose,
  type SignInProof,
} from "./device-enrollment.js";
import { GatewayPasskeyCeremonies } from "./gateway-passkey-ceremonies.js";
import type { EnrollmentPolicy, GatewayEnrollment } from "./google-pairing.js";
import type { GatewayBrowserCallbackOrigins } from "./gateway-browser-callback.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const MAX_TRUSTED_SIGN_INS = 32;
const MAX_CONFIRMED_SIGN_INS = 32;
/** An account holds at most 16 sign-ins, so a confirmation countersigns no more than that. */
const MAX_COUNTERSIGNED_SIGN_INS = 16;
/**
 * Sign-ins the owner confirmed on this gateway (`ConfirmedSignIn`). A top-level field on purpose:
 * a version that predates it drops it when it saves, so going back a version fails closed to
 * "nothing confirmed" instead of refusing the whole link, and an entry this version can't read
 * (a later version's) is dropped the same way.
 */
const confirmedSignInsSchema = z
  .array(z.unknown())
  .max(MAX_CONFIRMED_SIGN_INS)
  .default([])
  .transform((entries) =>
    entries.flatMap((entry) => {
      const parsed = confirmedSignInSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    }),
  );
const MAX_DECLINED_PASSKEYS = 256;
const MAX_WITHDRAWN_SIGN_INS = 256;
/** Certificates an incident hold names, and acknowledged ones kept so a restart doesn't raise them again. */
const MAX_INCIDENT_CERTIFICATES = 64;
const bindingSchema = z
  .object({ relayOrigin: z.string().url(), gatewayId: z.string().uuid(), ownerAccountId: digest })
  .strict();
type Binding = z.infer<typeof bindingSchema>;
/**
 * The owner's local choices about sign-ins. Only local owner actions and this gateway's own
 * checks write them; the relay never can. Unlinking or losing the account drops the link and its
 * pins but keeps these, so linking again can't quietly undo them.
 */
const choices = {
  /** Absent means automatic. It belongs to the gateway, so it applies to any account linked next. */
  enrollmentPolicy: z.enum(["automatic", "ask"]).optional(),
  /**
   * Passkey pins the owner removed on this gateway. A vouching sign-in never pins these
   * again; only approving a device with that passkey does.
   */
  declinedPasskeys: z.array(z.string().max(2048)).max(MAX_DECLINED_PASSKEYS).default([]),
  /**
   * Federated pins the owner removed on this gateway. Google and Apple subjects are hashed with
   * their issuer, so they share this persisted list. A passkey's countersignature never pins
   * these again; only approving a device that signed in with that account does.
   */
  declinedGoogle: z.array(digest).max(MAX_DECLINED_PASSKEYS).default([]),
  /**
   * `signInDigest`s of sign-ins the account withdrew: pinned here, or named by a verified
   * countersignature, and then missing from the account's listing. No endorsement or
   * countersignature pins one again, whatever a relay lists later; only approving a device
   * that signed in with it does.
   */
  withdrawnSignIns: z
    .array(z.string().regex(/^[A-Za-z0-9_-]{43}$/))
    .max(MAX_WITHDRAWN_SIGN_INS)
    .default([]),
  /**
   * Set when the certificate monitor sees a certificate for this gateway's name with a key the
   * gateway doesn't hold, as SHA-256 fingerprints of those certificates. Only the owner's
   * acknowledgement on this gateway lifts it, never anything the relay sends.
   */
  incidentHold: z
    .object({
      since: z.number().int().nonnegative(),
      certificates: z.array(digest).min(1).max(MAX_INCIDENT_CERTIFICATES),
    })
    .strict()
    .optional(),
  /** Certificates the owner acknowledged, so the monitor's journal doesn't hold for them again. */
  acknowledgedIncidents: z.array(digest).max(MAX_INCIDENT_CERTIFICATES).optional(),
};
/**
 * Not strict: fields a later version adds are dropped, so going back a version keeps the link.
 * Each pin is still strict, and a value this version can't read refuses the whole record.
 */
const recordSchema = z.discriminatedUnion("linked", [
  z.object({
    version: z.literal(1),
    linked: z.literal(true),
    binding: bindingSchema,
    accountId: digest,
    trustedSignIns: z.array(trustedSignInSchema).max(MAX_TRUSTED_SIGN_INS).default([]),
    confirmedSignIns: confirmedSignInsSchema,
    ...choices,
  }),
  z.object({
    version: z.literal(1),
    linked: z.literal(false),
    pendingUnlink: bindingSchema.optional(),
    /** The account the kept refusals name: only linking that account again restores them. */
    accountId: digest.optional(),
    /**
     * The account is gone and only the owner's choices are left: account mode is off, as on a
     * gateway that never had an account, until the gateway links again.
     */
    dormant: z.literal(true).optional(),
    ...choices,
  }),
]);
type Record = z.infer<typeof recordSchema>;
type Unlinked = Extract<Record, { linked: false }>;
const cookieName = "__Host-omnesis-gateway-account";
const clearCookie = `${cookieName}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
const callbackSchema = z
  .object({
    operationId: z.string().uuid(),
    state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    result: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  })
  .strict();

/**
 * A passkey sign-in on this gateway's page with a passkey the linked account doesn't list. Most
 * often a passkey of an older, deleted account that the browser still offers. Only thrown when the
 * gateway is sure: it read the account's listing, and never pinned or confirmed that passkey.
 */
export class PasskeyNotOnAccount extends RelayError {
  constructor() {
    super(401, "That passkey isn't on the Omnesis account this gateway is linked to");
  }
}

/** Whether `id` is a passkey neither the account's listing nor this gateway knows. */
function unknownPasskey(
  record: Extract<Record, { linked: true }>,
  listing: { passkeys: readonly { id: string }[] },
  id: string,
): boolean {
  return (
    !listing.passkeys.some((value) => value.id === id) &&
    ![...record.trustedSignIns, ...record.confirmedSignIns].some(
      (value) => value.type === "passkey" && value.id === id,
    )
  );
}

/** Every sign-in a listing names, by the name a countersignature and the withdrawn set use. */
function listedSignIns(listing: {
  google: readonly string[];
  apple?: readonly string[];
  passkeys: readonly { id: string; publicKey: string }[];
}): Map<string, SignInPin> {
  const listed = new Map<string, SignInPin>();
  for (const type of ["apple", "google"] as const)
    for (const id of listing[type] ?? [])
      listed.set(signInDigest({ type, id }), { type, id, addedAt: 0 });
  for (const { id, publicKey } of listing.passkeys)
    listed.set(signInDigest({ type: "passkey", id, publicKey }), {
      type: "passkey",
      id,
      publicKey,
      addedAt: 0,
    });
  return listed;
}

/**
 * Whether `signIn` is a passkey under the id of one the owner confirmed here, with whatever key.
 * Evidence never pins one: the confirmed key is the only key this gateway holds for that id.
 */
function confirmedId(record: Extract<Record, { linked: true }>, signIn: SignInPin): boolean {
  return (
    signIn.type === "passkey" &&
    record.confirmedSignIns.some((value) => value.type === "passkey" && value.id === signIn.id)
  );
}

/** Whether the owner removed `signIn` on this gateway, so no evidence pins it here again. */
function declined(record: Extract<Record, { linked: true }>, signIn: SignInPin): boolean {
  return (signIn.type !== "passkey" ? record.declinedGoogle : record.declinedPasskeys).includes(
    signIn.id,
  );
}

/** What a page or app needs to run a passkey ceremony on this gateway (`gateway-passkey`). */
export interface GatewayPasskeyCeremony {
  purpose: GatewayPasskeyPurpose;
  /** The relay's host: every account passkey belongs to it. */
  rpId: string;
  /** This gateway's own origin, the only web origin the assertion may come from. */
  origin: string;
  /** The gateway's one-use value, sent back in the proof. */
  challenge: string;
  /** What the assertion approves. */
  binding: string;
  /** `gatewayPasskeyChallenge(purpose, origin, challenge, binding)`. */
  webauthnChallenge: string;
  expiresAt: number;
  /**
   * The passkeys this ceremony would accept, so the browser offers only those (WebAuthn
   * `allowCredentials`). Only a hint for the passkey prompt: the gateway still checks every
   * assertion against a key it chose itself. Absent when it can't say, and the browser offers any.
   */
  allowCredentials?: string[];
}

/** Account discovery is independent of transport ownership and existing paired-device credentials. */
export class GatewayAccountLink {
  private record?: Record;
  private activated = false;
  private bound = false;
  private mutating = false;
  private starting = 0;
  private abort = new AbortController();
  private readonly pending = new Map<string, AccountBrowserPending>();
  private readonly browser: AccountBrowserPort;
  private lastError?: "account-unavailable" | "account-link-failed";
  /**
   * The incident hold and acknowledged certificates. Kept here rather than read from the record,
   * so every save writes them whatever record it was given: no relink, unlink or forget can drop
   * them. `unreadable` means a link file exists that this version can't read; it is left alone.
   */
  private hold?: { since: number; certificates: string[] };
  /**
   * The passkeys the linked account listed when this gateway last read its listing, with the
   * labels and creation times shown beside them. Only for what setup offers and what the owner
   * reads: confirming still checks the assertion against the listing it reads then, and nothing
   * here is saved or trusted.
   */
  private listedPasskeys: {
    id: string;
    publicKey: string;
    label?: string;
    createdAt?: number;
  }[] = [];
  private listedApple = false;
  private acknowledged: string[] = [];
  private unreadable = false;
  constructor(
    private readonly options: {
      env(): NodeJS.ProcessEnv;
      /** Decrypts the public TLS key when the gateway keeps it encrypted at rest. */
      configDir?: string;
      metadataFile: string;
      callbackOrigins?(): GatewayBrowserCallbackOrigins;
      fetch?: typeof fetch;
      register?: typeof registerGatewayKey;
      browser?: AccountBrowserPort;
      /** The public TLS key devices sign for. */
      spkiFingerprint?(): string | undefined;
      google?(): IdentityProvider | undefined;
      apple?(): IdentityProvider | undefined;
      /** Test seam: production always trusts the compiled-in official Google clients. */
      googleTrust?(): GoogleBrowserTrust;
    },
  ) {
    this.browser =
      options.browser ??
      new ManagedAccountBrowser({ ...options, accountId: () => this.verifiedAccountId() });
    const apple = appleIdentityProvider(Object.values(officialAppleClients));
    this.verifier = new GatewaySignInVerifier({
      apple: options.apple ?? (() => apple),
      google: () => (options.google ?? (() => this.googleIdentity()))(),
      relayOrigin: () => bindingOrigin(installationRelayUrl(options.env())!).origin,
      passkeyOrigins: () => [
        ...new Set([
          ...OFFICIAL_ANDROID_PASSKEY_ORIGINS,
          ...(options.env().OMNESIS_CLOUD_RELAY_PASSKEY_ANDROID_ORIGINS ?? "")
            .split(",")
            .map((value) => value.trim())
            .filter((value) => /^android:apk-key-hash:[A-Za-z0-9_-]{43}$/.test(value)),
        ]),
      ],
      // A confirmed passkey's key is the only one for its id: no pin under another key stands in.
      trusted: () => {
        const record = this.record?.linked ? this.record : undefined;
        return (record?.trustedSignIns ?? []).filter(
          (pin) =>
            pin.type !== "passkey" ||
            !record!.confirmedSignIns.some(
              (value) =>
                value.type === "passkey" &&
                value.id === pin.id &&
                value.publicKey !== pin.publicKey,
            ),
        );
      },
      gatewayOrigin: () => this.gatewayOrigin(),
      nativeGoogleClients: () => googleBrowserTrust(this.options.googleTrust?.()).nativeClients!,
    });
  }
  private readonly verifier: GatewaySignInVerifier;
  private readonly challenges = new EnrollmentChallenges();
  private readonly ceremonies = new GatewayPasskeyCeremonies();
  private googleProvider?: { key: string; provider: IdentityProvider };

  /** Audiences come from the compiled-in registry and local static configuration. Relay discovery can never add one. */
  private googleIdentity(): IdentityProvider | undefined {
    const env = this.options.env(),
      trust = googleBrowserTrust(this.options.googleTrust?.());
    const split = (value: string | undefined) =>
      (value ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
    const audiences = [
      ...new Set([
        ...trust.deviceClientIds,
        ...split(env.OMNESIS_CLOUD_RELAY_GOOGLE_CLIENT_ID),
        ...split(env.OMNESIS_CLOUD_RELAY_GOOGLE_WEB_CLIENT_ID),
      ]),
    ];
    if (audiences.length === 0) return undefined;
    const parties = [
      ...new Set([
        ...audiences,
        ...trust.deviceAuthorizedParties,
        ...split(env.OMNESIS_CLOUD_RELAY_GOOGLE_ANDROID_CLIENT_ID),
      ]),
    ];
    const key = JSON.stringify([audiences, parties]);
    if (this.googleProvider?.key !== key)
      this.googleProvider = {
        key,
        provider: googleIdentityProvider(audiences, undefined, { authorizedParties: parties }),
      };
    return this.googleProvider.provider;
  }
  async initialize(): Promise<void> {
    try {
      const value = await readPrivateJson(this.options.metadataFile);
      this.activated = true;
      this.record = recordSchema.parse(value);
      this.hold = this.record.incidentHold;
      this.acknowledged = this.record.acknowledgedIncidents ?? [];
      if (!this.record.linked && this.record.dormant) this.activated = false;
      this.bound =
        this.record.linked && this.sameBinding(this.record.binding, await this.binding());
    } catch (error) {
      if (ownedProcessCleanupReceipt(error) !== undefined) throw error;
      if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) {
        this.activated = true;
        this.bound = false;
        this.unreadable = true;
        this.lastError = "account-link-failed";
      }
    }
  }
  accountModeActivated(): boolean {
    return this.activated;
  }
  /**
   * This gateway's own origin under the relay's domain, derived from its id and the relay it was
   * installed with, never from what the relay said. Undefined when the saved public origin is
   * anything else (a custom domain, or a name the relay chose): then no passkey of the account
   * can be confirmed or used on the gateway's page.
   */
  gatewayOrigin(): string | undefined {
    // While a rogue certificate may exist for this name, its page may not be this gateway's.
    if (this.gatewayOriginAssertionsRefused()) return undefined;
    const env = this.options.env();
    return hostedGatewayOrigin({
      relayOrigin: installationRelayUrl(env),
      gatewayId: env.OMNESIS_CLOUD_RELAY_GATEWAY_ID,
      publicOrigin: env.OMNESIS_CLOUD_RELAY_GATEWAY_ORIGIN ?? env.OMNESIS_PUBLIC_BASE_URL,
    });
  }
  /** Sign-ins the owner confirmed on this gateway, for the linked account only. */
  confirmedSignIns(): readonly ConfirmedSignIn[] {
    return this.record?.linked && this.verifiedAccountId() !== undefined
      ? this.record.confirmedSignIns
      : [];
  }
  /**
   * What a page on this gateway's origin needs to run a passkey ceremony for `purpose`: the RP ID
   * (the relay's host, as for every account passkey), the gateway's one-use challenge, what the
   * assertion approves, and the WebAuthn challenge for this origin. An app on another origin (the
   * Android app) computes its own from the same parts.
   */
  private ceremony(
    purpose: GatewayPasskeyPurpose,
    origin: string,
    issued: { challenge: string; expiresAt: number },
    binding: string,
    allowCredentials?: string[],
  ): GatewayPasskeyCeremony {
    return {
      purpose,
      rpId: bindingOrigin(installationRelayUrl(this.options.env())!).hostname,
      origin,
      challenge: issued.challenge,
      binding,
      webauthnChallenge: gatewayPasskeyChallenge(purpose, origin, issued.challenge, binding),
      expiresAt: issued.expiresAt,
      ...(allowCredentials?.length ? { allowCredentials } : {}),
    };
  }
  /** The ids of the passkeys the owner confirmed here: the only ones approvals and step-ups take. */
  private confirmedPasskeys(): string[] {
    return this.confirmedSignIns().flatMap((value) => (value.type === "passkey" ? [value.id] : []));
  }
  /**
   * The ids of the passkeys a device may sign in with on this gateway's page: the confirmed ones,
   * then the ones pinned here. A hint for the browser's prompt only (`allowCredentials`).
   */
  private knownPasskeys(): string[] {
    const pinned =
      this.record?.linked && this.verifiedAccountId() !== undefined
        ? this.record.trustedSignIns.flatMap((value) =>
            value.type === "passkey" ? [value.id] : [],
          )
        : [];
    return [...new Set([...this.confirmedPasskeys(), ...pinned])];
  }
  private pinBinding(
    record: Extract<Record, { linked: true }>,
    signIns: readonly string[],
  ): string {
    return gatewayPasskeyPinBinding({
      gatewayId: record.binding.gatewayId,
      accountId: record.accountId,
      signIns,
    });
  }
  /** This gateway's own origin for confirming a passkey, or the reason there is none. */
  private confirmationOrigin(): string {
    this.requireLinked();
    const origin = this.gatewayOrigin();
    if (!origin) throw new CloudRelayManagementFailure(409, "passkey-origin-unavailable");
    return origin;
  }
  /**
   * Starts confirming one of the account's passkeys on this gateway's own page. Only a gateway
   * with an origin of its own can: on any other origin, the relay could have served the page.
   * The same assertion countersigns `signIns` (`signInDigest`s of the account's sign-ins), which
   * the gateway then suggests: see `confirmPasskey`.
   */
  passkeyConfirmation(signIns: readonly string[] = []): GatewayPasskeyCeremony {
    const origin = this.confirmationOrigin(),
      binding = this.pinBinding(this.requireLinked(), signIns);
    return this.ceremony(
      "pin-passkey",
      origin,
      this.ceremonies.issue("pin-passkey", binding, signIns),
      binding,
    );
  }
  /**
   * `passkeyConfirmation` for the sign-ins the account lists now, less those the owner removed
   * here or the account withdrew, naming the listed passkeys so the browser offers only those.
   * The listing only steers the prompt and says what the passkey countersigns: confirming still
   * checks the assertion against it, and a sign-in the passkey countersigns is only a suggestion.
   * Without a listing the passkey countersigns nothing.
   */
  async passkeyConfirmationOptions(): Promise<GatewayPasskeyCeremony> {
    this.confirmationOrigin();
    const listing = await this.browser.credentials?.(this.abort.signal).catch((error: unknown) => {
      if (ownedProcessCleanupReceipt(error) !== undefined) throw error;
      return undefined;
    });
    const record = this.requireLinked();
    if (!listing || (listing.accountId !== undefined && listing.accountId !== record.accountId))
      return this.passkeyConfirmation();
    const withdrawn = new Set(record.withdrawnSignIns);
    const signIns = [...listedSignIns(listing)]
      .filter(([name, signIn]) => !withdrawn.has(name) && !declined(record, signIn))
      .map(([name]) => name)
      .slice(0, MAX_COUNTERSIGNED_SIGN_INS);
    const ceremony = this.passkeyConfirmation(signIns);
    const allowCredentials = listing.passkeys.map((value) => value.id);
    return allowCredentials.length > 0 ? { ...ceremony, allowCredentials } : ceremony;
  }
  /**
   * Confirms the passkey that signed `input` on this gateway's page as the owner's. Its key comes
   * from the account's listing: a relay that lists a key of its own for this id only makes the
   * assertion fail, since the private key stays in the owner's authenticator. Confirming is an
   * owner action, so it lifts a decline or withdrawal of that passkey.
   *
   * The assertion also countersigned the sign-ins its ceremony named. Each one the account still
   * lists is suggested (`countersigned`), as a countersignature made when the passkey was added
   * would be, unless the owner removed it here or the account withdrew it; one the account no
   * longer lists is withdrawn. A suggestion trusts nothing: only a confirmation does.
   */
  async confirmPasskey(input: unknown): Promise<void> {
    const record = this.requireLinked();
    const parsed = gatewayPasskeySignInProofSchema.safeParse(input);
    const issued = parsed.success
      ? this.ceremonies.claim("pin-passkey", parsed.data.challenge)
      : undefined;
    const signIns = issued?.context ?? [];
    const binding = this.pinBinding(record, signIns);
    if (!parsed.success || issued?.binding !== binding)
      throw new CloudRelayManagementFailure(409, "passkey-not-confirmed");
    const listing = await this.browser.credentials?.(this.abort.signal).catch((error: unknown) => {
      if (ownedProcessCleanupReceipt(error) !== undefined) throw error;
      return undefined;
    });
    if (!listing || (listing.accountId !== undefined && listing.accountId !== record.accountId))
      throw new CloudRelayManagementFailure(503, "account-unavailable");
    // A passkey the account doesn't list, and this gateway never knew, is most likely left over
    // from an older account: said apart from a signature that fails, so the page can say so.
    if (unknownPasskey(record, listing, parsed.data.credential.id))
      throw new CloudRelayManagementFailure(403, "passkey-not-on-account");
    const verified = await this.verifier.verifyGatewayPasskey(parsed.data, {
      purpose: "pin-passkey",
      challenge: parsed.data.challenge,
      binding,
      key: (id) => {
        const listed = listing.passkeys.find((value) => value.id === id);
        if (!listed) return undefined;
        const previous = record.confirmedSignIns.find(
          (value) => value.type === "passkey" && value.id === id,
        );
        return {
          publicKey: listed.publicKey,
          counter:
            previous?.type === "passkey" && previous.publicKey === listed.publicKey
              ? previous.counter
              : 0,
        };
      },
    });
    if (!verified) throw new CloudRelayManagementFailure(403, "passkey-not-confirmed");
    const current = this.requireLinked();
    if (current.accountId !== record.accountId)
      throw new CloudRelayManagementFailure(409, "passkey-not-confirmed");
    const name = signInDigest({ type: "passkey", id: verified.id, publicKey: verified.publicKey });
    const listed = listedSignIns(listing),
      withdrawn = new Set(current.withdrawnSignIns.filter((value) => value !== name)),
      at = Math.floor(Date.now() / 1000);
    const gone = new Set<string>();
    let trustedSignIns = current.trustedSignIns;
    for (const named of signIns) {
      const signIn = listed.get(named);
      // Countersigned but gone from the account: withdrawn, with any pin or confirmation of it.
      if (!signIn) gone.add(named);
      else if (
        signIn.id !== verified.id &&
        !confirmedId(current, signIn) &&
        trustedSignIns.length < MAX_TRUSTED_SIGN_INS &&
        !trustedSignIns.some((value) => value.id === signIn.id) &&
        !declined(current, signIn) &&
        !withdrawn.has(named)
      )
        trustedSignIns = [...trustedSignIns, { ...signIn, addedAt: at, source: "countersigned" }];
    }
    for (const named of gone) withdrawn.add(named);
    await this.save(
      {
        ...current,
        trustedSignIns: trustedSignIns.filter((value) => !gone.has(signInDigest(value))),
        confirmedSignIns: [
          ...current.confirmedSignIns.filter(
            (value) => value.id !== verified.id && !gone.has(signInDigest(value)),
          ),
          {
            type: "passkey" as const,
            id: verified.id,
            publicKey: verified.publicKey,
            counter: verified.counter,
            at,
            via: verified.channel,
          },
        ].slice(-MAX_CONFIRMED_SIGN_INS),
        declinedPasskeys: current.declinedPasskeys.filter((id) => id !== verified.id),
        withdrawnSignIns: [...withdrawn].slice(-MAX_WITHDRAWN_SIGN_INS),
      },
      this.abort.signal,
      current,
    );
  }
  /**
   * Whether a held request can be approved with a passkey on this gateway's page: a passkey is
   * confirmed here, the gateway has an origin of its own, and no certificate incident holds it.
   */
  passkeyApproval(): boolean {
    return this.confirmedPasskeys().length > 0 && this.gatewayOrigin() !== undefined;
  }
  verifiedAccountId(): string | undefined {
    return this.bound && this.record?.linked && this.matchesEnvironment(this.record.binding)
      ? this.record.accountId
      : undefined;
  }
  managedBrowser(): AccountBrowserPort {
    return this.browser;
  }
  pairingIdentity() {
    const subject = this.verifiedAccountId();
    if (!subject || !this.record?.linked) return undefined;
    return {
      identity: {
        verify: (token: string, nonce?: string) => this.browser.verifyEnrollment(token, nonce),
      },
      ownerAccountId: accountId({
        issuer: this.record.binding.relayOrigin + "/_relay/account",
        subject,
        expiresAt: Number.MAX_SAFE_INTEGER,
      }),
      configurationKey: JSON.stringify([this.record.binding, subject]),
      enrollment: this.enrollment(),
    };
  }
  private enrollment(): GatewayEnrollment {
    return {
      policy: () => this.enrollmentPolicy(),
      spkiFingerprint: () => this.options.spkiFingerprint?.(),
      challenges: this.challenges,
      verifyProof: (proof, nonce, key) => this.verifyProof(proof, nonce, key),
      canTrust: (signIn) => this.canTrust(signIn),
      trustSignIn: (signIn) => this.trustSignIn(signIn),
      rememberHint: (signIn) => this.rememberHint(signIn),
      verifyGatewayPasskey: (proof, challenge, nonce) =>
        this.verifyGatewayEnrollment(proof, challenge, nonce),
      approvalCeremony: (binding) => {
        const origin = this.gatewayOrigin();
        return origin
          ? this.ceremony(
              "approve-request",
              origin,
              this.ceremonies.issue("approve-request", binding),
              binding,
              this.confirmedPasskeys(),
            )
          : undefined;
      },
      passkeyApproval: () => this.passkeyApproval(),
      accountPasskey: () => this.knownPasskeys().length > 0,
      accountApple: () => this.listedApple,
      signInPasskeys: () => this.knownPasskeys(),
      verifyApproval: (proof, binding) => this.verifyConfirmed("approve-request", proof, binding),
      stepUpRequired: () => this.confirmedSignIns().some((value) => value.type === "passkey"),
      stepUpCeremony: (binding) => {
        const origin = this.gatewayOrigin();
        return origin
          ? this.ceremony(
              "step-up",
              origin,
              this.ceremonies.issue("step-up", binding),
              binding,
              this.confirmedPasskeys(),
            )
          : undefined;
      },
      // While a rogue certificate may exist for this name, no step-up counts, whatever its origin:
      // the owner acts on the gateway itself until the hold is acknowledged.
      verifyStepUp: async (proof, binding) =>
        !this.gatewayOriginAssertionsRefused() &&
        (await this.verifyConfirmed("step-up", proof, binding)),
      securityLock: () => this.gatewayOriginAssertionsRefused(),
      gatewayPasskey: () => {
        const origin = this.gatewayOrigin();
        return origin
          ? { rpId: bindingOrigin(installationRelayUrl(this.options.env())!).hostname, origin }
          : undefined;
      },
    };
  }
  /**
   * A device's passkey sign-in on this gateway's page. The key is the one the owner confirmed
   * here, else the one pinned here, else the one the account lists: a pinned or listed key only
   * lets the request be held for a person, since the relay chose it. Only a confirmed key makes
   * the sign-in trusted.
   */
  private async verifyGatewayEnrollment(
    proof: GatewayPasskeySignInProof,
    challenge: string,
    nonce: string,
  ): Promise<VerifiedSignIn | undefined> {
    const record = this.record?.linked && this.verifiedAccountId() ? this.record : undefined;
    if (!record) return undefined;
    const id = proof.credential.id;
    const confirmed = record.confirmedSignIns.find(
      (value): value is Extract<ConfirmedSignIn, { type: "passkey" }> =>
        value.type === "passkey" && value.id === id,
    );
    const pinned = record.trustedSignIns.find(
      (value): value is Extract<TrustedSignIn, { type: "passkey" }> =>
        value.type === "passkey" && value.id === id,
    );
    let publicKey = confirmed?.publicKey ?? pinned?.publicKey;
    if (!publicKey) {
      const listing = await this.browser
        .credentials?.(this.abort.signal)
        .catch((error: unknown) => {
          if (ownedProcessCleanupReceipt(error) !== undefined) throw error;
          return undefined;
        });
      if (listing && (listing.accountId === undefined || listing.accountId === record.accountId)) {
        if (unknownPasskey(record, listing, id)) throw new PasskeyNotOnAccount();
        publicKey = listing.passkeys.find((value) => value.id === id)?.publicKey;
      }
    }
    if (!publicKey) return undefined;
    const verified = await this.verifier.verifyGatewayPasskey(proof, {
      purpose: "device-enrollment",
      challenge,
      binding: nonce,
      key: () => ({ publicKey: publicKey, counter: confirmed?.counter ?? 0 }),
    });
    if (!verified) return undefined;
    if (confirmed && verified.counter !== confirmed.counter)
      await this.recordCounter(record, id, verified.counter);
    return {
      type: "passkey",
      id,
      // A pin the relay's evidence may have added is no confirmation: only the owner's own
      // ceremony on this gateway makes a passkey trusted.
      trusted: confirmed !== undefined,
      channel: verified.channel,
      pin: {
        type: "passkey",
        id,
        publicKey: verified.publicKey,
        addedAt: Math.floor(Date.now() / 1000),
      },
    };
  }
  /**
   * Whether a passkey the owner confirmed here signed a ceremony on this gateway's page: approving
   * a held request, or stepping up for one administrative action. Only a confirmed key counts: a
   * key the relay lists could be the relay's own. Spends the ceremony's challenge.
   */
  private async verifyConfirmed(
    purpose: "approve-request" | "step-up",
    input: unknown,
    binding: string,
  ): Promise<boolean> {
    const record = this.record?.linked && this.verifiedAccountId() ? this.record : undefined;
    const parsed = gatewayPasskeySignInProofSchema.safeParse(input);
    if (
      !record ||
      !parsed.success ||
      !this.ceremonies.take(purpose, parsed.data.challenge, binding)
    )
      return false;
    const confirmed = (id: string) =>
      record.confirmedSignIns.find(
        (value): value is Extract<ConfirmedSignIn, { type: "passkey" }> =>
          value.type === "passkey" && value.id === id,
      );
    const verified = await this.verifier.verifyGatewayPasskey(parsed.data, {
      purpose,
      challenge: parsed.data.challenge,
      binding,
      key: (id) => confirmed(id),
    });
    if (!verified) return false;
    if (verified.counter !== confirmed(verified.id)!.counter)
      await this.recordCounter(record, verified.id, verified.counter);
    return true;
  }
  /**
   * Keeps the signature counter a confirmed passkey last presented. A record that changed in the
   * meantime is left as it is: the next use records the counter again.
   */
  private async recordCounter(
    record: Extract<Record, { linked: true }>,
    id: string,
    counter: number,
  ): Promise<void> {
    await this.save(
      {
        ...record,
        confirmedSignIns: record.confirmedSignIns.map((value) =>
          value.type === "passkey" && value.id === id ? { ...value, counter } : value,
        ),
      },
      this.abort.signal,
      record,
    ).catch((error: unknown) => {
      if (ownedProcessCleanupReceipt(error) !== undefined) throw error;
      return undefined;
    });
  }
  /**
   * A sign-in made on the relay's account page or in an app. It is trusted only when no relay page
   * could have made it and the owner confirmed it on this gateway: a passkey assertion from the
   * official Android app with a confirmed passkey, or a federated token an official app presented
   * for a confirmed account. Anything else verified may wait for a person.
   */
  private async verifyProof(proof: SignInProof, nonce: string, key: string | undefined) {
    const confirmed = this.confirmedSignIns();
    const confirmedKey =
      proof.type === "passkey"
        ? confirmed.find(
            (value): value is Extract<ConfirmedSignIn, { type: "passkey" }> =>
              value.type === "passkey" && value.id === proof.credential.id,
          )?.publicKey
        : undefined;
    const verified = await this.verifier.verify(
      proof,
      "device-enrollment",
      nonce,
      confirmedKey ?? key,
    );
    return verified && { ...verified, trusted: this.confirmed(verified) };
  }
  /** Whether `signIn` is one the owner confirmed here, made where no relay page could make it. */
  private confirmed(signIn: VerifiedSignIn): boolean {
    const confirmed = this.confirmedSignIns();
    return signIn.pin.type !== "passkey"
      ? signIn.channel === `native-${signIn.pin.type}` &&
          confirmed.some((value) => value.type === signIn.pin.type && value.id === signIn.pin.id)
      : signIn.channel === "android-app" &&
          confirmed.some(
            (value) =>
              value.type === "passkey" &&
              value.id === signIn.pin.id &&
              value.publicKey === (signIn.pin as { publicKey: string }).publicKey,
          );
  }
  private syncing?: Promise<void>;
  /** One fetch at a time: a caller arriving while one runs waits for it. */
  private sync(signal: AbortSignal): Promise<void> {
    this.syncing ??= this.syncCredentials(signal).finally(() => {
      this.syncing = undefined;
    });
    return this.syncing;
  }
  /**
   * A linked gateway joins trusted sign-ins automatically unless its owner chose ask or a
   * certificate incident holds it. Both are local, and an unlinked gateway joins nothing.
   */
  enrollmentPolicy(): EnrollmentPolicy {
    return !this.hold && this.record?.linked && this.record.enrollmentPolicy !== "ask"
      ? "automatic"
      : "ask";
  }
  /**
   * While someone else may hold a certificate for this gateway's name, a page on that name may
   * not be the gateway's. A `gateway-passkey` assertion made on the gateway's own origin must be
   * refused while this is true: `gatewayOrigin()` returns undefined then, which leaves only the
   * official Android app's origin, and no passkey can be confirmed on the gateway's page.
   */
  gatewayOriginAssertionsRefused(): boolean {
    return this.hold !== undefined;
  }
  incidentHold(): { since: string; certificates: string[] } | undefined {
    return this.hold
      ? {
          since: new Date(this.hold.since * 1000).toISOString(),
          certificates: [...this.hold.certificates],
        }
      : undefined;
  }
  /**
   * Holds every new device for approval: the certificate monitor saw these certificates for this
   * gateway's name with a key the gateway doesn't hold. Certificates already held or acknowledged
   * change nothing. Returns whether the hold names a certificate it didn't before. The hold
   * applies at once, and is saved even on a gateway that never had an account.
   */
  async holdForCertificateIncident(certificates: string[]): Promise<boolean> {
    const known = new Set([...(this.hold?.certificates ?? []), ...this.acknowledged]);
    const fresh = [...new Set(certificates)].filter(
      (value) => digest.safeParse(value).success && !known.has(value),
    );
    if (fresh.length === 0) return false;
    this.hold = {
      since: this.hold?.since ?? Math.floor(Date.now() / 1000),
      certificates: [...(this.hold?.certificates ?? []), ...fresh].slice(
        -MAX_INCIDENT_CERTIFICATES,
      ),
    };
    await this.saveIncidents();
    return true;
  }
  /**
   * The owner looked into the incident. Callers must make sure the request came from the owner on
   * this gateway, never through the relay.
   */
  async acknowledgeIncidentHold(): Promise<void> {
    const hold = this.hold,
      acknowledged = this.acknowledged,
      record = this.record;
    if (!hold) return;
    this.acknowledged = [
      ...acknowledged.filter((value) => !hold.certificates.includes(value)),
      ...hold.certificates,
    ].slice(-MAX_INCIDENT_CERTIFICATES);
    const pendingAcknowledged = this.acknowledged;
    this.hold = undefined;
    try {
      await this.saveIncidents();
    } catch (error) {
      if (
        this.record === record &&
        this.hold === undefined &&
        this.acknowledged === pendingAcknowledged
      ) {
        this.hold = hold;
        this.acknowledged = acknowledged;
      }
      throw error;
    }
  }
  /** Writes the incident state into the current record, or a dormant one, keeping account mode. */
  private async saveIncidents(): Promise<void> {
    if (this.unreadable) return;
    const activated = this.activated;
    await this.save(
      this.record ?? {
        version: 1,
        linked: false,
        dormant: true,
        declinedPasskeys: [],
        declinedGoogle: [],
        withdrawnSignIns: [],
      },
      new AbortController().signal,
    );
    this.activated = activated;
  }
  async setEnrollmentPolicy(policy: EnrollmentPolicy): Promise<void> {
    const record = this.requireLinked();
    await this.save({ ...record, enrollmentPolicy: policy }, this.abort.signal, record);
  }
  /**
   * Whether approving a held request may also confirm its sign-in. Only a sign-in no relay page
   * could have made can be confirmed this way: a passkey on this gateway's page or in the Android
   * app, or a federated token an official app presented. It must also be the linked account's: the
   * account lists that federated identity, or that passkey id with that key. A sign-in made on a relay
   * page is confirmed on this gateway's page instead.
   */
  async canTrust(signIn: VerifiedSignIn): Promise<boolean> {
    if (
      signIn.trusted ||
      this.verifiedAccountId() === undefined ||
      signIn.channel === "relay-page" ||
      signIn.channel === "web-google" ||
      signIn.channel === "web-apple"
    )
      return false;
    const current = await this.browser.credentials?.(this.abort.signal).catch((error: unknown) => {
      if (ownedProcessCleanupReceipt(error) !== undefined) throw error;
      return undefined;
    });
    if (
      !current ||
      (current.accountId !== undefined && current.accountId !== this.record?.accountId)
    )
      return false;
    const pin = signIn.pin;
    return pin.type !== "passkey"
      ? current[pin.type]?.includes(pin.id) === true
      : current.passkeys.some((value) => value.id === pin.id && value.publicKey === pin.publicKey);
  }
  /**
   * How the approval card should offer to remember a sign-in, compared with the sign-in the
   * gateway was linked with: the pin this gateway verified itself on the link (`link-page`), by
   * the same id derivation. Nothing the relay lists takes part. Display only.
   */
  rememberHint(signIn: VerifiedSignIn): {
    firstConfirmation: boolean;
    otherGoogleAccount: boolean;
  } {
    const record = this.record?.linked && this.verifiedAccountId() ? this.record : undefined;
    const linkedWith = (record?.trustedSignIns ?? []).filter(
      (value) => value.source === "link-page",
    );
    const same = linkedWith.some((value) => value.type === signIn.type && value.id === signIn.id);
    return {
      firstConfirmation: Boolean(record) && record!.confirmedSignIns.length === 0 && same,
      otherGoogleAccount:
        signIn.type === "google" && !same && linkedWith.some((value) => value.type === "google"),
    };
  }
  /** Confirms the sign-in of a request the owner approved, as `canTrust` allows. */
  async trustSignIn(signIn: VerifiedSignIn): Promise<void> {
    this.requireLinked();
    // Checked again here: the relay's list may have changed since the request was held.
    if (!(await this.canTrust(signIn)))
      throw new CloudRelayManagementFailure(409, "configuration-invalid");
    const current = this.requireLinked();
    const at = Math.floor(Date.now() / 1000);
    const pin = signIn.pin;
    const confirmation: ConfirmedSignIn =
      pin.type !== "passkey"
        ? {
            type: pin.type,
            id: pin.id,
            at,
            via: pin.type === "apple" ? "native-apple-approval" : "native-google-approval",
          }
        : {
            type: "passkey",
            id: pin.id,
            publicKey: pin.publicKey,
            counter: 0,
            at,
            via: signIn.channel === "android-app" ? "android-app" : "gateway-origin",
          };
    await this.save(
      {
        ...current,
        confirmedSignIns: [
          ...current.confirmedSignIns.filter((value) => value.id !== signIn.id),
          confirmation,
        ].slice(-MAX_CONFIRMED_SIGN_INS),
        declinedPasskeys: current.declinedPasskeys.filter((id) => id !== signIn.id),
        declinedGoogle: current.declinedGoogle.filter((id) => id !== signIn.id),
        withdrawnSignIns: current.withdrawnSignIns.filter(
          (value) => value !== signInDigest(signIn.pin),
        ),
      },
      this.abort.signal,
      current,
    );
  }
  /**
   * Stops trusting a sign-in and declines it. A sign-in this gateway does not trust can be declined
   * in advance by the id another gateway lists for it, so no evidence ever pins it here: a federated
   * subject digest, or a passkey id. Not knowing which, an id that could be either is declined as
   * both. Only approving a device that signed in with it lifts the decline.
   */
  async removeTrustedSignIn(id: string): Promise<void> {
    const record = this.requireLinked();
    if (!/^[A-Za-z0-9_-]{1,2048}$/.test(id))
      throw new CloudRelayManagementFailure(400, "configuration-invalid");
    const removed = record.trustedSignIns.filter((value) => value.id === id);
    const passkey = removed.length > 0 ? removed.some((value) => value.type === "passkey") : true;
    const federated =
      removed.length > 0
        ? removed.some((value) => value.type !== "passkey")
        : digest.safeParse(id).success;
    const decline = (list: string[], add: boolean) =>
      add ? [...list.filter((value) => value !== id), id].slice(-MAX_DECLINED_PASSKEYS) : list;
    await this.save(
      {
        ...record,
        trustedSignIns: record.trustedSignIns.filter((value) => value.id !== id),
        confirmedSignIns: record.confirmedSignIns.filter((value) => value.id !== id),
        declinedPasskeys: decline(record.declinedPasskeys, passkey),
        declinedGoogle: decline(record.declinedGoogle, federated),
      },
      this.abort.signal,
      record,
    );
  }
  private requireLinked(): Extract<Record, { linked: true }> {
    if (!this.record?.linked || this.verifiedAccountId() === undefined)
      throw new CloudRelayManagementFailure(409, "configuration-invalid");
    return this.record;
  }
  /** The sign-in a link was made with, pinned only when it was made for linking this gateway. */
  private async pinFromLink(
    proof: SignInProof | undefined,
    nonce: string,
    credentialPublicKey: string | undefined,
  ): Promise<TrustedSignIn[]> {
    const verified =
      proof && (await this.verifier.verify(proof, "gateway-link", nonce, credentialPublicKey));
    return verified ? [{ ...verified.pin, source: "link-page" }] : [];
  }
  /**
   * A link's account, pins and remembered choices, whether the gateway is linked now or was
   * unlinked, or lost its account, since. The enrollment policy is the gateway's and carries over
   * to any account. Linking the same account again keeps what the owner declined and what the
   * account withdrew, except the sign-in the owner just linked with, as approving it would;
   * another account starts with none.
   */
  private relinked(accountId: string, trustedSignIns: TrustedSignIn[]) {
    const kept = this.kept(),
      same = kept.accountId === accountId;
    const ids = new Set(trustedSignIns.map((value) => value.id)),
      names = new Set(trustedSignIns.map((value) => signInDigest(value)));
    return {
      accountId,
      trustedSignIns,
      // A new link is confirmed afresh on this gateway's page, whichever account it names.
      confirmedSignIns: [],
      ...(kept.enrollmentPolicy ? { enrollmentPolicy: kept.enrollmentPolicy } : {}),
      declinedPasskeys: same ? kept.declinedPasskeys.filter((id) => !ids.has(id)) : [],
      declinedGoogle: same ? kept.declinedGoogle.filter((id) => !ids.has(id)) : [],
      withdrawnSignIns: same ? kept.withdrawnSignIns.filter((name) => !names.has(name)) : [],
    };
  }
  /** What an unlinked record keeps of the current one: the owner's choices, never the pins. */
  private kept(): Omit<Unlinked, "version" | "linked" | "pendingUnlink" | "dormant"> {
    const record = this.record;
    return {
      ...(record?.accountId ? { accountId: record.accountId } : {}),
      ...(record?.enrollmentPolicy ? { enrollmentPolicy: record.enrollmentPolicy } : {}),
      declinedPasskeys: record?.declinedPasskeys ?? [],
      declinedGoogle: record?.declinedGoogle ?? [],
      withdrawnSignIns: record?.withdrawnSignIns ?? [],
    };
  }
  /** Finishes a sign-in-first connection: the account proof arrived before the gateway registered. */
  async completeSignup(input: {
    accountId: string;
    nonce: string;
    proof?: SignInProof;
    credentialPublicKey?: string;
    signal: AbortSignal;
  }): Promise<void> {
    const binding = await this.binding();
    await this.save(
      {
        version: 1,
        linked: true,
        binding,
        ...this.relinked(
          digest.parse(input.accountId),
          await this.pinFromLink(input.proof, input.nonce, input.credentialPublicKey),
        ),
      },
      input.signal,
    );
    this.bound = true;
    this.listedPasskeys = [];
    this.listedApple = false;
    this.lastError = undefined;
  }
  /**
   * The label and creation time the account's listing gave a pinned or confirmed passkey, under
   * the same id and key. Shown to the owner only: nothing decides trust by them.
   */
  private passkeyName(signIn: TrustedSignIn | ConfirmedSignIn) {
    if (signIn.type !== "passkey") return {};
    const listed = this.listedPasskeys.find(
      ({ id, publicKey }) => id === signIn.id && publicKey === signIn.publicKey,
    );
    return {
      ...(listed?.label ? { label: listed.label } : {}),
      ...(listed?.createdAt ? { createdAt: listed.createdAt } : {}),
    };
  }
  enrollmentStatus() {
    const record = this.record?.linked ? this.record : undefined;
    const confirmed = record?.confirmedSignIns ?? [];
    const confirmedNames = new Set(confirmed.map(({ type, id }) => `${type}:${id}`));
    const origin = record ? this.gatewayOrigin() : undefined;
    return {
      policy: this.enrollmentPolicy(),
      // Linked with nothing confirmed: every new device waits for a person.
      confirmationNeeded: Boolean(record) && confirmed.length === 0,
      trustedSignIns: (record?.trustedSignIns ?? []).map((signIn) => ({
        type: signIn.type,
        id: signIn.id,
        addedAt: signIn.addedAt,
        source: signIn.source,
        confirmed: confirmedNames.has(`${signIn.type}:${signIn.id}`),
        ...this.passkeyName(signIn),
      })),
      confirmedSignIns: confirmed.map((signIn) => ({
        type: signIn.type,
        id: signIn.id,
        at: signIn.at,
        via: signIn.via,
        ...this.passkeyName(signIn),
      })),
      // Where the owner can confirm a passkey: only this gateway's own origin.
      ...(origin ? { confirmOrigin: origin } : {}),
      ...(record && this.listedPasskeys.length > 0 ? { accountPasskey: true as const } : {}),
    };
  }
  /**
   * A pin the account no longer lists, or a passkey pin whose key differs from the one the account
   * lists, is dropped and withdrawn. A listed sign-in is pinned only on evidence this gateway
   * verifies itself against a sign-in already pinned here: a passkey that such a sign-in vouched
   * for when it was added (`endorsed`), or a sign-in that such a passkey countersigned when it was
   * added (`countersigned`). The relay's list alone never adds trust, and a sign-in the owner
   * removed here, or the account withdrew, is never pinned this way again.
   */
  private async syncCredentials(signal: AbortSignal): Promise<void> {
    const record = this.record;
    if (!record?.linked || !this.bound) return;
    const current = await this.browser.credentials?.(signal);
    // A listing for another account says nothing about this one.
    if (!current || (current.accountId !== undefined && current.accountId !== record.accountId))
      return;
    if (record !== this.record) return;
    this.listedApple = Boolean(current.apple?.length);
    this.listedPasskeys = current.passkeys.map(({ id, publicKey, label, createdAt }) => ({
      id,
      publicKey,
      label,
      createdAt,
    }));
    const now = () => Math.floor(Date.now() / 1000);
    const listed = listedSignIns(current);
    const withdrawn = new Set(record.withdrawnSignIns);
    let trusted = record.trustedSignIns.filter((value) => {
      const name = signInDigest(value);
      if (listed.has(name)) return true;
      // Gone from the account: a relay that lists it again later can't bring it back.
      withdrawn.add(name);
      return false;
    });
    // A confirmation goes with its sign-in when the account no longer lists it. The relay can only
    // make the gateway stricter this way; confirming again takes the owner's own ceremony.
    const confirmed = record.confirmedSignIns.filter((value) => {
      const name = signInDigest(value);
      if (listed.has(name)) return true;
      withdrawn.add(name);
      return false;
    });
    let changed =
      trusted.length !== record.trustedSignIns.length ||
      confirmed.length !== record.confirmedSignIns.length;
    let added = true;
    const open = (signIn: SignInPin) =>
      trusted.length < MAX_TRUSTED_SIGN_INS &&
      !trusted.some((value) => value.id === signIn.id) &&
      !confirmedId(record, signIn) &&
      !declined(record, signIn) &&
      !withdrawn.has(signInDigest(signIn));
    const pin = (signIn: SignInPin, source: TrustedSignInSource) => {
      if (!open(signIn)) return;
      trusted = [...trusted, { ...signIn, addedAt: now(), source }];
      added = changed = true;
    };
    const isTrusted = (signer: { type: string; id: string }) =>
      trusted.some((value) => value.type === signer.type && value.id === signer.id);
    // Each proof is verified at most once per sync: whether it verifies depends only on its
    // signer's pin, which a sync never changes once the signer is pinned.
    const endorsed = new Map<string, boolean>();
    const countersigned = new Set<string>();
    // One newly pinned sign-in may be what vouches for or countersigns the next, so repeat until
    // nothing is added.
    while (added) {
      added = false;
      for (const passkey of current.passkeys) {
        const self: SignInPin = {
          type: "passkey",
          id: passkey.id,
          publicKey: passkey.publicKey,
          addedAt: 0,
        };
        // Keyed by id and key together, so two entries under one id can't stand in for each other.
        const name = signInDigest(self);
        const signer = passkey.endorsement && this.verifier.endorsementSigner(passkey.endorsement);
        if (passkey.endorsement && signer && open(self) && isTrusted(signer)) {
          let verified = endorsed.get(name);
          if (verified === undefined) {
            verified = await this.verifier.verifyEndorsement(passkey.endorsement, passkey, trusted);
            endorsed.set(name, verified);
          }
          if (verified) pin(self, "endorsed");
        }
        if (
          !passkey.countersignature ||
          countersigned.has(name) ||
          !trusted.some(
            (value) =>
              value.type === "passkey" &&
              value.id === passkey.id &&
              value.publicKey === passkey.publicKey,
          )
        )
          continue;
        countersigned.add(name);
        const named = await this.verifier.verifyCountersignature(
          passkey.countersignature,
          passkey,
          record.accountId,
          trusted,
        );
        for (const name of named ?? []) {
          const signIn = listed.get(name);
          // Named by the owner's passkey but no longer on the account: withdrawn for good.
          if (!signIn) {
            if (!withdrawn.has(name)) changed = true;
            withdrawn.add(name);
          } else pin(signIn, "countersigned");
        }
      }
    }
    signal.throwIfAborted();
    if (!changed && withdrawn.size === record.withdrawnSignIns.length) return;
    await this.save(
      {
        ...record,
        trustedSignIns: trusted,
        confirmedSignIns: confirmed,
        withdrawnSignIns: [...withdrawn].slice(-MAX_WITHDRAWN_SIGN_INS),
      },
      signal,
      record,
    );
  }
  status() {
    const linked = this.verifiedAccountId() !== undefined;
    return {
      activated: this.activated,
      configured: this.browser.available(),
      linked,
      canLink: this.browser.available() && !linked && !this.mutating,
      canUnlink: linked,
      pendingUnlink: Boolean(this.record && !this.record.linked && this.record.pendingUnlink),
      lastError: this.lastError,
    };
  }
  async refresh(signal?: AbortSignal): Promise<void> {
    const combined = signal ? AbortSignal.any([signal, this.abort.signal]) : this.abort.signal;
    try {
      if (this.record?.linked)
        this.bound = this.sameBinding(this.record.binding, await this.binding());
      combined.throwIfAborted();
      await this.browser.refresh(combined);
      combined.throwIfAborted();
      await this.flushUnlink(combined);
      combined.throwIfAborted();
      await this.sync(combined);
      combined.throwIfAborted();
      this.lastError = undefined;
    } catch {
      if (!combined.aborted) this.lastError = "account-unavailable";
    }
  }
  async start(input: { requestOrigin: string }): Promise<{ authorizeUrl: string; cookie: string }> {
    if (this.mutating) throw new CloudRelayManagementFailure(409, "operation-in-progress");
    for (const [state, value] of this.pending)
      if (value.expiresAt <= Date.now() / 1000) this.pending.delete(state);
    if (this.pending.size + this.starting >= 8)
      throw new CloudRelayManagementFailure(409, "operation-in-progress");
    const signal = this.abort.signal;
    this.starting++;
    try {
      await this.refresh(signal);
      signal.throwIfAborted();
      if (
        !this.browser.available() ||
        (this.record && !this.record.linked && this.record.pendingUnlink)
      )
        throw new Error("Account sign-in unavailable");
      const browserState = randomBytes(32).toString("base64url");
      const value = await this.browser.begin({
        purpose: "owner-link",
        browserState,
        nonce: randomBytes(32).toString("base64url"),
        callbackUrl: await this.browser.callbackUrl(input.requestOrigin, "owner-link"),
        signal,
      });
      signal.throwIfAborted();
      this.pending.set(browserState, value);
      return {
        authorizeUrl: value.authorizeUrl,
        cookie: `${cookieName}=${browserState}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=300`,
      };
    } catch {
      this.lastError = "account-unavailable";
      throw new CloudRelayManagementFailure(503, "account-unavailable");
    } finally {
      this.starting--;
    }
  }
  async callback(input: {
    url: string;
    cookie?: string;
  }): Promise<{ redirectUrl: string; cookie: string }> {
    if (this.mutating) throw new CloudRelayManagementFailure(409, "operation-in-progress");
    this.mutating = true;
    const signal = this.abort.signal;
    let destination: string | undefined;
    try {
      if (input.url.length > 4096) throw new Error("Invalid callback");
      const url = new URL(input.url),
        fields = callbackSchema.parse(Object.fromEntries(url.searchParams));
      if (url.searchParams.size !== 3 || url.hash || url.username || url.password)
        throw new Error("Invalid callback");
      const cookies = (input.cookie ?? "")
        .split(";")
        .map((part) => part.trim())
        .filter((part) => part.startsWith(cookieName + "="));
      if (cookies.length !== 1 || cookies[0] !== `${cookieName}=${fields.state}`)
        throw new Error("Invalid browser state");
      const pending = this.pending.get(fields.state);
      if (
        !pending ||
        pending.operationId !== fields.operationId ||
        pending.callbackUrl !== url.origin + url.pathname ||
        pending.expiresAt <= Date.now() / 1000
      )
        throw new Error("Unknown account operation");
      this.pending.delete(fields.state);
      destination = new URL("/portal/settings/account", pending.callbackUrl).href;
      const result = await this.browser.redeem(pending, fields.result, signal);
      signal.throwIfAborted();
      const binding = await this.binding();
      if (
        !this.sameBinding(binding, {
          relayOrigin: pending.relayOrigin,
          gatewayId: pending.owner.gatewayId,
          ownerAccountId: pending.owner.ownerAccountId,
        })
      )
        throw new Error("Gateway identity changed");
      await this.save(
        {
          version: 1,
          linked: true,
          binding,
          ...this.relinked(
            digest.parse(result.identity.subject),
            await this.pinFromLink(result.signInProof, pending.nonce, result.credentialPublicKey),
          ),
        },
        signal,
      );
      this.bound = true;
      this.listedPasskeys = [];
      this.listedApple = false;
      this.lastError = undefined;
    } catch {
      this.lastError = "account-link-failed";
    } finally {
      this.mutating = false;
    }
    if (!destination) throw new CloudRelayManagementFailure(400, "account-link-failed");
    return { redirectUrl: destination, cookie: clearCookie };
  }
  async unlink(): Promise<void> {
    if (this.mutating) throw new CloudRelayManagementFailure(409, "operation-in-progress");
    this.mutating = true;
    this.cancel();
    const signal = this.abort.signal;
    let saved = false;
    try {
      const pendingUnlink = this.record?.linked ? this.record.binding : this.record?.pendingUnlink;
      // Save local opt-out before contacting the service, including during outages.
      await this.save(
        { version: 1, linked: false, ...(pendingUnlink ? { pendingUnlink } : {}), ...this.kept() },
        signal,
      );
      saved = true;
      this.bound = false;
      await this.flushUnlink(signal);
      this.lastError = undefined;
    } catch {
      this.lastError = "account-link-failed";
      if (!saved) throw new CloudRelayManagementFailure(503, "account-link-failed");
    } finally {
      this.mutating = false;
    }
  }
  cancel(): void {
    this.abort.abort();
    this.abort = new AbortController();
    this.browser.cancel();
    this.pending.clear();
    this.bound = false;
  }
  /**
   * The account no longer exists, so nothing is left to unlink on the relay: the link and its
   * trusted sign-ins go, as on a gateway that never had an account. The owner's choices stay
   * (`choices`): the gateway only has the relay's word that the account is gone, and linking
   * again must not quietly turn "ask" back into automatic or forget a refused sign-in.
   */
  async forget(): Promise<void> {
    this.cancel();
    const kept = this.kept();
    if (
      kept.enrollmentPolicy ||
      this.hold ||
      this.acknowledged.length > 0 ||
      kept.declinedPasskeys.length + kept.declinedGoogle.length + kept.withdrawnSignIns.length > 0
    )
      await this.save({ version: 1, linked: false, dormant: true, ...kept }, this.abort.signal);
    else {
      await rm(this.options.metadataFile, { force: true });
      this.record = undefined;
    }
    this.activated = false;
    this.lastError = undefined;
  }
  private async flushUnlink(signal: AbortSignal): Promise<void> {
    const record = this.record;
    if (!record || record.linked || !record.pendingUnlink) return;
    if (!this.sameBinding(record.pendingUnlink, await this.binding()))
      throw new Error("Account unlink identity changed");
    signal.throwIfAborted();
    await this.browser.unlink(signal);
    signal.throwIfAborted();
    if (this.record !== record) throw new Error("Account operation changed");
    await this.save({ version: 1, linked: false, ...this.kept() }, signal, record);
  }
  private async save(record: Record, signal: AbortSignal, expected?: Record): Promise<void> {
    const previous = this.record,
      generation = this.abort,
      hold = this.hold,
      acknowledged = this.acknowledged;
    const current = () => {
      signal.throwIfAborted();
      generation.signal.throwIfAborted();
      if (
        this.abort !== generation ||
        this.record !== previous ||
        (expected && previous !== expected) ||
        this.hold !== hold ||
        this.acknowledged !== acknowledged
      )
        throw new Error("Account operation changed");
    };
    current();
    await mkdir(dirname(this.options.metadataFile), { recursive: true, mode: 0o700 });
    current();
    const stored: Record = {
      ...record,
      incidentHold: hold,
      acknowledgedIncidents: acknowledged.length > 0 ? acknowledged : undefined,
    };
    const raw = JSON.stringify(recordSchema.parse(stored)) + "\n";
    const options = gatewayCredentialOptions(undefined, this.options.env());
    let serialized = raw;
    if (options) {
      if (Buffer.byteLength(raw) > 65_536)
        throw new Error("Account link metadata exceeds its private credential bound");
      const encoded = await serializeSecretFileValue(this.options.metadataFile, raw, options);
      if (!encoded.encrypted)
        throw new Error("Account link metadata requires an unlocked installation key");
      serialized = encoded.value;
    }
    // Encryption and directory creation may yield; only the same live state can publish.
    current();
    atomicWriteFileSync(this.options.metadataFile, serialized, { mode: 0o600 });
    this.record = stored;
    this.unreadable = false;
    this.activated = true;
  }
  private matchesEnvironment(binding: Binding): boolean {
    const env = this.options.env();
    return (
      installationRelayUrl(env) === binding.relayOrigin &&
      env.OMNESIS_CLOUD_RELAY_GATEWAY_ID === binding.gatewayId
    );
  }
  private sameBinding(a: Binding, b: Binding): boolean {
    return (
      a.relayOrigin === b.relayOrigin &&
      a.gatewayId === b.gatewayId &&
      a.ownerAccountId === b.ownerAccountId
    );
  }
  private async binding(): Promise<Binding> {
    const env = { ...this.options.env() },
      gatewayId = z.string().uuid().parse(env.OMNESIS_CLOUD_RELAY_GATEWAY_ID);
    const key = await readOrCreateGatewayOwnerKey(
      env.OMNESIS_CLOUD_RELAY_OWNER_KEY_FILE ?? `${env.OMNESIS_CLOUD_RELAY_SESSION_FILE}.owner-key`,
      false,
    );
    const ownerPublicKey = createPublicKey(key).export({ format: "pem", type: "spki" }).toString();
    return {
      relayOrigin: bindingOrigin(installationRelayUrl(env)!).origin,
      gatewayId,
      ownerAccountId: gatewayKeyAccount({ gatewayId, ownerPublicKey }),
    };
  }
}
