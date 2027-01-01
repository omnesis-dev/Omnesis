// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import type { AuthContext } from "./routes/types.js";

/** An opaque rendezvous for two tabs of one portal login. Neither the
 * session cookie nor its synchronizer token crosses into the agent. */
export function inspectionSession(auth: AuthContext): string | undefined {
  if (auth.authMethod !== "portal-session" || !auth.csrfToken) return undefined;
  return createHash("sha256").update("brain-inspect:").update(auth.csrfToken).digest("base64url");
}
