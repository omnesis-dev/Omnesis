// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A loopback chat server that describes pictures as it is told to, and a phone
 * that sends the pictures, for tests of what happens when either side of
 * describing goes wrong.
 *
 * A picture is a JPEG signature followed by its scene, such as `scene-03`. The
 * server answers with a sentence that names the scene, unless the test holds
 * the request or gives another answer.
 */

import { createHash } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { expect, vi } from "vitest";
import { colourOf } from "./image-embed-server.js";
import type { AddressInfo } from "node:net";
import type { MultiCollectorHarness } from "./multi-collector-harness.js";

export const WAIT = { timeout: 45_000, interval: 50 };

/** What the server does with one request instead of describing the picture. */
export type Answer = (res: ServerResponse) => void;

/** An answer of `status` with this body, JSON unless it is a string. */
export function answer(
  status: number,
  body: unknown = { error: { message: "scripted" } },
  headers: Record<string, string> = {},
): Answer {
  return (res) => {
    res.writeHead(status, { "Content-Type": "application/json", ...headers });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };
}

export const dropConnection: Answer = (res) => void res.socket?.destroy();

export const chatReply = (content: unknown, finish = "stop") => ({
  choices: [{ message: { content }, finish_reason: finish }],
  usage: { prompt_tokens: 100, completion_tokens: 10 },
});

export interface ScriptedVision {
  url: string;
  /** The scene of each picture asked about, in order, and the model that was asked. */
  readonly asked: Array<{ scene: string; model: string }>;
  /** How often the gateway checked with a plain colour whether the model sees. */
  checks: number;
  /** Follows every description. */
  suffix: string;
  /** Answers instead of a description, or undefined for one. */
  script: ((scene: string) => Answer | undefined) | undefined;
  /** Answers the checks too, as a server that fails altogether does. */
  outage: Answer | undefined;
  /** From now on requests about pictures wait, after `count` more were answered. */
  hold(count?: number): void;
  /** Answer those that wait, and no longer hold. */
  release(): void;
  /** Requests waiting now whose client is still there. */
  waiting(): string[];
  timesAsked(scene: string): number;
  close(): Promise<void>;
}

export const sentence = (scene: string) => `A drawing marked ${scene} on a turquoise card.`;

export async function startScriptedVision(): Promise<ScriptedVision> {
  let free = Number.POSITIVE_INFINITY;
  const held: Array<{ scene: string; res: ServerResponse; go: () => void }> = [];
  const vision: ScriptedVision = {
    url: "",
    asked: [],
    checks: 0,
    suffix: "",
    script: undefined,
    outage: undefined,
    hold: (count = 0) => void (free = count),
    release() {
      free = Number.POSITIVE_INFINITY;
      for (const { go } of held.splice(0)) go();
    },
    waiting: () => held.filter(({ res }) => !res.destroyed).map(({ scene }) => scene),
    timesAsked: (scene) => vision.asked.filter((one) => one.scene === scene).length,
    close() {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      if (req.method === "GET") {
        return answer(200, {
          data: ["sees", "sees-too"].map((id) => ({ id, object: "model" })),
        })(res);
      }
      const { model, messages } = JSON.parse(Buffer.concat(chunks).toString()) as {
        model: string;
        messages: Array<{ content: Array<{ image_url?: { url: string } }> }>;
      };
      const { url } = messages[0]!.content.find((part) => part.image_url)!.image_url!;
      const bytes = Buffer.from(url.split(",")[1]!, "base64");
      if (url.startsWith("data:image/png")) {
        vision.checks += 1;
        return (vision.outage ?? answer(200, chatReply(colourOf(bytes))))(res);
      }
      const scene = /scene-\d+/.exec(bytes.toString("latin1"))![0];
      vision.asked.push({ scene, model });
      const go = () => {
        if (res.destroyed) return;
        const other = vision.outage ?? vision.script?.(scene);
        (other ?? answer(200, chatReply(sentence(scene) + vision.suffix)))(res);
      };
      if (free > 0) {
        free -= 1;
        go();
      } else held.push({ scene, res, go });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vision.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return vision;
}

export interface CaptionDetails {
  state: "off" | "describing" | "ready" | "unavailable";
  reason?: string;
  images: number;
  described: number;
  nothing: number;
  failed: number;
  waiting: number;
  again: number;
}

const PHOTOS = "photos:local";

export const sceneName = (n: number) => `scene-${String(n).padStart(2, "0")}`;

/** A phone paired with the harness's gateway, and the owner's side of its pictures. */
export class PictureLibrary {
  private token = "";
  readonly sourceId = PHOTOS;

  constructor(private readonly harness: MultiCollectorHarness) {}

  private async call(path: string, init: RequestInit, token: string): Promise<Response> {
    const response = await fetch(`${this.harness.gatewayUrl}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    });
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return response;
  }

  /** A request of the owner's. */
  async owner<T>(method: string, path: string, body?: unknown): Promise<T> {
    const init = { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
    return (await (await this.call(path, init, this.harness.bootstrapToken)).json()) as T;
  }

  async pair(): Promise<void> {
    const { pairingCode } = await this.owner<{ pairingCode: string }>(
      "POST",
      "/admin/devices/pair",
      { kind: "ios" },
    );
    const paired = await this.owner<{ token: string }>("POST", "/devices/pair", {
      pairingCode,
      capabilities: {
        platform: "ios",
        installId: "fictional-install-ios",
        suggestedName: "Fictional phone",
        hostableSourceTypes: ["photos"],
        pushBasedSourceTypes: ["photos"],
        multiDeviceModes: { photos: "partitioned" },
      },
    });
    this.token = paired.token;
    await this.send("POST", "/devices/sources/bulk-upsert", {
      sources: [{ type: "photos", accountId: "local", enabled: true }],
    });
  }

  private send(method: string, path: string, body: unknown): Promise<Response> {
    return this.call(path, { method, body: JSON.stringify(body) }, this.token);
  }

  /** Send the photo of this scene; a later number is a later photo. */
  async add(n: number): Promise<void> {
    const externalId = sceneName(n);
    const at = new Date(Date.UTC(2026, 4, 2, 12, n)).toISOString();
    await this.send("POST", "/documents", {
      documents: [
        {
          providerId: "photos",
          sourceId: PHOTOS,
          externalId,
          title: externalId,
          content: externalId,
          contentHash: `sha256:${createHash("sha256").update(externalId).digest("hex")}`,
          metadata: { documentType: "photo" },
          sourceCreatedAt: at,
          sourceUpdatedAt: at,
        },
      ],
    });
    await this.addCopy(n);
  }

  async addCopy(n: number, scene = sceneName(n)): Promise<void> {
    await this.send("PUT", "/documents/preview", {
      providerId: "photos",
      sourceId: PHOTOS,
      externalId: sceneName(n),
      contentType: "image/jpeg",
      width: 768,
      height: 576,
      capturedAt: new Date(Date.UTC(2026, 4, 2, 12, n)).toISOString(),
      image: Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
        Buffer.from(scene),
        Buffer.from([0xff, 0xd9]),
      ]).toString("base64"),
    });
  }

  assign(model: string | null): Promise<unknown> {
    return this.owner("PATCH", "/admin/config", {
      inference: { assignments: { "image-captioner": model } },
    });
  }

  details(): Promise<CaptionDetails> {
    return this.owner("GET", "/admin/image-captions");
  }

  reaches(expected: Partial<CaptionDetails>): Promise<void> {
    return vi.waitFor(async () => expect(await this.details()).toMatchObject(expected), WAIT);
  }
}
