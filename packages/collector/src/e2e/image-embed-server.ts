// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A loopback model server that embeds pictures and words into one space, for
 * tests of image search. It "sees" the subject named in the bytes of a picture
 * made by {@link pictureOf}, and places a query near every subject it names.
 */

import { createServer } from "node:http";
import { inflateSync } from "node:zlib";
import type { AddressInfo } from "node:net";

const SUBJECTS = ["lighthouse", "bicycle", "pancakes", "tractor"] as const;
export type Subject = (typeof SUBJECTS)[number];

/** Colours of the plain squares a gateway checks a model with, told apart by their first pixel. */
const COLOURS = ["red", "green", "blue", "yellow"] as const;
export function colourOf(png: Buffer): string {
  const at = png.indexOf("IDAT");
  const pixels = inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)));
  const [r, g, b] = [pixels[1]! > 128, pixels[2]! > 128, pixels[3]! > 128];
  return r && g && b ? "grey" : r ? (g ? "yellow" : "red") : g ? "green" : "blue";
}

/** A stand-in for a photo of `subject`: a JPEG signature, then the name. */
export function pictureOf(subject: Subject, take = 1): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.from(`${subject} ${take}`),
    Buffer.from([0xff, 0xd9]),
  ]);
}

export interface ImageEmbedServer {
  url: string;
  /** Model named by each request that carried a photo, in order. */
  readonly pictures: string[];
  /** While true, requests carrying a photo wait. */
  hold(held: boolean): void;
  close(): Promise<void>;
}

/**
 * Serves `models`; each lays the subjects out in its own order. On a `host`
 * other than loopback it is a model on another machine.
 */
export async function startImageEmbedServer(
  models: readonly string[],
  host = "127.0.0.1",
): Promise<ImageEmbedServer> {
  const pictures: string[] = [];
  let released: Promise<void> = Promise.resolve();
  let release = () => {};
  const vector = (model: string, text: string, isQuery: boolean): number[] => {
    // Words that name no subject still differ a little from each other.
    const wobble = (i: number) => (isQuery ? (((text.length * (i + 3)) % 7) - 3) / 60 : 0);
    const values = SUBJECTS.map((subject, i) => (text.includes(subject) ? 1 : wobble(i)));
    values.push(isQuery ? 1 : 0.1);
    values.push(
      ...COLOURS.map((name) => (text === name || text.includes(`plain ${name}`) ? 1 : 0)),
    );
    return models.indexOf(model) % 2 === 0 ? values : values.reverse();
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.method === "GET") {
        send(200, { object: "list", data: models.map((id) => ({ id, object: "model" })) });
        return;
      }
      const { model, messages } = JSON.parse(Buffer.concat(chunks).toString()) as {
        model: string;
        messages?: Array<{ content: Array<{ text?: string; image_url?: { url: string } }> }>;
      };
      const part = messages?.[0]?.content[0];
      if (!part) {
        send(400, { error: "messages expected" });
        return;
      }
      const answer = (text: string) =>
        send(200, {
          object: "list",
          model,
          data: [
            { object: "embedding", index: 0, embedding: vector(model, text, !part.image_url) },
          ],
        });
      if (!part.image_url) {
        answer(part.text ?? "");
        return;
      }
      const bytes = Buffer.from(part.image_url.url.split(",")[1]!, "base64");
      const isPhoto = part.image_url.url.startsWith("data:image/jpeg");
      const seen = isPhoto ? bytes.toString("latin1") : colourOf(bytes);
      if (isPhoto) pictures.push(model);
      void (isPhoto ? released : Promise.resolve()).then(() => answer(seen));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return {
    url: `http://${host}:${(server.address() as AddressInfo).port}`,
    pictures,
    hold(held) {
      release();
      if (held) released = new Promise((resolve) => (release = resolve));
    },
    close() {
      release();
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
