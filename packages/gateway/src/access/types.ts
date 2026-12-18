// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { SourceFilter } from "@omnesis/types";

export const MCP_ACCESS_SCOPE = "omnesis:access";

export type AccessCapability = "direct" | "answer" | "notes";
/**
 * Whether an Answer rule lets its connections keep watches, and who approves
 * each watch: `off` keeps none, `ask` waits for the owner, `policy` is
 * approved by the privacy policy. Non-Answer rules are always `off`.
 */
export type WatchApprovalMode = "off" | "policy" | "ask";
/**
 * How an Answer rule's connections may ask the owner for an approval inside
 * the agent's own client, through MCP elicitation or an MCP Apps card:
 * `form` asks in the client itself, `link` sends the owner to an Omnesis page
 * to decide there, `disabled` asks nowhere but the app, the portal and the
 * approval hook. Non-Answer rules carry the default, `form`, and never use it.
 */
export type McpElicitationMode = "disabled" | "link" | "form";
/** The capability an MCP tool invocation is audited under: an access capability, or a watch tool. */
export type McpAuditCapability = AccessCapability | "watches";
export type AccessSourceMode = "all" | "allowlist" | "denylist";
export type AnswerReleaseMode = "reviewed" | "unreviewed";
export type McpInvocationAuditOutcome = "ok" | "refused" | "cancelled" | "timed_out" | "failed";
export type PrincipalKind = "interactive";
export type PrincipalCredentialKind = "interactive";
export type PrincipalCredentialStatus = "pending" | "active";

export interface AccessGrantCapability {
  /** Source-filter revision; absent on whole-source capabilities. */
  filterRevision?: number;
  scopePolicies?: SourceFilter[];
  capability: AccessCapability;
  sourceMode: AccessSourceMode;
  sourceIds: string[];
  releaseMode: AnswerReleaseMode | null;
  policyFamilyId: string | null;
  policyRevision: string | null;
  /** Watches on an Answer rule; always `off` for Direct and Notes. */
  watches: WatchApprovalMode;
  /** In-chat approvals on an Answer rule; always `form` for Direct and Notes. */
  mcpElicitation: McpElicitationMode;
  /** Legacy display alias; new writes use the tagged release fields above. */
  privacyPolicy: string | null;
}

export type AccessGrantRuleInput = {
  filterRevision?: number;
  scopePolicies?: SourceFilter[];
} & (
  | {
      capability: "direct" | "notes";
      sources: { mode: AccessSourceMode; sourceIds: string[] };
    }
  | {
      capability: "answer";
      sources: { mode: AccessSourceMode; sourceIds: string[] };
      release: { mode: "reviewed"; policyFamilyId: string } | { mode: "unreviewed" };
      /** Absent means `off`. */
      watches?: WatchApprovalMode;
      /** Absent keeps what the rule holds, or `form` for a new rule. */
      mcpElicitation?: McpElicitationMode;
    }
);

/**
 * A rule as responses carry it. A rule with source filters puts the boundary
 * a client unaware of filters may safely copy in `sources` (every filtered
 * source left out) and its real boundary in `scopeSources`, which is present
 * only beside a non-empty `scopePolicies`. Requests never carry `scopeSources`.
 */
export type AccessGrantRule = AccessGrantRuleInput & {
  scopeSources?: { mode: AccessSourceMode; sourceIds: string[] };
};

export interface AccessPrincipal {
  id: string;
  name: string;
  kind: PrincipalKind;
  createdAt: number;
  updatedAt: number;
  revokedAt: number | null;
}

export interface AccessGrant {
  id: string;
  principalId: string;
  name: string;
  revision: number;
  /** The access level this grant's permissions come from. Null only for revoked or legacy rows. */
  levelId: string | null;
  capabilities: AccessGrantCapability[];
  createdAt: number;
  updatedAt: number;
  expiresAt: number | null;
  revokedAt: number | null;
}

export interface PrincipalCredential {
  id: string;
  grantId: string;
  oauthClientId: string;
  kind: PrincipalCredentialKind;
  status: PrincipalCredentialStatus;
  label: string;
  /** The self-reported name of the OAuth client that signs in, when it is still registered. */
  clientName: string | null;
  executionDeviceId: string | null;
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
}

/** One row of the access ledger, as the admin audit route lists it. */
export interface AccessAuditEvent {
  id: string;
  occurredAt: number;
  eventType: string;
  principalId: string | null;
  grantId: string | null;
  grantRevision: number | null;
  credentialId: string | null;
  oauthClientId: string | null;
  actorTokenId: string | null;
  detail: Record<string, unknown>;
}

export interface AccessAuditListInput {
  limit: number;
  /** The last row of the previous page; the next page starts strictly after it. */
  after?: { occurredAt: number; id: string };
  principalId?: string;
  grantId?: string;
}

/** Non-corpus metadata recorded for one authenticated MCP tool invocation. */
/**
 * What a watch call was about, for the owner's Audit page: ids and flags the
 * call itself named or produced, never its arguments or results.
 */
export interface McpToolInvocationSubject {
  watchId?: string;
  /** The webhook an `events/*` call registered or removed. */
  webhookId?: string;
  /** A webhook registered for every watch of the connection rather than one. */
  allWatches?: boolean;
  /** What `update_watch` asked for. */
  paused?: boolean;
  /** `update_watch` asked the user to change the watch's instructions. */
  instructionsChange?: boolean;
  /** `create_watch` answered while the compile was still running. */
  compiling?: boolean;
  /**
   * `get_watch_ticket` asked for by the agent itself, not by the Claude Code
   * plugin's helper fetching its own ticket.
   */
  fromModel?: boolean;
}

export interface McpToolInvocationAuditInput {
  accessTokenId: string;
  principalId: string;
  grantId: string;
  grantRevision: number;
  credentialId: string;
  oauthClientId: string;
  capability: McpAuditCapability;
  tool: string;
  outcome: McpInvocationAuditOutcome;
  requestId: string;
  sourceMode: AccessSourceMode;
  /** Successful corpus results must still be authorized at their egress boundary. */
  requireActiveAuthority: boolean;
  subject?: McpToolInvocationSubject;
  /**
   * The agent host caller a bound connection's call was authorized for. Its
   * grants are fenced at egress beside the connection's own: a grant revoked,
   * or a level edited, while the call ran releases nothing.
   */
  hostCaller?: HostCallerAudit;
}

/**
 * How an agent got the level a call used: a grant naming it, or the
 * default the person's agents get when no grant names them.
 */
export type HostAgentGrantKind = "exact" | "default";

/** One host agent grant a call relied on, with the level revision it read. */
export interface HostAgentAuthority {
  /** The agent this grant was read for, `instance:<id>`. */
  agent: string;
  grant: HostAgentGrantKind;
  grantId: string;
  levelId: string;
  levelRevision: number;
}

export interface HostCallerAudit {
  agent: string;
  /** The agents that asked it, most recent first, as the host recorded them. */
  delegators: string[];
  task: string | null;
  grants: HostAgentAuthority[];
}

/**
 * A connection an agent host calls through on behalf of its agents: the
 * host's issuer, and the audience its identity assertions must name.
 */
export interface HostIdentityBinding {
  connectionId: string;
  issuer: string;
  audience: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * One agent of a bound host, acting for one person, on one access level, or
 * denied any access when `levelId` is null. A grant naming the agent, a denial
 * included, always wins over the person's default.
 */
export interface HostAgentGrant {
  id: string;
  connectionId: string;
  person: string;
  agent: string;
  levelId: string | null;
  levelName: string | null;
  createdAt: number;
  revokedAt: number | null;
}

/**
 * The level every agent of a bound host gets, acting for one person, when no
 * grant names that agent. A grant naming the agent always wins over it.
 */
export interface HostAgentDefault {
  id: string;
  connectionId: string;
  person: string;
  levelId: string;
  levelName: string | null;
  createdAt: number;
}

/**
 * Each binding the owner has not removed. `expired` marks a connection whose
 * grant has expired: nothing calls through it, but its host access stands
 * until it is revoked.
 */
export interface HostIdentityOverview {
  bindings: Array<
    HostIdentityBinding & {
      state: "active" | "expired";
      agents: HostAgentGrant[];
      defaults: HostAgentDefault[];
    }
  >;
}

/**
 * Whether a level given to a host agent, or to a person's other agents,
 * allows anything the connection's own level does not. That part never
 * reaches a call, which gets only what both allow. Null where it cannot
 * apply: a denial, or a connection whose access has expired.
 */
export interface HostLevelReach {
  beyondConnection: boolean | null;
}

/** {@link HostIdentityOverview} as the portal lists it, with each level's reach. */
export interface HostIdentityListing {
  bindings: Array<
    Omit<HostIdentityOverview["bindings"][number], "agents" | "defaults"> & {
      agents: Array<HostAgentGrant & HostLevelReach>;
      defaults: Array<HostAgentDefault & HostLevelReach>;
    }
  >;
}

/** A revoked agent grant, and whether the agent now gets its person's default. */
export interface HostAgentRevocation {
  onDefault: boolean;
}

export interface HostIdentityBindingInput {
  connectionId: string;
  issuer: string;
  audience: string;
  actorTokenId: string;
}

export interface HostIdentityUnbindInput {
  connectionId: string;
  actorTokenId: string;
}

/** `levelId: null` denies the agent any access, whatever the person's default. */
export interface HostAgentGrantCreateInput {
  connectionId: string;
  person: string;
  agent: string;
  levelId: string | null;
  actorTokenId: string;
}

/**
 * Revoke one agent's grant. While the person has a default the agent would
 * then get it, so the revocation is refused as `default-would-apply` unless
 * `fallback` says the default is meant.
 */
export interface HostAgentGrantRevokeInput {
  grantId: string;
  actorTokenId: string;
  fallback?: "default";
}

/** Set one person's default level on a bound connection, or clear it with `levelId: null`. */
export interface HostAgentDefaultInput {
  connectionId: string;
  person: string;
  levelId: string | null;
  actorTokenId: string;
}

export interface OAuthClientRegistration {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  grantTypes: string[];
  responseTypes: string[];
  tokenEndpointAuthMethod: OAuthClientAuthMethod;
  /** Returned exactly once by dynamic registration for confidential clients. */
  clientSecret: string | null;
  /** Where a `private_key_jwt` client publishes its signing keys; null for every other method. */
  jwksUri: string | null;
  /**
   * The one algorithm a `private_key_jwt` client's metadata document says it
   * signs with; null when the document names none, and for every other method.
   */
  tokenEndpointAuthSigningAlg: ClientAssertionAlgorithm | null;
  clientUri: string | null;
  createdAt: number;
}

/** Asymmetric JWS algorithms a `private_key_jwt` client may sign its assertion with. */
export type ClientAssertionAlgorithm = "RS256" | "PS256" | "ES256";

/**
 * How a client authenticates at the token and revocation endpoints. Dynamic
 * registration offers `none` and `client_secret_basic`; `private_key_jwt` is
 * reachable only through a Client ID Metadata Document that names a JWKS.
 */
export type OAuthClientAuthMethod = "none" | "client_secret_basic" | "private_key_jwt";

export type OAuthClientRegistrationInput = Omit<
  OAuthClientRegistration,
  | "clientId"
  | "createdAt"
  | "clientSecret"
  | "tokenEndpointAuthMethod"
  | "jwksUri"
  | "tokenEndpointAuthSigningAlg"
> & {
  /** Public clients remain the default for existing internal callers. */
  tokenEndpointAuthMethod?: "none" | "client_secret_basic";
};

export type OAuthClientMetadataDocument = Omit<
  OAuthClientRegistrationInput,
  "tokenEndpointAuthMethod"
> & { clientId: string } & (
    | { tokenEndpointAuthMethod: "none"; jwksUri: null; tokenEndpointAuthSigningAlg: null }
    | {
        tokenEndpointAuthMethod: "private_key_jwt";
        jwksUri: string;
        tokenEndpointAuthSigningAlg: ClientAssertionAlgorithm | null;
      }
  );

/**
 * A `private_key_jwt` client assertion the HTTP layer has already verified
 * against the keys published at `jwksUri`. Signature verification needs the
 * network, so it happens before the request reaches the writer; the writer
 * then only confirms this proof names the client, key set and signing
 * algorithm it has on record.
 */
export interface VerifiedClientAssertion {
  method: "private_key_jwt";
  clientId: string;
  jwksUri: string;
  /** The algorithm the assertion was signed with. */
  alg: ClientAssertionAlgorithm;
}

/** What a request presented to authenticate its client. At most one field is set. */
export interface OAuthClientCredentials {
  clientSecret?: string;
  clientAssertion?: VerifiedClientAssertion;
}

export type AuthorizationGrantSelection =
  | {
      kind: "new-principal";
      principalName: string;
      grantName: string;
      rules: AccessGrantRuleInput[];
      credentialLabel: string;
      expiresAt: number | null;
    }
  | {
      kind: "new-grant";
      principalId: string;
      grantName: string;
      rules: AccessGrantRuleInput[];
      credentialLabel: string;
      expiresAt: number | null;
    }
  | {
      kind: "existing-grant";
      grantId: string;
      credentialLabel: string;
    };

/**
 * The primitive a decided request remembers. A replacement is recorded on
 * its `existing-grant`: activating that credential revokes the grant's other
 * active sign-ins. No caller can ask for `replaces` directly.
 */
export type StoredAuthorizationGrantSelection =
  | Exclude<AuthorizationGrantSelection, { kind: "existing-grant" }>
  | (Extract<AuthorizationGrantSelection, { kind: "existing-grant" }> & { replaces?: true });

/**
 * What an older client sends to be connected: what it may do, and nothing
 * about where that lands. The gateway gives it a new connection named after
 * the client, on a new access level named after the client, carrying these
 * rules. It never joins an existing connection.
 */
export interface AuthorizationConnectSelection {
  kind: "connect";
  rules: AccessGrantRuleInput[];
  /** Defaults to the connection's name. */
  credentialLabel?: string;
}

/** A new connection, on a new access level with these rules or on an existing level. */
export interface AuthorizationNewConnectionSelection {
  kind: "new-connection";
  name: string;
  level:
    | { kind: "new"; name: string; rules: AccessGrantRuleInput[] }
    | { kind: "existing"; levelId: string; expectedLevelRevision: number };
}

/** A new sign-in for an existing connection, which retires its other sign-ins once used. */
export interface AuthorizationReplaceConnectionSelection {
  kind: "replace-connection";
  connectionId: string;
  expectedGrantRevision: number;
}

export type AuthorizationDecisionSelection =
  | AuthorizationGrantSelection
  | AuthorizationConnectSelection
  | AuthorizationNewConnectionSelection
  | AuthorizationReplaceConnectionSelection;

export type AuthorizationRequestStatus =
  "pending" | "approved" | "denied" | "code-issued" | "complete" | "expired";

export interface AuthorizationRequestPublic {
  id: string;
  status: AuthorizationRequestStatus;
  clientId: string;
  clientName: string;
  clientUri: string | null;
  redirectOrigin: string;
  userCode: string;
  resource: string;
  scope: string;
  createdAt: number;
  expiresAt: number;
  decisionAt: number | null;
  /** Integration-bound requests must retain privacy-reviewed Answer access. */
  requiresAnswer: boolean;
}

export interface AuthorizationRequestPortal extends AuthorizationRequestPublic {
  approvalId: string;
  selection: StoredAuthorizationGrantSelection | null;
}

export interface AccessAuthorizationNotificationEnqueueResult {
  requestId: string;
  expiresAt: number;
  deviceIds: import("@omnesis/types").DeviceId[];
}

export interface PrincipalAccessTokenInfo {
  accessTokenId: string;
  principalId: string;
  principalName: string;
  grantId: string;
  grantRevision: number;
  credentialId: string;
  oauthClientId: string;
  executionDeviceId: string | null;
  capabilities: AccessGrantCapability[];
  audience: string;
  scopes: string[];
  expiresAt: number;
}

export interface OAuthTokenSet {
  accessToken: string;
  refreshToken?: string;
  tokenType: "Bearer";
  expiresIn: number;
  scope: string;
}

export interface AuthorizationRequestCreateInput {
  clientId: string;
  redirectUri: string;
  state?: string;
  codeChallenge: string;
  resource: string;
  scope: string;
  /** One-use binding minted under an active OpenClaw/Hermes device credential. */
  executionBinding?: string;
  ttlMs?: number;
}

export interface ExecutionBindingCreateInput {
  deviceId: string;
  oauthClientId: string;
  harness: "openclaw" | "hermes";
}

export interface ExecutionBindingCreateResult {
  binding: string;
  expiresAt: number;
}

export type AuthorizationRequestDecisionInput = {
  approvalId: string;
  decision: "approve" | "deny";
  selection?: AuthorizationDecisionSelection;
  /** Legacy mobile reviews show only whole sources, omitting filtered accounts. */
  legacySourceReview?: boolean;
  actorTokenId: string;
};

export type OAuthTokenExchangeInput =
  | {
      grantType: "authorization_code";
      code: string;
      clientId: string;
      redirectUri: string;
      codeVerifier: string;
      clientSecret?: string;
      clientAssertion?: VerifiedClientAssertion;
      resource: string;
    }
  | {
      grantType: "refresh_token";
      refreshToken: string;
      clientId: string;
      clientSecret?: string;
      clientAssertion?: VerifiedClientAssertion;
      /** Optional on refresh; omission reuses the credential's bound audience. */
      resource?: string;
    };

export interface AccessGrantUpdateInput {
  expectedFilterRevisions?: Partial<Record<"direct" | "answer", number>>;
  grantId: string;
  expectedRevision: number;
  rules: AccessGrantRuleInput[];
  actorTokenId: string;
}

/** A new name for a live principal; the audit row names who asked. */
export interface AccessPrincipalRenameInput {
  principalId: string;
  name: string;
  actorTokenId: string;
}

export interface AccessGrantUpdateResult {
  grantId: string;
  revision: number;
  capabilities: AccessGrantCapability[];
}

export interface AccessLevelCreateInput {
  name: string;
  rules: AccessGrantRuleInput[];
  actorTokenId: string;
}

export interface AccessLevelUpdateInput {
  expectedFilterRevisions?: Partial<Record<"direct" | "answer", number>>;
  levelId: string;
  expectedRevision: number;
  name?: string;
  rules?: AccessGrantRuleInput[];
  actorTokenId: string;
}

export interface AccessLevelDeleteInput {
  levelId: string;
  actorTokenId: string;
}

/**
 * Move a connection onto an existing level, taking that level's rules, or
 * onto a new level that copies the connection's current rules. An expected
 * level revision refuses the move when the level changed since it was shown.
 */
export type AccessConnectionLevelInput = {
  connectionId: string;
  expectedGrantRevision: number;
  actorTokenId: string;
} & ({ levelId: string; expectedLevelRevision?: number } | { newLevel: { name: string } });

export interface AccessConnectionLevelResult {
  grant: AccessGrantUpdateResult;
  level: AccessLevelSummary;
}

/**
 * Put a paired device on an access level, or with `levelId: null` take it
 * off. A device on a level has the level's Answer rule applied to what it
 * asks over `/answer`; a device on none answers from every source under the
 * default privacy policy. An expected level revision refuses the change when
 * the level changed since it was shown.
 */
export interface AccessDeviceLevelInput {
  deviceId: string;
  levelId: string | null;
  expectedLevelRevision?: number;
  actorTokenId: string;
}

export interface AccessDeviceLevelResult {
  deviceId: string;
  /** The level the device is now on; null when it is on none. */
  level: AccessLevelSummary | null;
}

export type AccessRevocationInput =
  | { kind: "credential"; id: string; actorTokenId: string }
  /**
   * A connection as the owner sees it: the credential, and with it the grant
   * and the agent when this was the last live thing under each. What is left
   * behind is what the owner would have had to find and revoke by hand.
   */
  | { kind: "connection"; id: string; actorTokenId: string }
  /**
   * An access profile as the owner sees it: the grant, and with it the agent
   * when this was the last live profile it held.
   */
  | { kind: "profile"; id: string; actorTokenId: string }
  | { kind: "grant"; id: string; actorTokenId: string }
  | { kind: "principal"; id: string; actorTokenId: string }
  | {
      kind: "token";
      token: string;
      clientId: string;
      clientSecret?: string;
      clientAssertion?: VerifiedClientAssertion;
    };

/** A request awaiting the operator's decision, as the overview lists it. */
export interface PendingAuthorizationRequest {
  id: string;
  clientName: string;
  userCode: string;
  createdAt: number;
  expiresAt: number;
}

export interface AccessOverview {
  sourceFilters?: { enabled: boolean };
  /** Undecided, unexpired requests, newest first, for the client's waiting banner. */
  pendingRequests: PendingAuthorizationRequest[];
  sources: Array<{
    id: string;
    name: string;
    icon: string | null;
    available: boolean;
    sourceType?: string;
    /** The account's source declares a field a filter can match on. */
    filterable?: boolean;
  }>;
  policyFamilies: Array<{
    id: string;
    name: string;
    revision: string;
    deletionBlockedReason?: string | null;
  }>;
  defaultPolicyFamilyId?: string;
  /** Transitional alias for clients built against the first V2 draft. */
  privacyPolicies?: Array<{ id: string; name: string; revision: string }>;
  /** Live access levels, sorted by name without regard to case. */
  levels: AccessLevelSummary[];
  principals: Array<
    AccessPrincipal & {
      grants: Array<
        AccessGrant & {
          /** Canonical wire representation; capabilities remains a compatibility alias. */
          rules: AccessGrantRule[];
          credentials: PrincipalCredential[];
        }
      >;
    }
  >;
}

/** One grant as the overview lists it: its rules on the wire, and its credentials. */
export type AccessGrantSummary = AccessOverview["principals"][number]["grants"][number];

/** A named, reusable set of rules that every member connection carries. */
export interface AccessLevelSummary {
  id: string;
  name: string;
  revision: number;
  rules: AccessGrantRule[];
  /** Live connections on this level. */
  connectionCount: number;
  /** Paired, unrevoked devices whose `/answer` requests use this level. */
  devices: Array<{ id: string; name: string; kind: string }>;
  createdAt: number;
  updatedAt: number;
}

/**
 * What an approver is offered for a pending request: names for a new
 * connection and a new level, and the most relevant live connection from the
 * same app. The match only informs the choice; nothing is joined unless the
 * approver picks an existing level or a replacement explicitly.
 */
export interface AccessConnectionProposal {
  defaultName: string;
  defaultLevelName: string;
  match: null | {
    connectionId: string;
    connectionName: string;
    /**
     * `device`: a live sign-in bound to the request's execution device.
     * `client`: the newest live sign-in of the same registered OAuth client.
     * `name`: the newest live sign-in of a client registered under the same name.
     */
    matchedBy: "device" | "client" | "name";
    levelId: string | null;
    grant: AccessGrantSummary;
  };
  recommended: "existing-level" | "new-level" | "replace";
}
