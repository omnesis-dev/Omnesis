// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { bodyLimit } from "hono/body-limit";
import { GATEWAY_PROOF_PATH } from "@omnesis/provider-web/gateway-proof";
import { DeviceId } from "@omnesis/types";
import { gatewayProofRateLimiter } from "../../rate-limit.js";
import { gatewayProofBody } from "../schemas/index.js";
import { scope } from "../scope.js";
import { validateJson } from "../validate.js";
import { clientIp } from "./admin/internals.js";
import type { RouteApp } from "./types.js";

/**
 * Proves to a paired browser which gateway this is; see
 * `@omnesis/provider-web/gateway-proof`. Public, because the browser asks before
 * it trusts the address with a credential. A device this gateway does not know,
 * or no longer trusts, gets one and the same refusal.
 */
export function mountGatewayProofRoute(
  app: RouteApp,
  prove: (deviceId: DeviceId, nonce: string) => string[],
): void {
  const limiter = gatewayProofRateLimiter();
  app.post(
    GATEWAY_PROOF_PATH,
    scope.public(),
    bodyLimit({ maxSize: 1_024 }),
    validateJson(gatewayProofBody),
    (c) => {
      c.header("Cache-Control", "no-store");
      if (limiter.consume(clientIp(c))) {
        return c.json({ error: "Too many requests" }, 429, { "Retry-After": "60" });
      }
      const { deviceId, nonce } = c.req.valid("json");
      const proofs = prove(DeviceId(deviceId), nonce);
      return proofs.length > 0 ? c.json({ proofs }) : c.json({ error: "Not found" }, 404);
    },
  );
}
