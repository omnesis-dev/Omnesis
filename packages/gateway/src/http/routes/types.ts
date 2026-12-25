// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Hono } from "hono";
import type { DeviceId, Scope, TokenId } from "@omnesis/types";
import type { RequestContext } from "../request-context.js";
import type { WsUpgradeAuth } from "../../ws.js";
import type { AccessGrantCapability } from "../../access/types.js";
import type { StepUps } from "../step-up.js";

interface AuthContextBase {
  deviceId: DeviceId | null;
  tokenId: TokenId | null;
  scopes: Scope[];
}

export interface BearerAuthContext extends AuthContextBase {
  authMethod: "bearer";
}

export interface PortalSessionAuthContext extends AuthContextBase {
  authMethod: "portal-session";
  deviceId: null;
  /**
   * The device whose token the session was opened with. A session speaks for
   * no device, but it asks `/answer` with that device's credential, so the
   * device's access level governs those answers exactly as it governs the
   * token itself.
   */
  credentialDeviceId: DeviceId | null;
  /** Synchronizer token derived from the opaque session id. */
  csrfToken: string;
}

export interface PrincipalOAuthAuthContext extends AuthContextBase {
  authMethod: "principal-oauth";
  deviceId: null;
  tokenId: null;
  accessTokenId: string;
  principalId: string;
  principalName: string;
  grantId: string;
  grantRevision: number;
  credentialId: string;
  oauthClientId: string;
  executionDeviceId: string | null;
  capabilities: AccessGrantCapability[];
  expiresAt: number;
}

export type AuthContext = BearerAuthContext | PortalSessionAuthContext | PrincipalOAuthAuthContext;

export type AppEnv = {
  Variables: {
    auth: AuthContext;
    requestId: string;
    ctx: RequestContext;
    wsAuth: WsUpgradeAuth;
    wsClientIp: string;
    /** Set wherever step-up is mounted; see `step-up.ts`. */
    stepUps: StepUps | undefined;
    /** Whether a device is a phone the owner paired and has not revoked; see `scope.ownerAdmin()`. */
    isOwnerPhone: ((deviceId: string) => boolean) | undefined;
    /**
     * The request may sign in through the home-network address it used; set by
     * `homeSignInMiddleware` (see `remote-access/mcp-addresses.ts`).
     */
    homeSignIn: boolean | undefined;
  };
};

export type RouteApp = Hono<AppEnv>;
