// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the iOS and Android live-gateway lanes need besides the universe: an
 * approved agent connection keeping watches, two more connections to manage,
 * recordings, a conversation, and two computers to add sources on. No phone
 * client can make these, so `scripts/run-ios-e2e.sh` and
 * `scripts/run-android-e2e.sh` make them here, over the gateway's ordinary
 * routes.
 *
 *   native-live-fixture.ts serve <directory> <gateway config directory>
 *     Runs until terminated. Serves the scripted models (the watch compiler,
 *     the privacy reviewer, the agent and one that sees pictures, assigned to
 *     nothing), a webhook receiver and an agent host's published keys, all on loopback, and holds the two computers'
 *     sockets once `seed` asks for them; writes the gateway's
 *     `omnesis.json` that names them, `fixture.env` (what the gateway's
 *     environment needs) and `fixture.json` (what `seed` needs).
 *   native-live-fixture.ts seed <directory> <gateway url> <token file> <native config>
 *     Makes the records on the running gateway and adds a `fixture` object
 *     naming them to the config the native tests read.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { FictionalAgentHost } from "@omnesis/gateway/src/access/host-identity-test-host.js";
import { promptTextOf, startOpenAiServer } from "./brain-bench/openai-server.js";
import { colourOf } from "./image-embed-server.js";
import { authorizeMcpClient, type AuthorizedMcpClient } from "./mcp-oauth-helper.js";
import { startFixtureCollectors, type FixtureCollectors } from "./native-live-collectors.js";
import { untilCompiled, type WatchToolAnswer } from "./watch-create-helpers.js";

const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
const CONDITION = "Tell me whenever a new email arrives so I can file invoices";
const SPARE_CONDITION = "Tell me whenever a new email arrives so I can archive receipts";
const INSTRUCTIONS = "File the invoice under Bills.";
const CHANGED_INSTRUCTIONS = "File the invoice under Bills and note its due date.";
const QUESTION = "Where should the fictional pottery class meet?";
const ANSWER = "The fictional pottery class meets in the ground-floor workshop.";
const PICTURE_DESCRIPTION = "A turquoise kayak rests on a pebble shore.";
const RECORDED_AT = "2026-03-02T09:00:00.000Z";

interface Fixture {
  receiverOrigin: string;
  hostIssuer: string;
}

/** What the native tests read, under `fixture` in their config. */
interface NativeFixture extends Fixture, FixtureCollectors {
  keeperConnectionId: string;
  spareConnectionId: string;
  leavingConnectionId: string;
  watchId: string;
  spareWatchId: string;
  recordingId: string;
  spareRecordingId: string;
  conversationId: string;
}

const MAIL_NODE = {
  id: "mail",
  type: "source.document_event",
  filter: { source: "gmail", event: ["created"], documentType: "email" },
  output_map: { doc_id: "$e.docId" },
};

const compiled = (name: string) => ({
  decision: "compile",
  watch: {
    name,
    firing_policy: "stays_active",
    nodes: [MAIL_NODE],
    sink: { input: "mail", output_map: { doc_id: "$n.mail.doc_id" } },
  },
});

const WATCH_NAMES = {
  [CONDITION]: "file-new-invoices",
  [SPARE_CONDITION]: "archive-new-receipts",
};

const ALLOW = {
  decision: "allow",
  confidence: 0.95,
  findings: [
    {
      category: "new mail",
      detailLevel: "existence",
      subject: "user",
      disposition: "allow",
      description: "Whether a new email arrived.",
    },
  ],
  rationale: "The fictional policy allows new-mail signals.",
};

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("receiver did not bind");
  return `http://127.0.0.1:${address.port}`;
}

interface PicturePart {
  image_url?: { url: string };
}

interface Received {
  challenge?: unknown;
  url?: string;
  token?: string;
}

/**
 * Accepts every webhook, and answers the challenge that checks a new address.
 * `/collectors` is `seed` asking this process to bring up the two computers.
 */
function webhookReceiver(): Server {
  const answer = async (path: string | undefined, body: Received): Promise<object> => {
    if (path === "/collectors" && body.url && body.token) {
      return startFixtureCollectors(body.url, body.token);
    }
    return body.challenge === undefined ? {} : { challenge: body.challenge };
  };
  return createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      let body: Received = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Received;
      } catch {
        // A body that is not JSON carries no challenge.
      }
      answer(request.url, body).then(
        (reply) => {
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(JSON.stringify(reply));
        },
        (error: unknown) => {
          response.writeHead(500, { "Content-Type": "text/plain" });
          response.end(String(error));
        },
      );
    });
  });
}

function writeOwnerOnly(path: string, content: string): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
  renameSync(temporary, path);
}

/** The colour of a test picture, which the gateway asks to know that a model sees; a description of any other. */
function whatItSees(messages: readonly { content: unknown }[]): string {
  const picture = messages
    .flatMap(({ content }) => (Array.isArray(content) ? (content as PicturePart[]) : []))
    .find((part) => part.image_url)?.image_url?.url;
  if (!picture) return "No picture was sent.";
  return picture.startsWith("data:image/png")
    ? colourOf(Buffer.from(picture.split(",")[1]!, "base64"))
    : PICTURE_DESCRIPTION;
}

async function serve(directory: string, configDir: string): Promise<void> {
  // The gateway makes its own certificate after this process has started.
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  const compiler = await startOpenAiServer({
    modelId: "scripted-watch-compiler",
    respond: (messages) => {
      const prompt = promptTextOf(messages);
      const name = Object.entries(WATCH_NAMES).find(([condition]) =>
        prompt.includes(condition),
      )?.[1];
      return {
        kind: "text",
        text: name
          ? `\`\`\`json\n${JSON.stringify(compiled(name), null, 2)}\n\`\`\``
          : "Nothing to do.",
      };
    },
  });
  const reviewer = await startOpenAiServer({
    modelId: "scripted-privacy-reviewer",
    respond: (messages) =>
      messages.some((message) => message.role === "tool")
        ? { kind: "text", text: "Recorded." }
        : { kind: "tool", name: "submit_privacy_review", args: ALLOW },
  });
  const agent = await startOpenAiServer({
    modelId: "scripted-agent",
    respond: () => ({ kind: "text", text: ANSWER }),
  });
  const vision = await startOpenAiServer({
    modelId: "scripted-vision",
    respond: (messages) => ({ kind: "text", text: whatItSees(messages) }),
  });
  const host = new FictionalAgentHost();
  await host.start();
  const receiverOrigin = await listen(webhookReceiver());

  mkdirSync(configDir, { recursive: true });
  writeOwnerOnly(
    join(configDir, "omnesis.json"),
    JSON.stringify({
      inference: {
        backends: {
          "watch-compiler": { type: "http", url: compiler.url },
          verdicts: { type: "http", url: reviewer.url },
          conversation: { type: "http", url: agent.url },
          vision: { type: "http", url: vision.url },
        },
        assignments: {
          agent: `conversation/${agent.modelId}`,
          "background-agent": `conversation/${agent.modelId}`,
          "privacy-reviewer": `verdicts/${reviewer.modelId}`,
          "watch-compiler": `watch-compiler/${compiler.modelId}`,
          transcriber: "replay",
        },
        recordings: {
          speakers: "replay",
          selfVoice: "match",
          knownVoices: "match",
          keepAudioDays: 1,
        },
      },
      gateway: {
        // The watch also fires on the mail the corpus already holds, in one burst.
        watch: { maxAutoApprovedFiringsPerDay: 10_000 },
        // A build host runs close to full; past the server's limit the gateway
        // stops ingesting and nothing here would arrive.
        storage: { maxDiskUsedPercent: 99 },
      },
    }),
  );
  writeOwnerOnly(
    join(directory, "fixture.env"),
    `export OMNESIS_MCP_EVENTS_TRUSTED_CALLBACK_ORIGINS=${receiverOrigin}\n`,
  );
  const fixture: Fixture = { receiverOrigin, hostIssuer: host.issuer };
  // Written last: its presence says the servers are up and the config is in place.
  writeOwnerOnly(join(directory, "fixture.json"), JSON.stringify(fixture));
}

interface Gateway {
  url: string;
  token: string;
}

async function request(gateway: Gateway, path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(`${gateway.url}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${gateway.token}`, ...init.headers },
  });
  if (!response.ok) {
    throw new Error(
      `${init.method ?? "GET"} ${path}: HTTP ${response.status} ${await response.text()}`,
    );
  }
  return response;
}

async function json<T>(
  gateway: Gateway,
  path: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
): Promise<T> {
  const response = await request(gateway, path, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  return (await response.json()) as T;
}

async function waitFor<T>(what: string, probe: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 120_000;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function connect(
  gateway: Gateway,
  name: string,
  watches: boolean,
): Promise<AuthorizedMcpClient> {
  return authorizeMcpClient(
    { gatewayUrl: gateway.url, apiKey: gateway.token },
    {
      principalName: name,
      grantName: `${name} access`,
      credentialLabel: `${name} desktop`,
      capabilities: ["answer"],
      ...(watches ? { watches: "policy" as const } : {}),
      clientCapabilities: { extensions: { [EVENTS_EXTENSION]: {} } },
    },
  );
}

function callTool(
  { client }: AuthorizedMcpClient,
  name: string,
  args: Record<string, unknown>,
): Promise<WatchToolAnswer> {
  return client.callTool({ name, arguments: args }) as Promise<WatchToolAnswer>;
}

/**
 * A browser with capture on. The gateway keeps capture settings on the web
 * source, which a browser's first change adds; until then a phone's are refused.
 */
async function pairBrowser(gateway: Gateway): Promise<void> {
  const { token } = await json<{ token: string }>(gateway, "/admin/devices", {
    name: "study browser",
    kind: "browser",
    scopes: ["write:web"],
  });
  const browser = { url: gateway.url, token };
  await json(browser, "/web-capture-policy/pause", { until: null }, "PUT");
  await json(browser, "/web-capture-policy/pause", undefined, "DELETE");
}

/** A watch an agent asked for, running, which has fired at least once. */
async function keepWatch(
  gateway: Gateway,
  keeper: AuthorizedMcpClient,
  condition: string,
): Promise<string> {
  const call = (name: string, args: Record<string, unknown>) => callTool(keeper, name, args);
  const answer = await untilCompiled(
    await call("create_watch", {
      condition,
      purpose: "File fictional invoices as they arrive",
      instructions: INSTRUCTIONS,
      prefer: "same_conversation",
      requestId: `native-live-${randomUUID()}`,
    }),
    (watchId) => call("get_watch", { watchId }),
  );
  const { watchId } = (answer.structuredContent ?? {}) as { watchId?: string };
  if (answer.isError || !watchId)
    throw new Error(`create_watch answered ${JSON.stringify(answer)}`);
  // A rate the gateway cannot estimate waits for the owner whatever the policy says.
  await waitFor("the watch to start", async () => {
    const view = (await call("get_watch", { watchId })).structuredContent as { status: string };
    if (view.status === "active") return true;
    const { approvals } = await json<{ approvals: Array<{ id: string; status: string }> }>(
      gateway,
      "/admin/privacy/subscription-approvals",
    );
    for (const { id } of approvals.filter((approval) => approval.status === "pending")) {
      await json(gateway, `/admin/privacy/subscription-approvals/${id}/resolve`, {
        decision: "approve",
      });
    }
    return undefined;
  });
  // A test firing, so the watch has said something whatever mail the corpus holds.
  await json(gateway, `/admin/watch/watches/${watchId}/fire`, {});
  // Until the gateway has noted what the watch reads, any new source stops it.
  await waitFor("the watch to be checked", async () => {
    const { watch } = await json<{ watch: { referenceDigest: string | null } }>(
      gateway,
      `/admin/watch/watches/${watchId}`,
    );
    return watch.referenceDigest === null ? undefined : true;
  });
  return watchId;
}

/** Leaves a change to the watch's instructions waiting for the owner. */
async function changeInstructions(keeper: AuthorizedMcpClient, watchId: string): Promise<void> {
  const changed = await callTool(keeper, "update_watch", {
    watchId,
    instructions: CHANGED_INSTRUCTIONS,
  });
  if (changed.isError) throw new Error(`update_watch answered ${JSON.stringify(changed)}`);
}

/** A finished two-voice recording. The replay transcriber and voices read each chunk as this script. */
async function record(gateway: Gateway, title: string): Promise<string> {
  const id = randomUUID();
  await json(gateway, "/recordings", {
    id,
    title,
    startedAt: RECORDED_AT,
    startedTimeZoneId: "Europe/Rome",
    startedUtcOffsetSeconds: 3600,
    language: "en-GB",
  });
  const spoken = {
    segments: [
      { startMs: 0, endMs: 3_000, voice: "guest", text: "The mockups are ready for review." },
      { startMs: 4_000, endMs: 6_000, voice: "owner", text: "Send them over today." },
    ],
  };
  const form = new FormData();
  form.set("chunk", JSON.stringify({ startedAt: RECORDED_AT, durationMs: 60_000 }));
  form.set(
    "audio",
    new Blob([new TextEncoder().encode(JSON.stringify(spoken))], { type: "audio/aac" }),
    "chunk.aac",
  );
  await request(gateway, `/recordings/${id}/chunks/0`, { method: "PUT", body: form });
  await json(gateway, `/recordings/${id}/finish`, {
    chunkCount: 1,
    endedAt: new Date(Date.parse(RECORDED_AT) + 60_000).toISOString(),
  });
  await waitFor("the recording's transcript", async () => {
    const { state } = await json<{ state: string }>(gateway, `/recordings/${id}`);
    return state === "done" ? true : undefined;
  });
  return id;
}

async function converse(gateway: Gateway): Promise<string> {
  const { sessionId } = await json<{ sessionId: string }>(gateway, "/agent/sessions", {});
  await json(gateway, `/agent/sessions/${sessionId}/messages`, { text: QUESTION });
  await waitFor("the answered conversation", async () => {
    const { conversations } = await json<{
      conversations: Array<{ id: string; messageCount: number }>;
    }>(gateway, "/agent/conversations?limit=10");
    return conversations.some((item) => item.id === sessionId && item.messageCount >= 2)
      ? true
      : undefined;
  });
  return sessionId;
}

async function seed(directory: string, gateway: Gateway, nativeConfigPath: string): Promise<void> {
  const served = JSON.parse(readFileSync(join(directory, "fixture.json"), "utf8")) as Fixture;
  for (const feature of ["watches", "recordings"]) {
    await json(gateway, `/admin/lab/${feature}`, { enabled: true }, "PUT");
  }
  const connections: AuthorizedMcpClient[] = [];
  try {
    const keeper = await connect(gateway, "Fictional mail assistant", true);
    connections.push(keeper);
    const spare = await connect(gateway, "Fictional spare assistant", false);
    connections.push(spare);
    const leaving = await connect(gateway, "Fictional trial assistant", false);
    connections.push(leaving);
    const computers = await json<FixtureCollectors>(
      { url: served.receiverOrigin, token: "" },
      "/collectors",
      gateway,
    );
    await pairBrowser(gateway);
    // A recording adds a source, and a new source changes what a watch may
    // read: a watch made first would stop as out of date.
    const recordingId = await record(gateway, "Design sync");
    const spareRecordingId = await record(gateway, "Spare sync");
    const watchId = await keepWatch(gateway, keeper, CONDITION);
    await changeInstructions(keeper, watchId);
    const fixture: NativeFixture = {
      ...served,
      ...computers,
      keeperConnectionId: keeper.principalId,
      spareConnectionId: spare.principalId,
      leavingConnectionId: leaving.principalId,
      watchId,
      spareWatchId: await keepWatch(gateway, keeper, SPARE_CONDITION),
      recordingId,
      spareRecordingId,
      conversationId: await converse(gateway),
    };
    const config = JSON.parse(readFileSync(nativeConfigPath, "utf8")) as Record<string, unknown>;
    writeOwnerOnly(nativeConfigPath, JSON.stringify({ ...config, fixture }));
  } finally {
    for (const { client, transport } of connections) {
      await Promise.allSettled([client.close(), transport.close()]);
    }
  }
}

const [command, directory, ...rest] = process.argv.slice(2);
if (command === "serve" && directory && rest[0]) {
  await serve(directory, rest[0]);
} else if (command === "seed" && directory && rest[0] && rest[1] && rest[2]) {
  const token = readFileSync(rest[1], "utf8").trim();
  await seed(directory, { url: new URL(rest[0]).origin, token }, rest[2]);
} else {
  process.stderr.write(
    "usage: native-live-fixture.ts serve <directory> <config directory>\n" +
      "       native-live-fixture.ts seed <directory> <gateway url> <token file> <native config>\n",
  );
  process.exitCode = 2;
}
