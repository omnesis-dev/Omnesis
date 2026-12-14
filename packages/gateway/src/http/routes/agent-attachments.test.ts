// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AgentEvent } from "@omnesis/core";
import {
  resolveAskAttachmentCapabilities,
  type AskAttachmentCapabilities,
} from "@omnesis/core/models";
import {
  ReplayBackend,
  type ChatBackend,
  type DocumentPort,
  type SearchPort,
  type TurnInput,
} from "@omnesis/agent";
import { SCOPE_ADMIN } from "@omnesis/types";
import { AgentService } from "../../agent/service.js";
import { AskAttachmentStore } from "../../agent/attachment-store.js";
import { FsConversationStore } from "../../agent/conversation-store.js";
import { errorResponse } from "../errors.js";
import { mountAgentRoutes, withCallerResolver } from "./agent.js";
import type { AppEnv } from "./types.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-agent-att-route-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

const stubSearch: SearchPort = {
  async search(input) {
    return { query: input.query, durationMs: 1, results: [] };
  },
};
const stubDocument: DocumentPort = { fetch: async () => null };

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const VALID_PDF = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");

function buildHarness(caps: AskAttachmentCapabilities) {
  const dir = tempDir();
  const attachmentStore = AskAttachmentStore.open(join(dir, "ask-attachments.db"), null);
  const conversationStore = new FsConversationStore(join(dir, "conversations"));
  const seenInputs: TurnInput[] = [];

  const backendFactory = (): ChatBackend => {
    const inner = new ReplayBackend({
      fixtures: [
        {
          entries: [
            {
              afterMs: 0,
              event: {
                type: "agent.text.delta",
                payload: { sessionId: "$SESSION", messageId: "$MSG", delta: "Looks good." },
              } satisfies AgentEvent,
            },
            {
              afterMs: 0,
              event: {
                type: "agent.message.end",
                payload: { sessionId: "$SESSION", messageId: "$MSG", stopReason: "end_turn" },
              } satisfies AgentEvent,
            },
          ],
        },
      ],
    });
    return {
      name: "replay",
      model: "replay",
      async *runTurn(input, signal) {
        seenInputs.push(input);
        yield* inner.runTurn(input, signal);
      },
    };
  };

  const service = new AgentService({
    backendFactory,
    ports: { search: stubSearch, document: stubDocument },
    systemPrompt: "test",
    store: conversationStore,
    attachmentStore,
    attachmentCapabilities: caps,
  });

  const app = new Hono<AppEnv>();
  app.onError((err, c) => errorResponse(c, err));
  app.use("*", async (c, next) => {
    c.set("auth", {
      tokenId: "tokenA",
      deviceId: "devA",
      scopes: [SCOPE_ADMIN],
    });
    await next();
  });
  mountAgentRoutes(
    app,
    withCallerResolver(
      {
        agentService: service,
        attachmentStore,
        agentConfig: {
          backend: "replay",
          enabled: true,
          attachments: caps,
        },
      },
      () => null,
    ),
  );

  return { app, service, attachmentStore, seenInputs };
}

describe("Ask attachment HTTP routes", () => {
  it("advertises capabilities, uploads, claims on send, serves with ETag, and cleans up on delete", async () => {
    const caps = resolveAskAttachmentCapabilities(["text", "image", "pdf"], "anthropic");
    const { app, service, attachmentStore, seenInputs } = buildHarness(caps);
    try {
      const cfgRes = await app.request("/admin/agent/config");
      expect(cfgRes.status).toBe(200);
      const cfg = (await cfgRes.json()) as { attachments: AskAttachmentCapabilities };
      expect(cfg.attachments.enabled).toBe(true);
      expect(cfg.attachments.modalities).toEqual(["image", "pdf"]);

      // Create a session.
      const sessRes = await app.request("/agent/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile: "interactive" }),
      });
      expect(sessRes.status).toBe(200);
      const { sessionId } = (await sessRes.json()) as { sessionId: string };

      // Upload a valid PNG with a Unicode filename (e.g. macOS screenshot narrow no-break space).
      const form = new FormData();
      form.append("file", new File([VALID_PNG], "Screenshot\u202f1.png", { type: "image/png" }));
      const uploadRes = await app.request("/agent/attachments", {
        method: "POST",
        body: form,
      });
      expect(uploadRes.status).toBe(201);
      const uploaded = (await uploadRes.json()) as {
        id: string;
        filename: string;
        mimeType: string;
        modality: string;
        sizeBytes: number;
      };
      expect(uploaded.filename).toBe("Screenshot\u202f1.png");
      expect(uploaded.modality).toBe("image");
      expect(uploaded.sizeBytes).toBe(VALID_PNG.byteLength);

      // Submit a message referencing the uploaded attachment.
      const subRes = await app.request(`/agent/sessions/${sessionId}/submissions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientMessageId: "msg-att-1",
          text: "What is in this image?",
          attachmentIds: [uploaded.id],
          mode: "queue",
        }),
      });
      expect(subRes.status).toBe(202);

      // Wait for the replay turn to receive the hydrated attachment.
      await vi.waitFor(() => expect(seenInputs).toHaveLength(1));
      expect(seenInputs[0]!.attachments).toHaveLength(1);
      expect(seenInputs[0]!.attachments![0]!.filename).toBe("Screenshot\u202f1.png");
      expect(seenInputs[0]!.attachments![0]!.mimeType).toBe("image/png");

      // Download the claimed attachment and verify ETag / 304 / CSP sandbox / RFC 5987 filename.
      const dlRes = await app.request(
        `/agent/conversations/${sessionId}/attachments/${uploaded.id}`,
      );
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers.get("content-type")).toBe("image/png");
      expect(dlRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(dlRes.headers.get("content-security-policy")).toBe("sandbox");
      expect(dlRes.headers.get("content-disposition")).toContain("filename*=UTF-8''");
      const etag = dlRes.headers.get("etag");
      expect(etag).toBeTruthy();
      const dlBytes = new Uint8Array(await dlRes.arrayBuffer());
      expect(Buffer.from(dlBytes).equals(Buffer.from(VALID_PNG))).toBe(true);

      const notModified = await app.request(
        `/agent/conversations/${sessionId}/attachments/${uploaded.id}`,
        { headers: { "If-None-Match": etag! } },
      );
      expect(notModified.status).toBe(304);

      // Delete the conversation and verify attachments are deleted too.
      const delRes = await app.request(`/agent/conversations/${sessionId}`, {
        method: "DELETE",
      });
      expect(delRes.status).toBe(200);
      expect(attachmentStore.getMeta(uploaded.id)).toBeNull();
    } finally {
      await service.dispose();
      attachmentStore.close();
    }
  });

  it("rejects unsupported modalities and spoofed magic bytes", async () => {
    const caps = resolveAskAttachmentCapabilities(["text", "image"], "codex");
    const { app, service, attachmentStore } = buildHarness(caps);
    try {
      // PDF is not supported by codex (image-only).
      const pdfForm = new FormData();
      pdfForm.append("file", new File([VALID_PDF], "doc.pdf", { type: "application/pdf" }));
      const pdfRes = await app.request("/agent/attachments", {
        method: "POST",
        body: pdfForm,
      });
      expect(pdfRes.status).toBe(400);

      // Spoofed PNG (PDF bytes declared as image/png).
      const spoofForm = new FormData();
      spoofForm.append("file", new File([VALID_PDF], "fake.png", { type: "image/png" }));
      const spoofRes = await app.request("/agent/attachments", {
        method: "POST",
        body: spoofForm,
      });
      expect(spoofRes.status).toBe(400);
    } finally {
      await service.dispose();
      attachmentStore.close();
    }
  });
});
