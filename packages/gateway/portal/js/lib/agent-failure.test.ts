// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { en } from "../i18n/en.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { agentFailureCause } from "./agent-failure.js";

const MODEL = "/portal/settings/models/agent";
const SERVICE = "/portal/settings/models/backends";

describe("agentFailureCause", () => {
  it.each([
    [{ code: "http_api_error", provider: { status: 401 } }, "keyRefused", SERVICE],
    [{ code: "http_api_error", provider: { status: 403 } }, "keyRefused", SERVICE],
    [{ code: "codex_not_authenticated" }, "keyRefused", SERVICE],
    [{ code: "http_api_error", provider: { status: 402 } }, "outOfCredit", SERVICE],
    [{ code: "http_api_error", provider: { status: 429, code: "insufficient_quota" } }, "outOfCredit", SERVICE],
    [{ code: "http_api_error", provider: { status: 404 } }, "modelGone", MODEL],
    [{ code: "http_api_error", message: "No such model (HTTP 404)." }, "modelGone", MODEL],
    [{ code: "model_unavailable" }, "modelUnusable", MODEL],
    [
      { code: "SERVICE_UNAVAILABLE", message: 'Agent unresolved: Unknown backend "acme" in assignment "acme/acme-large"' },
      "modelUnusable",
      MODEL,
    ],
    [{ code: "anthropic_usage_limited", provider: { status: 429 } }, "usageLimit", MODEL],
    [{ code: "http_api_error", provider: { status: 429 } }, "tooManyRequests", null],
    [{ code: "http_api_error", provider: { status: 503 } }, "noAnswer", null],
    [{ code: "http_request_error" }, "unreachable", null],
    [{ code: "http_request_timeout" }, "timeout", null],
    [{ code: "http_stream_error" }, "cutOff", null],
  ])("%o is %s", (failure, cause, settingsPath) => {
    expect(agentFailureCause(failure)).toEqual({ cause, settingsPath });
    expect(en).toHaveProperty([`agent.failure.${cause}`]);
  });

  it("leaves a failure it does not know to the gateway's own sentence", () => {
    expect(agentFailureCause({ code: "send_failed", message: "The message could not be sent." })).toBeNull();
    expect(agentFailureCause(undefined)).toBeNull();
  });
});
