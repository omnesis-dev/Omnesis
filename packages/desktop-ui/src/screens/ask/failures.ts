// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { FailurePayload } from "./events.js";

/** Why an answer failed, in the owner's words, with the technical reason kept apart. */
export interface TurnFailure {
  readonly message: string;
  /** What puts it right in the AI settings: another model, or the service's own key or account. */
  readonly remedy?: "model" | "service";
  readonly details: string;
}

const MODEL_CODES = new Set([
  "remote_inference_disabled",
  "model_not_allowed",
  "model_unavailable",
  "no_model",
  "model_not_configured",
  "agent_unconfigured",
]);

const NO_ANSWER = "Your AI model’s service didn’t answer. Try again, or choose another model.";
const LIMIT_REACHED =
  "Your AI service has reached its usage limit. Try again later, or choose another model.";
const UNREACHABLE =
  "Omnesis couldn’t reach your AI model’s service. Check your internet connection, then ask again.";

const SENTENCES: Readonly<Record<string, string>> = {
  context_window_exceeded:
    "This conversation is too long for your AI model. Start a new conversation to continue.",
  session_busy: "This conversation is still working on another question. Try again in a moment.",
  output_truncated: "The answer was cut off before it finished. Try asking again.",
  http_api_error: NO_ANSWER,
  anthropic_api_error: NO_ANSWER,
  http_protocol_mismatch: NO_ANSWER,
  provider_error: NO_ANSWER,
  agent_unavailable: NO_ANSWER,
  http_empty_response: NO_ANSWER,
  http_request_error: UNREACHABLE,
  http_request_timeout:
    "Your AI model took too long to answer. Try again, or choose another model.",
  http_stream_error: "The connection to your AI model was cut off. Try asking again.",
  anthropic_stream_error: "The connection to your AI model was cut off. Try asking again.",
  anthropic_usage_limited: LIMIT_REACHED,
  codex_usage_limited: LIMIT_REACHED,
};

/** What the service's own refusal means; the ones the owner settles with the service or in Settings. */
const REFUSALS: Readonly<Record<number, string>> = {
  401: "Your AI service didn’t accept its key or sign-in. Update it in Settings, then ask again.",
  402: "Your AI service says your account is out of credit. Add credit there, or choose another model.",
  403: "Your AI service didn’t accept its key or sign-in. Update it in Settings, then ask again.",
  404: "Your AI service no longer offers this model. Choose another model, then ask again.",
};
const BUSY = "Your AI service is receiving too many requests. Wait a moment, then ask again.";

export function turnFailure({ code = "", message, provider }: FailurePayload): TurnFailure {
  // An answer read back from the library's history carries the status only in its message.
  const status = Number(provider?.status ?? /\(HTTP (\d{3})\)/.exec(message ?? "")?.[1]);
  const refusal = REFUSALS[status];
  const unusable = MODEL_CODES.has(code);
  const remedy = unusable || status === 404 ? ("model" as const) : refusal && ("service" as const);
  const reasons = [
    message,
    code,
    provider?.status && `HTTP ${provider.status}`,
    provider?.code ?? provider?.type,
    provider?.param && `param=${provider.param}`,
    provider?.requestId && `request ${provider.requestId}`,
  ].filter((reason): reason is string => typeof reason === "string" && reason !== "");
  return {
    message: unusable
      ? "Your AI model can’t answer this conversation."
      : (refusal ??
        (status === 429 ? BUSY : SENTENCES[code]) ??
        "Omnesis couldn’t finish this answer. Try asking again."),
    ...(remedy ? { remedy } : {}),
    details: [...new Set(reasons)].join(" · "),
  };
}
