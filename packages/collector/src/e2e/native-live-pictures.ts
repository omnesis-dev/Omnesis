// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The pictures of the native live-gateway lanes and the picture journeys: a
 * source whose documents were read before the gateway kept small copies, one
 * that is only ever read whole, one whose copies are already there, and the
 * scripted model that says what a picture shows.
 *
 *  - `example-album` reads its pictures alone. Each time it is asked it gets a
 *    step further: the first pass brings one picture and never ends, so it can
 *    be stopped; the second ends without one it could not fetch; the third
 *    brings that one. The picture journeys' album also reads its PDFs alone:
 *    the first pass ends early with a reason, the next never ends.
 *  - `example-scans` says its pictures come only with the whole source. It is
 *    never read, so a pass asked for stays under way.
 *  - `example-gallery` holds pictures that already have their copy.
 */

import { createHash } from "node:crypto";
import sharp from "sharp";
import { HttpGatewayClient } from "@omnesis/gateway-client";
import {
  AccountId,
  ProviderId,
  SourceId,
  SourceType,
  type ResyncContentSupport,
} from "@omnesis/types";
import { startOpenAiServer, type OpenAiServerHandle } from "./brain-bench/openai-server.js";
import { colourOf, type Subject } from "./image-embed-server.js";

export const ALBUM_TYPE = "example-album";
export const SCANS_TYPE = "example-scans";
export const GALLERY_TYPE = "example-gallery";
export const ALBUM_ID = `${ALBUM_TYPE}:local`;
export const GALLERY_ID = `${GALLERY_TYPE}:local`;

/** What a collector hosting both types announces they can be limited to. */
export const PICTURE_CONTENTS: Record<string, ResyncContentSupport[]> = {
  [ALBUM_TYPE]: [{ content: "pictures", narrow: true, note: "may-miss-expired" }],
  [SCANS_TYPE]: [{ content: "pictures", narrow: false, note: "whole-source" }],
};

/** What the computer of the picture journeys announces. */
export const JOURNEY_CONTENTS: Record<string, ResyncContentSupport[]> = {
  ...PICTURE_CONTENTS,
  [ALBUM_TYPE]: [...PICTURE_CONTENTS[ALBUM_TYPE]!, { content: "pdfs", narrow: true }],
};

interface Scene {
  /** What the model says of it. No document holds these words. */
  says: string;
  /** What the picture shows, for a model that compares pictures with words. */
  subject: Subject | "";
  drawing: string;
}

const ALBUM: Record<string, Scene> = {
  IMG_2041: {
    says: "A turquoise kayak rests on a pebble shore.",
    subject: "",
    drawing: `<rect width="768" height="576" fill="#d9c9a8"/><rect width="768" height="230" fill="#9cc9dd"/>
      <path d="M90 330 Q384 480 678 330 Q384 400 90 330Z" fill="#1fa8a0"/>`,
  },
  IMG_2042: {
    says: "A brass telescope points at a cloudy sky.",
    subject: "",
    drawing: `<rect width="768" height="576" fill="#8d9bb0"/><ellipse cx="560" cy="120" rx="150" ry="50" fill="#dfe4ea"/>
      <path d="M200 400 L480 190 L510 230 L230 430Z" fill="#b98a2f"/><path d="M330 330 L270 560 M330 330 L400 560" stroke="#4d3a1c" stroke-width="14"/>`,
  },
  IMG_2043: {
    says: "A striped hammock hangs between two poles.",
    subject: "",
    drawing: `<rect width="768" height="576" fill="#b9d8a4"/><path d="M110 90 V520 M658 90 V520" stroke="#6b4a2b" stroke-width="22"/>
      <path d="M110 200 Q384 520 658 200" fill="none" stroke="#c9483b" stroke-width="60" stroke-dasharray="26 18"/>`,
  },
};
const GALLERY: Record<string, Scene> = {
  IMG_3001: {
    says: "A white tower with a lamp stands above a rocky shore.",
    subject: "lighthouse",
    drawing: `<rect width="768" height="576" fill="#33527a"/><rect y="440" width="768" height="136" fill="#4d4a45"/>
      <path d="M340 440 L360 170 H410 L430 440Z" fill="#f3efe6"/><rect x="352" y="125" width="66" height="45" fill="#f2c14e"/>`,
  },
  IMG_3002: {
    // Longer than the lines a phone shows of a description under an answer.
    says:
      "Two spoked wheels lean against a brick wall. A dark frame joins them, with a flat saddle " +
      "at the back and a straight handlebar at the front. The bricks are a warm red and the " +
      "ground is bare. Nobody stands beside it, no sign hangs on the wall, and nothing in the " +
      "picture tells where it was taken or whose it is. The light falls evenly from the left.",
    subject: "bicycle",
    drawing: `<rect width="768" height="576" fill="#a65b43"/><g fill="none" stroke="#17222b" stroke-width="14">
      <circle cx="240" cy="380" r="105"/><circle cx="530" cy="380" r="105"/><path d="M240 380 L330 230 H490 L530 380 M330 230 L385 380 H240 M385 380 L490 230 M470 190 H530"/></g>`,
  },
  IMG_3003: {
    says: "A green machine with tall rear tyres crosses a ploughed field.",
    subject: "tractor",
    drawing: `<rect width="768" height="576" fill="#a8cde0"/><rect y="420" width="768" height="156" fill="#7a5433"/>
      <path d="M240 260 H400 V160 H510 V380 H240Z" fill="#3c8a3f"/><circle cx="480" cy="390" r="90" fill="#1e1e1e"/><circle cx="270" cy="420" r="55" fill="#1e1e1e"/>`,
  },
};
const SCENES = { ...ALBUM, ...GALLERY };
/** Why the first pass over the album's PDFs ends early. */
const PDFS_REASON = "The album service stopped answering.";
const ALBUM_TITLES = Object.keys(ALBUM);
const TAKEN_AT = "2026-05-02T12:00:00.000Z";
export const SIZE = { width: 768, height: 576 };

/** The drawing as a JPEG that carries, in a comment, its title and what it shows. */
export async function jpegOf(title: string): Promise<Buffer> {
  const { drawing, subject } = SCENES[title]!;
  const jpeg = await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="768" height="576">${drawing}</svg>`,
    ),
  )
    .jpeg()
    .toBuffer();
  const comment = Buffer.from(`${title} ${subject}`);
  const marker = Buffer.from([0xff, 0xfe, 0, comment.length + 2]);
  return Buffer.concat([jpeg.subarray(0, 2), marker, comment, jpeg.subarray(2)]);
}

interface ImagePart {
  image_url?: { url: string };
}

/** How the scripted model behaves for a while. */
export interface VisionBehaviour {
  /** Settles when a description may be written. */
  ready?: () => Promise<void>;
  /** Whether the model gives an error on this picture. */
  refuses?: (title: string) => boolean;
}

/** Names the colour of a test picture, and says what a known picture shows. Any other shows the first scene. */
export function startVisionModel(
  behaviour: VisionBehaviour = {},
  host?: string,
): Promise<OpenAiServerHandle> {
  return startOpenAiServer({
    host,
    modelId: "scripted-vision",
    respond: async (messages) => {
      const contents = messages.map(({ content }) => content as string | ImagePart[] | null);
      const url = contents
        .flatMap((content) => (Array.isArray(content) ? content : []))
        .find((part) => part.image_url)?.image_url?.url;
      if (!url) return { kind: "text", text: "There is no picture." };
      const bytes = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
      if (url.startsWith("data:image/png")) return { kind: "text", text: colourOf(bytes) };
      const title = Object.keys(SCENES).find((name) => bytes.includes(name)) ?? "IMG_2041";
      await behaviour.ready?.();
      if (behaviour.refuses?.(title)) {
        return { kind: "httpError", status: 422, message: "This picture cannot be read." };
      }
      return { kind: "text", text: SCENES[title]!.says };
    },
  });
}

/** The gateway as the computer that hosts the album. */
export interface PictureHost {
  gatewayUrl: string;
  token: string;
}

const clientOf = ({ gatewayUrl, token }: PictureHost) => new HttpGatewayClient(gatewayUrl, token);

const store = (host: PictureHost, type: string, titles: string[]) =>
  clientOf(host).upsertDocuments(
    titles.map((title) => ({
      providerId: ProviderId("example"),
      sourceId: SourceId(`${type}:local`),
      sourceType: SourceType(type),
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

async function sendCopy(host: PictureHost, sourceId: string, title: string): Promise<void> {
  const stored = await clientOf(host).putDocumentPreview({
    providerId: "example",
    sourceId,
    externalId: title,
    contentType: "image/jpeg",
    ...SIZE,
    capturedAt: TAKEN_AT,
    bytes: await jpegOf(title),
  });
  if (stored.outcome !== "stored") throw new Error(`${title}: ${JSON.stringify(stored)}`);
}

/** Stores the album's documents, none with a small copy. */
export async function fillAlbum(host: PictureHost): Promise<void> {
  await store(host, ALBUM_TYPE, ALBUM_TITLES);
}

/** Stores the scans' documents, none with a small copy. */
export async function fillScans(host: PictureHost): Promise<void> {
  await store(host, SCANS_TYPE, ["SCAN_0001", "SCAN_0002"]);
}

/** Stores the gallery's documents, each with its small copy. */
export async function fillGallery(host: PictureHost): Promise<void> {
  const titles = Object.keys(GALLERY);
  await store(host, GALLERY_TYPE, titles);
  for (const title of titles) await sendCopy(host, GALLERY_ID, title);
}

/** When each pass that was run had been asked for, in order. */
const asked: Record<"pictures" | "pdfs", string[]> = { pictures: [], pdfs: [] };

/** Runs the step each waiting pass of the album is at. */
export async function readAlbum(host: PictureHost): Promise<void> {
  const response = await fetch(`${host.gatewayUrl}/sync-state/${encodeURIComponent(ALBUM_ID)}`, {
    headers: { Authorization: `Bearer ${host.token}` },
  });
  if (!response.ok) throw new Error(`the album's sync state: ${response.status}`);
  const state = (await response.json()) as {
    wipeEpoch?: number;
    contentPasses?: Array<{ content: string; requestedAt: string }>;
  };
  for (const content of ["pictures", "pdfs"] as const) {
    const pass = state.contentPasses?.find((one) => one.content === content);
    if (!pass || asked[content].includes(pass.requestedAt)) continue;
    const step = asked[content].push(pass.requestedAt) - 1;
    await clientOf(host).commitContentPass(SourceId(ALBUM_ID), content, {
      requestedAt: pass.requestedAt,
      wipeEpoch: state.wipeEpoch,
      cursor: { step },
      ...(content === "pictures" ? await readPictures(host, step) : readPdfs(step)),
    });
  }
}

async function readPictures(host: PictureHost, step: number) {
  const title = ALBUM_TITLES[step];
  if (title) await sendCopy(host, ALBUM_ID, title);
  return {
    outcome: step === 0 ? ("running" as const) : ("done" as const),
    seen: step === 1 ? 2 : 1,
    added: title ? 1 : 0,
    failed: step === 1 ? 1 : 0,
  };
}

const readPdfs = (step: number) =>
  step === 0
    ? { outcome: "failed" as const, reason: PDFS_REASON, seen: 4, added: 1, failed: 0 }
    : { outcome: "running" as const, seen: 4, added: 2, failed: 0 };
