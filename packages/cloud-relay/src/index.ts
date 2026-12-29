// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

export { createCloudRelay } from "./server.js";
export {
  appleIdentityProvider,
  officialAppleClients,
  googleIdentityProvider,
  localIdentityProvider,
  RelaySessions,
} from "./identity.js";
export type { Identity, IdentityProvider } from "./identity.js";
export { RelayAccounts } from "./accounts.js";
export { hostedGatewayLabel, hostedGatewayHostname, hostedGatewayOrigin } from "./hosted-name.js";
export { GatewayTunnel } from "./tunnel-client.js";
export { isRelayTunnelPeer, relayedClientAddress } from "./relay-client-address.js";
export { createRelayClientProxy } from "./client-proxy.js";
export { startGatewayCloudTunnel, readRelaySession } from "./gateway-integration.js";
export {
  GooglePairingRequests,
  googlePairingRequestSchema,
  gatewayPasskeyOptionsSchema,
  passkeyApprovalSchema,
  googlePairingNonce,
} from "./google-pairing.js";
export {
  verifyGatewayBinding,
  gatewayBindingNonce,
  certificateFingerprint,
} from "./gateway-binding.js";
export {
  beginGoogleAuthorization,
  completeGoogleAuthorization,
  refreshGoogleAuthorization,
} from "./google-oauth.js";
export type { GoogleAuthorization, GoogleCredentials } from "./google-oauth.js";
export { authorizeGoogleDesktop } from "./google-desktop.js";
export {
  saveGoogleCredentials,
  googleRoutingTokenSource,
  googleRelaySessionSource,
  exchangeRelayIdentity,
} from "./google-credentials.js";
export { pairGoogleDevice } from "./google-device-pairing.js";
export { readOrCreateDeviceKey } from "./device-key-file.js";
export type { GoogleDevicePairing } from "./google-device-pairing.js";

export {
  GatewayKeyAuthentication,
  gatewayKeyAccount,
  gatewayKeyIdentity,
  KEY_BINDING_PREFIX,
  keyAuthenticationTranscript,
} from "./gateway-key-auth.js";
export {
  AccountEnrollmentAuthority,
  AccountEnrollmentVerifier,
  AccountGatewayLinkVerifier,
} from "./account-enrollment-proof.js";
export {
  ACCOUNT_BROWSER_PROTOCOL,
  ACCOUNT_BROWSER_PATH,
  accountBrowserTranscript,
  accountBrowserCallback,
  accountBrowserStarted,
  accountBrowserRedeemed,
} from "./account-browser-contract.js";
export type {
  AccountBrowserOwner,
  AccountBrowserPurpose,
  AccountBrowserRequest,
} from "./account-browser-contract.js";
export {
  registerGatewayKey,
  gatewayKeySessionSource,
  prepareGatewayOwner,
} from "./gateway-key-client.js";
export type { GatewayKeySessionOptions } from "./gateway-key-client.js";

export {
  connectPreferredGateway,
  directCandidateSchema,
  directCandidatesSchema,
  privateDirectAddress,
} from "./direct-path.js";
export type { DirectCandidate } from "./direct-path.js";
export { GatewayTlsIdentityRefused, tlsSpkiFingerprint } from "./pinned-key.js";

export { createGatewayAcmeController } from "./acme-integration.js";
export {
  publicGatewayOrigin,
  publicGatewayCertificateFile,
  publicGatewayPrivateKeyFile,
} from "./gateway-certificate.js";

export { GatewayPublicSni } from "./acme-sni.js";

export type {
  CloudRelayManagement,
  CloudRelayManagementStatus,
  CloudRelayConfigureInput,
  CloudRelayManagementError,
  CloudRelayNetworkIdentity,
} from "./management.js";

export { CloudRelayManagementFailure } from "./management.js";
export { PasskeyNotOnAccount } from "./gateway-account-link.js";

export { GatewayCloudRelayManagement } from "./management-service.js";
export type { CloudRelayManagerOptions } from "./management-service.js";

export {
  createRecoveryAuthority,
  signRecoveryReceipt,
  signRecoveryPolicy,
} from "./recovery-authority.js";
export { recoveryPolicyDigest } from "./recovery-contract.js";
export type {
  RecoveryReceipt,
  RecoveryReceiptPayload,
  RecoveryPolicy,
  RecoveryPolicyPayload,
} from "./recovery-contract.js";
export { loadTrustedRecoveryPolicy, verifyRecoveryReceipt } from "./recovery-verifier.js";
export type { RecoveryTrust, TrustedRecoveryPolicy } from "./recovery-verifier.js";

export type { GoogleBrowserPort, GoogleBrowserPending } from "./google-browser-client.js";
export { ManagedAccountBrowser } from "./account-browser-client.js";
export type { AccountBrowserPort, AccountBrowserPending } from "./account-browser-client.js";
export {
  GOOGLE_BROWSER_PROTOCOL,
  GOOGLE_BROWSER_PATH,
  googleBrowserCallbackPath,
  googleBrowserCallbackUrl,
  googleBrowserConfigSchema,
  googleBrowserUnsignedStartSchema,
  googleBrowserStartSchema,
  googleBrowserStartResultSchema,
  googleBrowserRedeemSchema,
  googleBrowserRedeemResultSchema,
  googleBrowserStartTranscript,
} from "./google-browser-contract.js";
export type {
  GoogleBrowserPurpose,
  GoogleBrowserConfig,
  GoogleBrowserUnsignedStart,
  GoogleBrowserStart,
  GoogleBrowserStartResult,
  GoogleBrowserStartContext,
} from "./google-browser-contract.js";

export {
  pairAccountDevice,
  signInAccountDevice,
  type PreparedAccountSignIn,
} from "./account-device-pairing.js";
export { GatewayRequestRefused } from "./device-pairing.js";
export { DeviceSignInEnded } from "./sign-in-ended.js";
export {
  authorizeAccountDesktop,
  listenForCompletion,
  type LoopbackCompletion,
} from "./account-desktop-client.js";
export * from "./device-enrollment.js";
export { EnrollmentChallenges } from "./enrollment-challenges.js";
export {
  GatewayPasskeyCeremonies,
  GATEWAY_PASSKEY_CHALLENGE_TTL_MS,
} from "./gateway-passkey-ceremonies.js";
export {
  confirmedSignInSchema,
  GatewaySignInVerifier,
  trustedSignInSchema,
} from "./gateway-sign-in-proof.js";
export type {
  ConfirmedSignIn,
  ConfirmedSignInVia,
  SignInChannel,
  TrustedSignIn,
  VerifiedGatewayPasskey,
  VerifiedSignIn,
} from "./gateway-sign-in-proof.js";
export type { EnrollmentPolicy, GatewayEnrollment, PairingEnrollment } from "./google-pairing.js";
export {
  GATEWAY_SIGNUP_PATH,
  GATEWAY_SIGNUP_PROTOCOL,
  gatewaySignupLinked,
  gatewaySignupPollResult,
  gatewaySignupRedemption,
  gatewaySignupStart,
  gatewaySignupStarted,
  gatewaySignupTranscript,
  gatewaySignupUnsigned,
} from "./gateway-signup-contract.js";
export type { GatewaySignupDenialReason } from "./gateway-signup-contract.js";
export {
  INVITE_PAGE_PATH,
  InviteRefused,
  InviteVerifier,
  inviteLink,
  invitePublicKeyValue,
  inviteToken,
  signInvite,
} from "./invites.js";
export type { InviteRefusal, VerifiedInvite } from "./invites.js";

export { listAccountGateways, type GatewayDirectoryOptions } from "./gateway-choice-client.js";

export { readPairedDeviceFile, savePairedDeviceFile } from "./paired-device-storage.js";
export { issueSelfSignedCertificate } from "./self-signed-certificate.js";
export { installationRelayUrl } from "./installation-relay.js";
export { PUBLIC_ROUTE_MAX_AGE_MS } from "./public-route-probe.js";
