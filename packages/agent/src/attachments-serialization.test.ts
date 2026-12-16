// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { convertHistoryToAnthropic } from "./anthropic-backend.js";
import { convertHistoryToOpenAI } from "./http-backend.js";
import { convertHistoryToResponsesInput } from "./openai-responses-backend.js";
import { claudeCodeUserContent } from "./claude-code-backend.js";
import { promptText } from "./prompt-truncation.js";
import { renderTranscriptUserInput } from "./transcript-user-input.js";
import type { ChatMessage, ResolvedTurnAttachment } from "./backend.js";

const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const pdfBytes = new TextEncoder().encode("%PDF-1.7\n");
const wavBytes = new TextEncoder().encode("RIFF\x24\x00\x00\x00WAVE");
const mp4Bytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);

const imgAtt: ResolvedTurnAttachment = {
  attachmentId: "att-img",
  filename: "chart.png",
  mimeType: "image/png",
  modality: "image",
  bytes: pngBytes,
};

const pdfAtt: ResolvedTurnAttachment = {
  attachmentId: "att-pdf",
  filename: "report.pdf",
  mimeType: "application/pdf",
  modality: "pdf",
  bytes: pdfBytes,
};

const audioAtt: ResolvedTurnAttachment = {
  attachmentId: "att-audio",
  filename: "clip.wav",
  mimeType: "audio/wav",
  modality: "audio",
  bytes: wavBytes,
};

const videoAtt: ResolvedTurnAttachment = {
  attachmentId: "att-video",
  filename: "demo.mp4",
  mimeType: "video/mp4",
  modality: "video",
  bytes: mp4Bytes,
};

describe("multimodal attachment serialization", () => {
  it("serializes image and pdf attachments in Anthropic history", () => {
    const history: ChatMessage[] = [
      {
        role: "user",
        parts: [
          { kind: "text", text: "Check this chart" },
          {
            kind: "attachment",
            attachmentId: "att-img",
            filename: "chart.png",
            mimeType: "image/png",
            sizeBytes: pngBytes.byteLength,
            modality: "image",
          },
          {
            kind: "attachment",
            attachmentId: "att-pdf",
            filename: "report.pdf",
            mimeType: "application/pdf",
            sizeBytes: pdfBytes.byteLength,
            modality: "pdf",
          },
          {
            kind: "attachment",
            attachmentId: "missing",
            filename: "gone.png",
            mimeType: "image/png",
            sizeBytes: 10,
            modality: "image",
          },
        ],
      },
    ];
    const lookup = (id: string): ResolvedTurnAttachment | null =>
      id === "att-img" ? imgAtt : id === "att-pdf" ? pdfAtt : null;

    const msgs = convertHistoryToAnthropic(history, {}, lookup);
    expect(msgs).toHaveLength(1);
    const rawContent = msgs[0]!.content;
    expect(Array.isArray(rawContent)).toBe(true);
    const content = Array.isArray(rawContent) ? rawContent : [];
    expect(content).toHaveLength(4);
    expect(content[0]).toEqual({ type: "text", text: "Check this chart" });
    expect(content[1]).toMatchObject({
      type: "image",
      source: { type: "base64", media_type: "image/png" },
    });
    expect(content[2]).toMatchObject({
      type: "document",
      source: { type: "base64", media_type: "application/pdf" },
      title: "report.pdf",
    });
    expect(content[3]).toEqual({
      type: "text",
      text: "[Attachment unavailable: gone.png (image/png)]",
    });
  });

  it("serializes image, pdf, audio, and video attachments in chat-completions format", () => {
    const out = convertHistoryToOpenAI([], "Analyze all four", "system", false, false, {}, [
      imgAtt,
      pdfAtt,
      audioAtt,
      videoAtt,
    ]);
    const userMsg = out[out.length - 1]!;
    expect(Array.isArray(userMsg.content)).toBe(true);
    const parts = userMsg.content as Array<Record<string, unknown>>;
    expect(parts.map((p) => p.type)).toEqual([
      "text",
      "image_url",
      "file",
      "input_audio",
      "video_url",
    ]);
    expect(parts[3]).toMatchObject({
      type: "input_audio",
      input_audio: { format: "wav" },
    });
  });

  it("serializes image and pdf attachments in OpenAI Responses API and rejects unsupported modalities", () => {
    const { input } = convertHistoryToResponsesInput([], "Summarize", "system", {}, [
      imgAtt,
      pdfAtt,
    ]);
    const last = input[input.length - 1] as {
      role: string;
      content: Array<Record<string, unknown>>;
    };
    expect(last.role).toBe("user");
    expect(last.content.map((p) => p.type)).toEqual(["input_text", "input_image", "input_file"]);
    expect(() => convertHistoryToResponsesInput([], "Listen", "system", {}, [audioAtt])).toThrow(
      /cannot serialize audio attachment/i,
    );
  });

  it("serializes image attachments in claude-code user content and rejects unsupported modalities", () => {
    const blocks = claudeCodeUserContent({
      sessionId: "s1",
      messageId: "m1",
      history: [
        {
          role: "user",
          parts: [
            { kind: "text", text: "Earlier" },
            {
              kind: "attachment",
              attachmentId: "att-img",
              filename: "chart.png",
              mimeType: "image/png",
              sizeBytes: 8,
              modality: "image",
            },
          ],
        },
      ],
      userMessage: "Now look at this",
      attachments: [imgAtt],
      tools: [],
      systemPrompt: "sys",
    });
    expect(blocks).toHaveLength(2);
    expect(String(blocks[0]!.text)).toContain("User attached image: chart.png (image/png)");
    expect(blocks[1]).toMatchObject({
      type: "image",
      source: { type: "base64", media_type: "image/png" },
    });
    expect(() =>
      claudeCodeUserContent({
        sessionId: "s1",
        messageId: "m2",
        history: [],
        userMessage: "Read pdf",
        attachments: [pdfAtt],
        tools: [],
        systemPrompt: "sys",
      }),
    ).toThrow(/cannot serialize pdf attachment/i);
  });

  it("ignores base64 media payloads in promptText floor calculations", () => {
    const text = promptText([
      {
        content: [{ type: "text", text: "hello world" }, { type: "image_url" }],
      },
    ]);
    expect(text).toBe("hello world");
  });

  it("mentions historical attachments in renderTranscriptUserInput", () => {
    const rendered = renderTranscriptUserInput(
      [
        {
          role: "user",
          parts: [
            {
              kind: "attachment",
              attachmentId: "att-pdf",
              filename: "report.pdf",
              mimeType: "application/pdf",
              sizeBytes: 10,
              modality: "pdf",
            },
          ],
        },
      ],
      "Follow up",
    );
    expect(rendered).toContain("User attached pdf: report.pdf (application/pdf)");
  });
});
