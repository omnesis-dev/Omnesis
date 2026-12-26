// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * AnthropicCompleter — API-based text generation via Anthropic Messages API.
 * The sampling temperature goes through `AnthropicTemperature`, which stops
 * sending it once a model refuses it.
 */

import {
  AnthropicOneShot,
  AnthropicTemperature,
  applyShape,
  responseText,
  samplingClient,
  withTemperature,
  type OneShotCapabilities,
} from "./anthropic-messages.js";
import type Anthropic from "@anthropic-ai/sdk";
import type { CompleteCapability, CompletionImage, CompletionOptions } from "@omnesis/core";

/** The user turn: plain text, or pictures followed by the text about them. */
function userContent(
  prompt: string,
  images: readonly CompletionImage[],
): string | Anthropic.ContentBlockParam[] {
  if (images.length === 0) return prompt;
  return [
    ...images.map((image): Anthropic.ImageBlockParam => ({
      type: "image",
      source: {
        type: "base64",
        media_type: image.mimeType as Anthropic.Base64ImageSource["media_type"],
        data: Buffer.from(image.bytes).toString("base64"),
      },
    })),
    { type: "text", text: prompt },
  ];
}

export class AnthropicCompleter implements CompleteCapability {
  readonly name = "anthropic";
  readonly modelId: string;
  private client: Anthropic;
  private readonly temperature = new AnthropicTemperature();
  private readonly oneShot: AnthropicOneShot;

  /** `capabilities`: what the Models API reports the model accepts, when the catalog has it. */
  constructor(modelId: string, apiKey: string, capabilities?: OneShotCapabilities) {
    this.modelId = modelId;
    this.client = samplingClient({ apiKey });
    this.oneShot = new AnthropicOneShot(capabilities);
  }

  async complete(prompt: string, opts?: CompletionOptions): Promise<string> {
    return (await this.completeWithUsage(prompt, opts)).text;
  }

  /** The reply and the tokens it cost, so a caller can record its spend. */
  async completeWithUsage(
    prompt: string,
    opts?: CompletionOptions,
  ): Promise<{
    text: string;
    usage: { promptTokens: number; completionTokens: number } | null;
    truncated?: boolean;
  }> {
    opts?.signal?.throwIfAborted();
    const request = {
      model: this.modelId,
      max_tokens: opts?.maxTokens ?? 150,
      // Anthropic's API caps `stop_sequences` at 4 entries and rejects the
      // request outright past that, so truncate rather than fail a call whose
      // caller legitimately passed more.
      ...(opts?.stop && opts.stop.length > 0 ? { stop_sequences: [...opts.stop].slice(0, 4) } : {}),
      messages: [{ role: "user" as const, content: userContent(prompt, opts?.images ?? []) }],
    };
    const response = await this.oneShot.send((shape) =>
      this.temperature.send(opts?.temperature ?? 0.3, (temperature) =>
        this.client.messages.create(
          withTemperature(applyShape(request, shape), temperature),
          ...(opts?.signal ? [{ signal: opts.signal }] : []),
        ),
      ),
    );
    const usage = response.usage
      ? {
          promptTokens:
            response.usage.input_tokens +
            (response.usage.cache_read_input_tokens ?? 0) +
            (response.usage.cache_creation_input_tokens ?? 0),
          completionTokens: response.usage.output_tokens,
        }
      : null;
    return {
      text: responseText(response),
      usage,
      ...(response.stop_reason === "max_tokens" ? { truncated: true } : {}),
    };
  }

  async dispose(): Promise<void> {
    // No-op — stateless HTTP client
  }
}
