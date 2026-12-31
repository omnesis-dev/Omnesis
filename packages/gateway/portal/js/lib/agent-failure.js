// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Why an answer failed, named by its cause, and the settings page that puts it
// right. The desktop apps sort the same failures into the same causes
// (`packages/desktop-ui/src/screens/ask/failures.ts`).

const MODEL_UNUSABLE = new Set([
  "remote_inference_disabled",
  "model_not_allowed",
  "model_unavailable",
  "no_model",
  "model_not_configured",
  "agent_unconfigured",
]);

/** How the gateway starts its refusal when the assistant's chosen model cannot be found. */
const UNRESOLVED = /^Agent unresolved:/;

/** Codes that say more than the HTTP status they came with. */
const LIMITED = /^(?:anthropic|codex|claude_code)_usage_limited$/;
const SIGNED_OUT = /^(?:codex|claude_code)_not_authenticated$/;

const CAUSE_BY_CODE = {
  context_window_exceeded: "tooLong",
  session_busy: "conversationBusy",
  output_truncated: "truncated",
  http_api_error: "noAnswer",
  anthropic_api_error: "noAnswer",
  http_protocol_mismatch: "noAnswer",
  provider_error: "noAnswer",
  agent_unavailable: "noAnswer",
  http_empty_response: "noAnswer",
  http_request_error: "unreachable",
  http_request_timeout: "timeout",
  http_stream_error: "cutOff",
  anthropic_stream_error: "cutOff",
};

/** What the service's own refusal means, by HTTP status. */
const CAUSE_BY_STATUS = {
  401: "keyRefused",
  402: "outOfCredit",
  403: "keyRefused",
  404: "modelGone",
  429: "tooManyRequests",
};

/** Where each cause the owner can settle is settled. */
const SETTINGS_PATH = {
  modelUnusable: "/portal/settings/models/agent",
  modelGone: "/portal/settings/models/agent",
  usageLimit: "/portal/settings/models/agent",
  keyRefused: "/portal/settings/models/backends",
  outOfCredit: "/portal/settings/models/backends",
};

/** The status a failure stands for. A used-up account is also reported as too many requests. */
function statusOf({ code, message, provider }) {
  if ([provider?.code, provider?.type].includes("insufficient_quota")) return 402;
  if (SIGNED_OUT.test(code ?? "")) return 401;
  // A failure read back from the conversation's text carries the status only there.
  return Number(provider?.status ?? /\(HTTP (\d{3})\)/.exec(message ?? "")?.[1]);
}

/**
 * The cause of a failed turn (an `agent.failure.*` key), and the settings page
 * that puts it right, if one does. Null for a failure with no cause known here,
 * which keeps the gateway's own sentence.
 */
export function agentFailureCause(failure) {
  const code = failure?.code;
  if (!code) return null;
  const cause = MODEL_UNUSABLE.has(code) || UNRESOLVED.test(failure.message ?? "")
    ? "modelUnusable"
    : LIMITED.test(code)
      ? "usageLimit"
      : (CAUSE_BY_STATUS[statusOf(failure)] ?? CAUSE_BY_CODE[code]);
  if (!cause) return null;
  return { cause, settingsPath: SETTINGS_PATH[cause] ?? null };
}
