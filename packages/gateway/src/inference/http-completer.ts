// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  createLogger,
  fetchWithInferenceUrlPolicy,
  normalizeApiPathPrefix,
  rateLimitRetryDelayMs,
  retryRateLimitedRequest,
  stripThinkTags,
  type CompleteCapability,
  type CompletionImage,
  type CompletionOptions,
  type ConfidentialInferenceConfig,
} from "@omnesis/core";
import {
  modelReasoningRequestFields,
  outputBudgetForSelectedReasoning,
  preferredReasoningWireProtocol,
  type ReasoningWireProtocol,
} from "@omnesis/agent";
import { readBoundedResponseBytes } from "@omnesis/source-sdk";
import type { ModelBehaviorValues, ModelControls } from "@omnesis/core/models";

const log = createLogger("inference:http-completer");

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Budget used when retrying a reasoning model. Reasoning/thinking models bill
 * hidden chain-of-thought against the completion-token budget before any
 * visible content, so the small completion budget (~90–150) is exhausted on
 * reasoning alone and the answer comes back empty. A few thousand tokens lets
 * the visible answer through; the retry only fires for reasoning models.
 */
const REASONING_RETRY_TOKENS = 2048;

interface ChatCompletionResponse {
  choices: Array<{
    message: { content?: string | null };
    finish_reason: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

interface ResponsesCompletionResponse {
  output_text?: string;
  output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
  usage?: { input_tokens?: number; output_tokens?: number };
  /** `incomplete` when the output budget ran out. */
  status?: string;
}

/** Decoded token usage of one (possibly retried) completion call. */
interface HttpCompletionUsage {
  promptTokens: number;
  completionTokens: number;
  /** Optional reported subsets of promptTokens; absent means unknown. */
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}

/** Text + usage of one completion. `usage` is null when the server sent none. */
export interface HttpCompletion {
  text: string;
  usage: HttpCompletionUsage | null;
  /** The output budget ran out before the model was done. */
  truncated?: boolean;
}

/** The most of one reply that is read; the longest completion asked for here is a small part of it. */
const MAX_REPLY_BYTES = 4 * 1024 * 1024;

/** The server answered a completion request with an error status. */
export class HttpCompletionError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** How long the server asked to be left alone, when it said. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "HttpCompletionError";
  }
}

/** The server answered with success and something other than a completion. */
export class UnreadableReplyError extends Error {
  constructor(what: string) {
    super(`HTTP completer: ${what}`);
    this.name = "UnreadableReplyError";
  }
}

/** A picture as the data URL both OpenAI-compatible request shapes take. */
export function imageDataUrl(image: CompletionImage): string {
  return `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString("base64")}`;
}

/** The user turn of a chat completion: plain text, or pictures followed by the text about them. */
function chatContent(prompt: string, images: readonly CompletionImage[]): unknown {
  if (images.length === 0) return prompt;
  return [
    ...images.map((image) => ({ type: "image_url", image_url: { url: imageDataUrl(image) } })),
    { type: "text", text: prompt },
  ];
}

/** The same turn as the Responses API's `input`. */
function responsesInput(prompt: string, images: readonly CompletionImage[]): unknown {
  if (images.length === 0) return prompt;
  return [
    {
      role: "user",
      content: [
        ...images.map((image) => ({ type: "input_image", image_url: imageDataUrl(image) })),
        { type: "input_text", text: prompt },
      ],
    },
  ];
}

/**
 * CompleteCapability backed by an OpenAI-compatible `/v1/chat/completions`
 * endpoint. Used for HTTP-backed single-shot completions (vLLM, Ollama,
 * llama-server, etc.).
 */
export class HttpCompleter implements CompleteCapability {
  readonly name = "http";
  readonly modelId: string;
  private baseUrl: string;
  private apiPathPrefix: string;
  private timeoutMs: number;
  private apiKey?: string;
  private allowRemoteInference: boolean;
  private readonly confidential?: ConfidentialInferenceConfig;
  private readonly modelControls?: ModelControls;
  private readonly modelBehavior?: ModelBehaviorValues;
  private readonly protocol: ReasoningWireProtocol;
  /** Whether the server takes a request that asks for no thinking, once one has told. */
  private takesWithoutThinking: boolean | undefined;

  constructor(opts: {
    baseUrl: string;
    model: string;
    apiPathPrefix?: string;
    timeoutMs?: number;
    apiKey?: string;
    allowRemoteInference?: boolean;
    /** Set when the backend is confidential: requests go only to its verified enclave, sealed. */
    confidential?: ConfidentialInferenceConfig;
    protocol?: ReasoningWireProtocol;
    modelControls?: ModelControls;
    modelBehavior?: ModelBehaviorValues;
  }) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.apiPathPrefix = normalizeApiPathPrefix(opts.apiPathPrefix);
    this.modelId = opts.model;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.apiKey = opts.apiKey;
    this.allowRemoteInference = opts.allowRemoteInference === true;
    this.confidential = opts.confidential;
    this.modelControls = opts.modelControls;
    this.modelBehavior = opts.modelBehavior;
    this.protocol =
      opts.protocol ??
      preferredReasoningWireProtocol(opts.baseUrl, opts.modelControls, opts.modelBehavior) ??
      "chat-completions";
  }

  async complete(prompt: string, opts?: CompletionOptions): Promise<string> {
    return (await this.completeWithUsage(prompt, opts)).text;
  }

  /**
   * Like {@link complete}, but also returns the token usage the server
   * reported (the OpenAI `usage` field), summed across the internal
   * reasoning-model retry when it fires. `usage` is null when the server
   * reports none. Cost-accounted consumers (the entailment verifier) use
   * this; plain-text consumers keep calling `complete`.
   */
  async completeWithUsage(prompt: string, opts?: CompletionOptions): Promise<HttpCompletion> {
    opts?.signal?.throwIfAborted();
    const images = opts?.images ?? [];
    const messages = [{ role: "user", content: chatContent(prompt, images) }];
    const maxTokens = outputBudgetForSelectedReasoning(
      opts?.maxTokens ?? 150,
      undefined,
      this.modelBehavior?.reasoningBudgetTokens,
    );
    if (this.protocol === "responses") {
      return this.completeViaResponses(
        responsesInput(prompt, images),
        maxTokens,
        images.length > 0,
        opts?.signal,
      );
    }
    let reasoningFields = modelReasoningRequestFields(
      this.modelControls,
      this.modelBehavior,
      "chat-completions",
    );
    const withoutThinking =
      opts?.withoutThinking === true &&
      this.takesWithoutThinking !== false &&
      Object.keys(reasoningFields).length === 0;
    if (withoutThinking) reasoningFields = { reasoning_effort: "none" };

    // Preferred shape — accepted by the vast majority of chat models.
    const primary: Record<string, unknown> = {
      model: this.modelId,
      messages,
      max_tokens: maxTokens,
      temperature: opts?.temperature ?? 0.3,
      ...reasoningFields,
    };
    if (opts?.stop && opts.stop.length > 0) {
      primary.stop = [...opts.stop];
    }

    // Budget for the reasoning-model retry: never below the caller's request.
    const reasoningBudget = Math.max(maxTokens, REASONING_RETRY_TOKENS);

    let res = await this.post(primary, opts?.signal);

    // Servers that do not know the field, and models that always think, refuse it.
    // From one that took it before, a refusal is about something else.
    if (withoutThinking && res.ok) {
      this.takesWithoutThinking = true;
    } else if (
      withoutThinking &&
      this.takesWithoutThinking === undefined &&
      (res.status === 400 || res.status === 422)
    ) {
      reasoningFields = {};
      delete primary.reasoning_effort;
      await res.body?.cancel().catch(() => {});
      res = await this.post(primary, opts?.signal);
      if (res.ok) this.takesWithoutThinking = false;
    }

    // Reasoning models (OpenAI o-series, GPT-5, …) reject `max_tokens` and a
    // non-default `temperature` with a 400. Retry once with the shape they
    // accept — `max_completion_tokens`, default temperature, no `stop` — and a
    // budget large enough to fit hidden reasoning tokens before the visible
    // answer, so they work without Omnesis having to recognize which they are.
    let bumpedBudget = false;
    if (res.status === 400) {
      res = await this.post(
        {
          model: this.modelId,
          messages,
          max_completion_tokens: reasoningBudget,
          ...reasoningFields,
        },
        opts?.signal,
      );
      bumpedBudget = true;
    }

    if (!res.ok) {
      // Never put the upstream response body in the thrown/logged error: a
      // malicious or misconfigured backend can echo the submitted prompt
      // (which carries the user's query) back in its 4xx/5xx body, which would
      // then persist in logs. Drain the body but report only metadata.
      await this.throwHttpError(res);
    }

    // Sum reported usage across the primary call and any internal retry —
    // every billed call counts, not just the one whose text is returned.
    let usage: HttpCompletionUsage | null = null;
    const addUsage = (j: ChatCompletionResponse): void => {
      if (!j.usage) return;
      usage = {
        promptTokens: (usage?.promptTokens ?? 0) + (j.usage.prompt_tokens ?? 0),
        completionTokens: (usage?.completionTokens ?? 0) + (j.usage.completion_tokens ?? 0),
      };
    };

    // A reply about pictures must be a completion: an empty text would be kept
    // as the picture's description. Elsewhere such a reply is no text.
    const strict = images.length > 0;
    let json = await this.readReply<ChatCompletionResponse>(res, strict);
    let content = chatText(json, strict);
    addUsage(json);

    // Some reasoning models accept the request (HTTP 200) but spend the whole
    // budget on hidden chain-of-thought (or an inline <think> block), returning
    // empty content with finish_reason "length". Re-issue once with the larger
    // budget so query expansion isn't silently disabled. (Skip if we already
    // bumped the budget on the 400 path.)
    if (
      !bumpedBudget &&
      stripThinkTags(content).trim() === "" &&
      json.choices?.[0]?.finish_reason === "length"
    ) {
      const retry = await this.post(
        {
          model: this.modelId,
          messages,
          max_completion_tokens: reasoningBudget,
          ...reasoningFields,
        },
        opts?.signal,
      );
      if (retry.ok) {
        json = await this.readReply<ChatCompletionResponse>(retry, strict);
        content = chatText(json, strict);
        addUsage(json);
      }
    }

    const truncated = json.choices?.[0]?.finish_reason === "length";
    // Strip inline <think>…</think> reasoning so it never reaches the expansion
    // parser (it has no labels and would just be discarded as noise anyway).
    content = stripThinkTags(content);
    log.debug(`HTTP completion: model=${this.modelId} tokens=${content.length}`);
    return { text: content, usage, ...(truncated ? { truncated } : {}) };
  }

  private async completeViaResponses(
    input: unknown,
    maxTokens: number,
    strict: boolean,
    signal?: AbortSignal,
  ): Promise<HttpCompletion> {
    const reasoningFields = modelReasoningRequestFields(
      this.modelControls,
      this.modelBehavior,
      "responses",
    );
    const res = await this.postTo(
      "responses",
      {
        model: this.modelId,
        input,
        max_output_tokens:
          Object.keys(reasoningFields).length > 0
            ? Math.max(maxTokens, REASONING_RETRY_TOKENS)
            : maxTokens,
        ...reasoningFields,
      },
      signal,
    );
    if (!res.ok) await this.throwHttpError(res);

    const json = await this.readReply<ResponsesCompletionResponse>(res, strict);
    if (strict && typeof json.output_text !== "string" && !Array.isArray(json.output)) {
      throw new UnreadableReplyError("the reply holds no completion");
    }
    const text =
      json.output_text ??
      json.output
        ?.flatMap((item) => item.content ?? [])
        .filter((item) => item.type === "output_text" && typeof item.text === "string")
        .map((item) => item.text ?? "")
        .join("") ??
      "";
    const usage = json.usage
      ? {
          promptTokens: json.usage.input_tokens ?? 0,
          completionTokens: json.usage.output_tokens ?? 0,
        }
      : null;
    const content = stripThinkTags(text);
    log.debug(`HTTP completion: model=${this.modelId} tokens=${content.length}`);
    return { text: content, usage, ...(json.status === "incomplete" ? { truncated: true } : {}) };
  }

  private async post(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    return this.postTo("chat/completions", body, signal);
  }

  private async postTo(
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Response> {
    signal?.throwIfAborted();
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) headers["Authorization"] = `Bearer ${this.apiKey}`;
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    return retryRateLimitedRequest(
      () =>
        fetchWithInferenceUrlPolicy(
          `${this.baseUrl}${this.apiPathPrefix}/${path}`,
          {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: deadline,
          },
          { allowRemoteInference: this.allowRemoteInference, confidential: this.confidential },
        ),
      {
        signal: deadline,
        onRetry: ({ attempt, delayMs }) =>
          log.warn(
            `completion rate-limited for model=${this.modelId}; ` +
              `retrying attempt ${attempt} after ${delayMs}ms`,
          ),
      },
    );
  }

  /**
   * The object a successful reply holds. An error some gateways send with a
   * success status is thrown as the error it is when `strict`.
   */
  private async readReply<T>(res: Response, strict: boolean): Promise<T> {
    if (!strict) return (await res.json()) as T;
    const bytes = await readBoundedResponseBytes(res, MAX_REPLY_BYTES);
    if (!bytes) throw new UnreadableReplyError(`the reply is over ${MAX_REPLY_BYTES} bytes`);
    let json: unknown;
    try {
      json = JSON.parse(Buffer.from(bytes).toString("utf8"));
    } catch {
      throw new UnreadableReplyError("the reply is not JSON");
    }
    if (typeof json !== "object" || json === null || Array.isArray(json)) {
      throw new UnreadableReplyError("the reply is not an object");
    }
    const code = (json as { error?: { code?: unknown } | null }).error?.code;
    if (typeof code === "number" && code >= 400 && code < 600) {
      throw new HttpCompletionError(
        code,
        `HTTP completer ${code} in a ${res.status} reply (model=${this.modelId})`,
        rateLimitRetryDelayMs(res.headers),
      );
    }
    return json as T;
  }

  private async throwHttpError(res: Response): Promise<never> {
    const bytes = await readBoundedResponseBytes(res, MAX_REPLY_BYTES).catch(() => null);
    const contentType = res.headers.get("content-type") ?? "?";
    throw new HttpCompletionError(
      res.status,
      `HTTP completer ${res.status} (model=${this.modelId}, ${bytes?.length ?? "unread"} bytes, ${contentType})`,
      rateLimitRetryDelayMs(res.headers),
    );
  }

  async dispose(): Promise<void> {}
}

/** The text of a chat completion, '' when the model gave none. */
function chatText(json: ChatCompletionResponse, strict: boolean): string {
  if (!strict) return json.choices?.[0]?.message?.content ?? "";
  if (!Array.isArray(json.choices)) {
    throw new UnreadableReplyError("the reply holds no completion");
  }
  const content: unknown = json.choices[0]?.message?.content ?? "";
  if (typeof content !== "string") throw new UnreadableReplyError("the reply's text is not text");
  return content;
}
