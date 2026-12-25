// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { FailurePayload } from "./events.js";

/** Why an answer failed, in the owner's words, with the technical reason kept apart. */
export interface TurnFailure {
  readonly message: string;
  /** Choosing another model is what helps. */
  readonly needsModel: boolean;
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

const SENTENCES: Readonly<Record<string, string>> = {
  context_window_exceeded:
    "This conversation is too long for your AI model. Start a new conversation to continue.",
  session_busy: "This conversation is still working on another question. Try again in a moment.",
  output_truncated: "The answer was cut off before it finished. Try asking again.",
  http_api_error: "Your AI model’s service didn’t answer. Try again, or choose another model.",
  provider_error: "Your AI model’s service didn’t answer. Try again, or choose another model.",
  agent_unavailable: "Your AI model’s service didn’t answer. Try again, or choose another model.",
};

export function turnFailure({ code = "", message, provider }: FailurePayload): TurnFailure {
  const needsModel = MODEL_CODES.has(code);
  const reasons = [
    message,
    code,
    provider?.status && `HTTP ${provider.status}`,
    provider?.code ?? provider?.type,
    provider?.param && `param=${provider.param}`,
    provider?.requestId && `request ${provider.requestId}`,
  ].filter((reason): reason is string => typeof reason === "string" && reason !== "");
  return {
    message: needsModel
      ? "Your AI model can’t answer this conversation."
      : (SENTENCES[code] ?? "Omnesis couldn’t finish this answer. Try asking again."),
    needsModel,
    details: [...new Set(reasons)].join(" · "),
  };
}
