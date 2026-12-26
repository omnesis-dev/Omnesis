// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The pictures of the native live-gateway lanes: a source whose documents were
 * read before the gateway kept small copies, one that is only ever read whole,
 * and the scripted model that says what a picture shows.
 *
 *  - `example-album` reads its pictures alone. Each time it is asked it gets a
 *    step further: the first pass brings one picture and never ends, so it can
 *    be stopped; the second ends without one it could not fetch; the third
 *    brings that one.
 *  - `example-scans` says its pictures come only with the whole source. It is
 *    never read, so a pass asked for stays under way.
 */

import { createHash } from "node:crypto";
import { HttpGatewayClient } from "@omnesis/gateway-client";
import {
  AccountId,
  ProviderId,
  SourceId,
  SourceType,
  type ResyncContentSupport,
} from "@omnesis/types";
import { startOpenAiServer, type OpenAiServerHandle } from "./brain-bench/openai-server.js";
import { colourOf } from "./image-embed-server.js";

export const ALBUM_TYPE = "example-album";
export const SCANS_TYPE = "example-scans";
export const ALBUM_ID = `${ALBUM_TYPE}:local`;

/** What a collector hosting both types announces they can be limited to. */
export const PICTURE_CONTENTS: Record<string, ResyncContentSupport[]> = {
  [ALBUM_TYPE]: [{ content: "pictures", narrow: true, note: "may-miss-expired" }],
  [SCANS_TYPE]: [{ content: "pictures", narrow: false, note: "whole-source" }],
};

/** The album's pictures, by title, and what the model says of each. No document holds these words. */
const SCENES: Record<string, string> = {
  IMG_2041: "A turquoise kayak rests on a pebble shore.",
  IMG_2042: "A brass telescope points at a cloudy sky.",
  IMG_2043: "A striped hammock hangs between two poles.",
};
const TITLES = Object.keys(SCENES);
const TAKEN_AT = "2026-05-02T12:00:00.000Z";

interface ImagePart {
  image_url?: { url: string };
}

/** Names the colour of a test picture, and says what an album picture shows. Any other shows the first scene. */
export function startVisionModel(): Promise<OpenAiServerHandle> {
  return startOpenAiServer({
    modelId: "scripted-vision",
    respond: (messages) => {
      const contents = messages.map(({ content }) => content as string | ImagePart[] | null);
      const url = contents
        .flatMap((content) => (Array.isArray(content) ? content : []))
        .find((part) => part.image_url)?.image_url?.url;
      if (!url) return { kind: "text", text: "There is no picture." };
      const bytes = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
      if (url.startsWith("data:image/png")) return { kind: "text", text: colourOf(bytes) };
      const title = TITLES.find((name) => bytes.includes(name)) ?? "IMG_2041";
      return { kind: "text", text: SCENES[title]! };
    },
  });
}

/** The gateway as the computer that hosts the album. */
export interface PictureHost {
  gatewayUrl: string;
  token: string;
}

const clientOf = ({ gatewayUrl, token }: PictureHost) => new HttpGatewayClient(gatewayUrl, token);

/** Stores the album's documents, none with a small copy. */
export async function fillAlbum(host: PictureHost): Promise<void> {
  await clientOf(host).upsertDocuments(
    TITLES.map((title) => ({
      providerId: ProviderId("example"),
      sourceId: SourceId(ALBUM_ID),
      sourceType: SourceType(ALBUM_TYPE),
      accountId: AccountId("local"),
      externalId: title,
      title,
      content: title,
      contentHash: `sha256:${createHash("sha256").update(title).digest("hex")}`,
      metadata: { documentType: "photo" },
      sourceCreatedAt: TAKEN_AT,
      sourceUpdatedAt: TAKEN_AT,
    })),
  );
}

/** When each pass that was run had been asked for, in order. */
const asked: string[] = [];

/** Runs the step the album's waiting pass is at, when it has one. */
export async function readAlbumPictures(host: PictureHost): Promise<void> {
  const response = await fetch(`${host.gatewayUrl}/sync-state/${encodeURIComponent(ALBUM_ID)}`, {
    headers: { Authorization: `Bearer ${host.token}` },
  });
  if (!response.ok) throw new Error(`the album's sync state: ${response.status}`);
  const state = (await response.json()) as {
    wipeEpoch?: number;
    contentPasses?: Array<{ content: string; requestedAt: string }>;
  };
  const pass = state.contentPasses?.find(({ content }) => content === "pictures");
  if (!pass || asked.includes(pass.requestedAt)) return;
  const step = asked.push(pass.requestedAt) - 1;
  const title = TITLES[step];
  const client = clientOf(host);
  if (title) {
    const stored = await client.putDocumentPreview({
      providerId: "example",
      sourceId: ALBUM_ID,
      externalId: title,
      contentType: "image/jpeg",
      width: 768,
      height: 576,
      capturedAt: TAKEN_AT,
      bytes: Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
        Buffer.from(title),
        Buffer.from([0xff, 0xd9]),
      ]),
    });
    if (stored.outcome !== "stored") throw new Error(`${title}: ${JSON.stringify(stored)}`);
  }
  await client.commitContentPass(SourceId(ALBUM_ID), "pictures", {
    requestedAt: pass.requestedAt,
    wipeEpoch: state.wipeEpoch,
    outcome: step === 0 ? "running" : "done",
    cursor: { step },
    seen: step === 1 ? 2 : 1,
    added: title ? 1 : 0,
    failed: step === 1 ? 1 : 0,
  });
}
