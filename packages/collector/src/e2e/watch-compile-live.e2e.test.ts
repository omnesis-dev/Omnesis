// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The owner watching a connected app's watch request compile, on a real
 * gateway.
 *
 * A compile runs for minutes. While it does, the request is listed on the
 * Watches page with the id its watch will keep; that id's watch page answers
 * with the request, `compiling`, and the compile's transcript so far, which a
 * live stream extends as the compiler works. When the compile finishes the
 * stream says what the request became and ends, and the same page then reads
 * the watch, dated by the request.
 *
 * Substituted, at the production inference seam: the `watch-compiler` model,
 * by a scripted server that holds its first answer until the test lets it go,
 * then answers a document the validator rejects, so the compiler hands its
 * diagnostics back, and then a valid Watch V2 document; the privacy reviewer,
 * by the universe's replay cassettes. The watch waits for the owner's
 * approval.
 */

import "./synth-env.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
  promptTextOf,
  startOpenAiServer,
  type OpenAiServerHandle,
} from "./brain-bench/openai-server.js";
import { authorizeMcpClient, type AuthorizedMcpClient } from "./mcp-oauth-helper.js";
import { SyntheticE2EHarness } from "./synth-harness.js";

const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
const CONDITION = "Tell me when a fictional greenhouse sensor report arrives by email";

const VALID = {
  decision: "compile",
  watch: {
    name: "fixture-greenhouse",
    firing_policy: "stays_active",
    nodes: [
      {
        id: "mail",
        type: "source.document_event",
        filter: { source: "gmail", event: ["created"], documentType: "email" },
        output_map: { doc_id: "$e.docId" },
      },
    ],
    sink: { input: "mail", output_map: { doc_id: "$n.mail.doc_id" } },
  },
};

/** The same watch, reading a node the sink does not name: the validator refuses it. */
const INVALID = {
  ...VALID,
  watch: { ...VALID.watch, sink: { input: "missing", output_map: { doc_id: "$n.missing.id" } } },
};

interface Entry {
  seq: number;
  at: number;
  type: string;
  kind: string;
  text: string;
}

interface CompileDocument {
  watchId: string;
  runId: string | null;
  state: string;
  outcome: string | null;
  watchStatus: string | null;
  entries: Entry[];
}

/** Frames of an open compile stream, read as they arrive. */
class FrameStream {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private buffer = "";

  constructor(body: ReadableStream<Uint8Array>) {
    this.reader = body.getReader();
  }

  /** The next frame that is not a beat, or null once the stream ended. */
  async next(timeoutMs = 60_000): Promise<{ event: string; data: unknown } | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const end = this.buffer.indexOf("\n\n");
      if (end >= 0) {
        const frame = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 2);
        const [head, data] = frame.split("\n");
        const event = head!.slice("event: ".length);
        if (event === "beat") continue;
        return { event, data: JSON.parse(data!.slice("data: ".length)) };
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new Error("No compile frame arrived in time.");
      const read = await Promise.race([
        this.reader.read(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("No compile frame arrived in time.")), left),
        ),
      ]);
      if (read.done) return null;
      this.buffer += this.decoder.decode(read.value, { stream: true });
    }
  }

  async close(): Promise<void> {
    await this.reader.cancel().catch(() => undefined);
  }
}

async function waitFor<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  timeoutMs = 60_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline)
      throw new Error(`timed out after ${timeoutMs}ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

describe("a connected app's watch request, watched while it compiles", () => {
  let harness: SyntheticE2EHarness;
  let compiler: OpenAiServerHandle;
  let agent: AuthorizedMcpClient;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let answers = 0;

  beforeAll(async () => {
    compiler = await startOpenAiServer({
      modelId: "scripted-watch-compiler",
      respond: async (messages) => {
        if (!promptTextOf(messages).includes(CONDITION)) return { kind: "text", text: "Nothing." };
        answers += 1;
        // The first answer waits for the test, and is one the validator refuses.
        if (answers === 1) await held;
        const document = answers === 1 ? INVALID : VALID;
        return { kind: "text", text: `\`\`\`json\n${JSON.stringify(document, null, 2)}\n\`\`\`` };
      },
    });
    harness = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      labFeatures: { watches: true },
      universe: "default",
      agentBackend: "replay",
      extraInference: {
        backends: { "watch-compiler": { type: "http", url: compiler.url } },
        assignments: {
          "privacy-reviewer": "replay",
          "watch-compiler": `watch-compiler/${compiler.modelId}`,
        },
      },
    });
    await harness.start();
    agent = await authorizeMcpClient(
      {
        gatewayUrl: harness.gatewayUrl,
        apiKey: harness.apiKey,
        gatewayLogPath: harness.getGatewayLogPath(),
      },
      {
        principalName: "Fictional greenhouse assistant",
        grantName: "Greenhouse watches",
        credentialLabel: "Fictional agent runner",
        capabilities: ["answer"],
        watches: "ask",
        clientCapabilities: { extensions: { [EVENTS_EXTENSION]: {} } },
      },
    );
  }, 300_000);

  afterAll(async () => {
    release?.();
    if (agent) await Promise.allSettled([agent.client.close(), agent.transport.close()]);
    await harness?.destroy();
    await compiler?.close();
  }, 30_000);

  test("shows the compile on the watch's page as it happens, then the watch it became", async () => {
    const status = await harness.gatewayJson<{ capabilities?: Record<string, unknown> }>("/status");
    expect(status.capabilities?.["watchCompileTranscript"]).toEqual({ min: 1, max: 1 });

    const created = (await agent.client.callTool({
      name: "create_watch",
      arguments: { condition: CONDITION, label: "Greenhouse reports" },
    })) as { isError?: boolean; structuredContent?: { status: string; watchId: string } };
    expect(created.isError, JSON.stringify(created)).not.toBe(true);
    expect(created.structuredContent?.status).toBe("compiling");
    const watchId = created.structuredContent!.watchId;

    // The watches page lists the request under the id its watch will keep.
    const { requests } = await harness.gatewayJson<{
      requests: Array<{ status: string; watchId?: string; label: string | null }>;
    }>("/admin/watch/agents/requests");
    expect(requests).toEqual([
      expect.objectContaining({ status: "compiling", watchId, label: "Greenhouse reports" }),
    ]);

    // That id's page answers with the request, compiling.
    const { watch: compiling } = await harness.gatewayJson<{
      watch: {
        id: string;
        status: string;
        addedAt: string;
        compile: { runId: string | null; startedAt: number };
        externalAgent: { displayName: string };
      };
    }>(`/admin/watch/watches/${encodeURIComponent(watchId)}`);
    expect(compiling).toMatchObject({
      id: watchId,
      name: "Greenhouse reports",
      status: "compiling",
      condition: CONDITION,
      compile: { runId: expect.stringMatching(/^run_/u), startedAt: expect.any(Number) },
      externalAgent: { displayName: expect.any(String) },
    });

    // The transcript so far: the compiler's prompt, ending with the request,
    // while the model has not answered.
    const sofar = await waitFor("the compile's prompt", async () => {
      const read = await harness.gatewayJson<CompileDocument>(
        `/admin/watch/watches/${encodeURIComponent(watchId)}/compile`,
      );
      return read.entries.length > 0 ? read : undefined;
    });
    expect(sofar).toMatchObject({ watchId, state: "compiling", outcome: null });
    expect(sofar.entries[0]).toMatchObject({ seq: 1, kind: "request", type: "agent.user.message" });
    expect(sofar.entries[0]!.text).toContain(CONDITION);

    // Live: the snapshot first, then what the compiler does once it answers.
    const response = await harness.gatewayFetch(
      `/admin/watch/watches/${encodeURIComponent(watchId)}/compile/events`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const stream = new FrameStream(response.body!);
    try {
      const snapshot = await stream.next();
      expect(snapshot).toMatchObject({ event: "snapshot", data: { watchId, state: "compiling" } });

      release();
      const kinds: string[] = [];
      let done: Record<string, unknown> | null = null;
      for (;;) {
        const frame = await stream.next();
        if (frame === null) break;
        if (frame.event === "entry") kinds.push((frame.data as Entry).kind);
        if (frame.event === "done") done = frame.data as Record<string, unknown>;
      }
      // The refused answer, the diagnostics handed back, and the answer that compiled.
      expect(kinds).toEqual(expect.arrayContaining(["reply", "feedback"]));
      expect(kinds.indexOf("reply")).toBeLessThan(kinds.indexOf("feedback"));
      expect(done).toMatchObject({
        outcome: "compiled",
        watchStatus: "pending_approval",
        runId: compiling.compile.runId,
      });
    } finally {
      await stream.close();
    }

    // The same page is now the watch, dated by the request.
    const { watch } = await harness.gatewayJson<{
      watch: { id: string; status: string; addedAt: string; compileRunId: string | null };
    }>(`/admin/watch/watches/${encodeURIComponent(watchId)}`);
    expect(watch).toMatchObject({ id: watchId, addedAt: compiling.addedAt });
    expect(watch.compileRunId).toBe(compiling.compile.runId);
    // Its stored transcript is the compile the page followed.
    const stored = await harness.gatewayJson<{ compile: { status: string } }>(
      `/admin/watch/compiles/${encodeURIComponent(watch.compileRunId!)}`,
    );
    expect(stored.compile.status).toBe("completed");
    // A finished compile stays readable for a while, as done.
    expect(
      await harness.gatewayJson<CompileDocument>(
        `/admin/watch/watches/${encodeURIComponent(watchId)}/compile`,
      ),
    ).toMatchObject({ state: "done", watchStatus: "pending_approval" });
  });
});
