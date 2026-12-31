// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the picture journeys of every client find on their gateway: the
 * scripted models an owner chooses from, and a computer whose sources hold
 * pictures with and without small copies (`native-live-pictures.ts`).
 *
 * The browser journeys (`e2e/pictures.spec.mts`) call {@link startPictureStage}
 * themselves. The others run this file beside their gateway:
 *
 *   picture-stage.ts <gateway url> <token file> <stage file>
 *     Runs until terminated. Writes what the journeys need to <stage file> once
 *     everything is in place.
 *   picture-stage.ts cassette <folder>
 *     Writes the answer the replay agent gives to `PICTURE_QUESTION`.
 *
 * A journey directs the models over loopback HTTP, at `controlPort`:
 *   POST /describe?answers=N   describe N more pictures, then wait
 *   POST /describe             describe without waiting
 *   POST /embed?held=true      make image search wait before each picture
 *   POST /embed                read pictures without waiting
 */

import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { startImageEmbedServer } from "./image-embed-server.js";
import { startPictureComputer } from "./native-live-collectors.js";
import { startVisionModel } from "./native-live-pictures.js";
import type { AddressInfo } from "node:net";

/** The picture the replay agent cites, and what it says of it. */
const CITED = "IMG_3002";
export const CITATION_NOTE = "May show the bicycle you asked about";
/** Refused by the describing model until the gateway has given up on it once. */
const REFUSED = "IMG_3003";

/** The question the replay agent answers by citing a picture. */
export const PICTURE_QUESTION = "Is there a photo of a bicycle?";
export const PICTURE_ANSWER = "This photo may show it.";

export interface PictureStage {
  gallerySourceId: string;
  albumSourceId: string;
  scansSourceId: string;
  /** The machine the models of `far-*` run on, as the app names it. */
  recipient: string;
  controlPort: number;
  /** Describe this many more pictures and then wait; without a number, never wait. */
  describe(answers?: number): void;
  /** Whether image search waits before each picture. */
  holdEmbedding(held: boolean): void;
  close(): Promise<void>;
}

/** An address of this machine that is not loopback, so a model there counts as another machine's. */
function outsideAddress(): string {
  const address = Object.values(networkInterfaces())
    .flat()
    .find((entry) => entry?.family === "IPv4" && !entry.internal)?.address;
  if (!address) throw new Error("this machine has no network address for the model to be asked at");
  return address;
}

/**
 * A replayed turn that searches for a picture and cites the one with
 * `externalId`. Neither call carries a recorded result, so the gateway runs
 * both tools for real.
 */
export function writePictureCassette(dir: string, externalId = CITED, note = CITATION_NOTE): void {
  const entries = [
    ["agent.message.start", { role: "assistant" }],
    [
      "agent.tool.start",
      { toolCallId: "find", tool: "search_many", args: { queries: [{ query: "bicycle" }] } },
    ],
    [
      "agent.tool.start",
      {
        toolCallId: "cite",
        tool: "annotate_many",
        args: { annotations: [{ documentId: `$DOC_${externalId}`, note }] },
      },
    ],
    ["agent.text.delta", { delta: PICTURE_ANSWER }],
    ["agent.message.end", { stopReason: "end_turn" }],
  ] as const;
  const lines = entries.map(([type, payload]) =>
    JSON.stringify({
      afterMs: 0,
      event: { type, payload: { sessionId: "$SESSION", messageId: "$MSG", ...payload } },
    }),
  );
  writeFileSync(join(dir, "picture.jsonl"), `${lines.join("\n")}\n`);
  writeFileSync(
    join(dir, "picture.meta.json"),
    JSON.stringify({
      triggers: ["photo of a bicycle"],
      placeholders: { docExternalIds: [externalId] },
    }),
  );
}

/** Lets a number of callers through and makes the others wait. */
function turnstile() {
  let left = Infinity;
  let waiting: Array<() => void> = [];
  return {
    set(count: number) {
      left = count;
      const woken = waiting;
      waiting = [];
      woken.forEach((wake) => wake());
    },
    async pass(): Promise<void> {
      while (left <= 0) await new Promise<void>((resolve) => waiting.push(resolve));
      left -= 1;
    },
  };
}

export async function startPictureStage(gateway: {
  url: string;
  token: string;
}): Promise<PictureStage> {
  const admin = async <T>(path: string, method = "GET", body?: unknown): Promise<T> => {
    const response = await fetch(`${gateway.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${gateway.token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      throw new Error(`${method} ${path}: HTTP ${response.status} ${await response.text()}`);
    }
    return (await response.json()) as T;
  };

  /**
   * The gateway offers a source's older pictures shortly after the settings
   * change that calls for it was answered, and a page reads the list when it
   * opens and then only every half minute.
   */
  const olderPicturesOffered = async (sourceIds: readonly string[]) => {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const { olderPictures } = await admin<{ olderPictures?: { sourceId: string }[] }>(
        "/admin/image-search",
      );
      const missing = sourceIds.filter(
        (id) => !olderPictures?.some(({ sourceId }) => sourceId === id),
      );
      if (missing.length === 0) return;
      if (Date.now() > deadline) {
        throw new Error(`the gateway never offered the older pictures of ${missing.join(", ")}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  const answers = turnstile();
  let healed = false;
  let watching = false;
  let seconds = 15;
  let closed = false;
  /**
   * The gateway tries a picture its model fails on again minutes later, and
   * at once when any setting changes. Changing one no journey looks at brings
   * it to its last try.
   */
  const spendAttempts = async () => {
    if (watching) return;
    watching = true;
    while (!healed && !closed) {
      const { state, waiting, failed } = await admin<{
        state: string;
        waiting: number;
        failed: number;
      }>("/admin/image-captions");
      if (failed > 0) healed = true;
      else if (state === "off") break;
      else if (waiting === 1) {
        seconds = seconds === 15 ? 16 : 15;
        await admin("/admin/config", "PATCH", { gateway: { sql: { timeout: `${seconds}s` } } });
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    watching = false;
  };
  const behaviour = {
    ready: () => answers.pass(),
    refuses: (title: string) => {
      const refused = title === REFUSED && !healed;
      if (refused) {
        spendAttempts().catch((error: unknown) => {
          watching = false;
          if (!closed) process.stderr.write(`picture stage: ${String(error)}\n`);
        });
      }
      return refused;
    },
  };

  await admin("/admin/lab/imageUnderstanding", "PUT", { enabled: true });
  const recipient = outsideAddress();
  const vision = await startVisionModel(behaviour);
  const farVision = await startVisionModel(behaviour, recipient);
  const embedder = await startImageEmbedServer(["scripted-pictures"]);
  const farEmbedder = await startImageEmbedServer(["scripted-pictures"], recipient);
  await admin("/admin/config", "PATCH", {
    inference: {
      // The owner agreed to models elsewhere when adding the far ones; pictures are asked about anyway.
      allowRemoteInference: true,
      backends: {
        vision: { type: "http", url: vision.url },
        "far-vision": { type: "http", url: farVision.url },
        pictures: { type: "http", url: embedder.url },
        "far-pictures": { type: "http", url: farEmbedder.url },
      },
    },
  });
  const computer = await startPictureComputer(gateway.url, gateway.token);
  await olderPicturesOffered([computer.albumSourceId, computer.scansSourceId]);

  const describe = (count = Infinity) => answers.set(count);
  const holdEmbedding = (held: boolean) => {
    embedder.hold(held);
    farEmbedder.hold(held);
  };
  const control = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? "/", "http://stage");
    const known = request.method === "POST" && ["/describe", "/embed"].includes(pathname);
    if (pathname === "/describe" && known)
      describe(Number(searchParams.get("answers") ?? Infinity));
    if (pathname === "/embed" && known) holdEmbedding(searchParams.get("held") === "true");
    response.writeHead(known ? 204 : 404).end();
  });
  await new Promise<void>((resolve) => control.listen(0, "127.0.0.1", resolve));

  return {
    gallerySourceId: computer.gallerySourceId,
    albumSourceId: computer.albumSourceId,
    scansSourceId: computer.scansSourceId,
    recipient,
    controlPort: (control.address() as AddressInfo).port,
    describe,
    holdEmbedding,
    async close() {
      closed = true;
      describe();
      holdEmbedding(false);
      computer.disconnect();
      control.close();
      await Promise.allSettled([
        vision.close(),
        farVision.close(),
        embedder.close(),
        farEmbedder.close(),
      ]);
    },
  };
}

async function main([first, second, third]: string[]): Promise<void> {
  if (first === "cassette" && second) {
    writePictureCassette(second);
    return;
  }
  if (!first || !second || !third) {
    process.stderr.write(
      "usage: picture-stage.ts <gateway url> <token file> <stage file>\n" +
        "       picture-stage.ts cassette <folder>\n",
    );
    process.exit(2);
  }
  const stage = await startPictureStage({
    url: new URL(first).origin,
    token: readFileSync(second, "utf8").trim(),
  });
  const temporary = `${third}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(stage), { mode: 0o600 });
  renameSync(temporary, third);
}

if (process.argv[1] === import.meta.filename) await main(process.argv.slice(2));
