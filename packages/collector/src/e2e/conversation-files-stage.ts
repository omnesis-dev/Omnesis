// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the journeys of a source's recent items find on their gateway: `example-chat`, a computer's
 * chats, some of which hold pictures, PDFs and recordings. One has more files than a row shows.
 *
 *   conversation-files-stage.ts <gateway url> <config dir>
 *     Puts them in place and ends.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GatewayWsClient, HttpGatewayClient } from "@omnesis/gateway-client";
import { SourceType, type DeviceCapability } from "@omnesis/types";
import { descriptor } from "./native-live-collectors.js";
import { jpegOf, SIZE } from "./native-live-pictures.js";
import { caller, device } from "./source-dates-stage.js";

const CHAT = "example-chat";
const CHAT_ID = `${CHAT}:local`;
const MINUTE = 60_000;
/** How long the gateway may take to accept every small copy. */
const COPIES_MS = 30_000;

interface File {
  name: string;
  type: string;
  /** The scene its small copy shows. Without one it has no copy. */
  scene?: string;
}

interface Chat {
  title: string;
  says: string;
  /** Minutes since its last message. */
  ago: number;
  files: File[];
}

const photo = (name: string, scene: string): File => ({ name, type: "image/jpeg", scene });
const pdf = (name: string): File => ({ name, type: "application/pdf" });

const CHATS: Chat[] = [
  {
    title: "Rowing club",
    says: "Maya Reeves: The shore is clear again, photos attached.",
    ago: 12,
    files: [
      photo("kayak-on-the-shore.jpg", "IMG_2041"),
      photo("lighthouse-in-the-evening.jpg", "IMG_3001"),
      pdf("Saturday plan.pdf"),
    ],
  },
  {
    title: "Jamie Lopez",
    says: "Me: See you at the studio at ten.",
    ago: 95,
    files: [],
  },
  {
    title: "Harvest supper",
    says: "David Lin: Here is everything from last night.",
    ago: 260,
    files: [
      photo("tractor.jpg", "IMG_3003"),
      photo("hammock.jpg", "IMG_2043"),
      { name: "Toast.m4a", type: "audio/mp4" },
      photo("bicycle-by-the-wall.jpg", "IMG_3002"),
      pdf("Menu.pdf"),
      photo("telescope.jpg", "IMG_2042"),
      ...Array.from({ length: 24 }, (_, index) => photo(`supper-${index + 1}.jpg`, "IMG_2041")),
    ],
  },
  {
    title: "Sarah Mendez",
    says: "Sarah Mendez: The signed agreement, for your files.",
    ago: 1500,
    files: [pdf("Rental agreement.pdf")],
  },
];

export async function stageConversationFiles(gateway: {
  url: string;
  token: string;
}): Promise<void> {
  const { url } = gateway;
  const capabilities: DeviceCapability = { hostableSourceTypes: [SourceType(CHAT)] };
  const computer = await device(url, caller(url, gateway.token), {
    name: "kitchen computer",
    kind: "collector",
    capabilities,
    types: [CHAT],
  });
  const now = Date.now();
  const document = (input: {
    externalId: string;
    title: string;
    content: string;
    at: number;
    metadata: object;
  }) => {
    const at = new Date(input.at).toISOString();
    return {
      providerId: "example",
      sourceId: CHAT_ID,
      externalId: input.externalId,
      title: input.title,
      content: input.content,
      contentHash: `sha256:${createHash("sha256").update(input.externalId).digest("hex")}`,
      metadata: input.metadata,
      sourceCreatedAt: at,
      sourceUpdatedAt: at,
    };
  };
  const files = CHATS.flatMap((chat) =>
    chat.files.map((file, index) => ({
      ...file,
      externalId: `${chat.title}/att/${index}`,
      // The first is the newest, which is the order a row shows them in.
      at: now - chat.ago * MINUTE - index * 1000,
    })),
  );
  await computer.call("/documents/with-cursor", {
    providerId: "example",
    sourceId: CHAT_ID,
    documents: [
      ...CHATS.map((chat) =>
        document({
          externalId: chat.title,
          title: chat.title,
          content: chat.says,
          at: now - (chat.ago + 30) * MINUTE,
          metadata: { documentType: "conversation" },
        }),
      ),
      ...files.map((file) =>
        document({
          externalId: file.externalId,
          title: file.name,
          content: file.name,
          at: file.at,
          metadata: { documentType: "attachment", extra: { mimeType: file.type } },
        }),
      ),
    ],
    cursor: { at: now },
    hasMore: false,
  });

  const client = new HttpGatewayClient(url, computer.token);
  const giveUp = Date.now() + COPIES_MS;
  // The gateway takes small copies from a computer that has told it which sources make them.
  const connection = new GatewayWsClient(url, computer.token, { capabilities });
  connection.onCommand(async ({ type }) => {
    if (type !== "source.descriptors") throw new Error(`Unknown command: ${type}`);
    return {
      descriptors: [descriptor(CHAT, "Example Chat", { documentPreviews: true })],
      hostname: "kitchen.example.com",
    };
  });
  connection.connect();
  for (const { externalId, scene } of files) {
    if (!scene) continue;
    const bytes = await jpegOf(scene);
    for (;;) {
      const stored = await client.putDocumentPreview({
        providerId: "example",
        sourceId: CHAT_ID,
        externalId,
        contentType: "image/jpeg",
        ...SIZE,
        capturedAt: new Date(now).toISOString(),
        bytes,
      });
      if (stored.outcome === "stored") break;
      if (stored.outcome !== "transient" || Date.now() > giveUp) {
        throw new Error(`${externalId}: ${JSON.stringify(stored)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  connection.disconnect();
}

if (process.argv[1] === import.meta.filename) {
  const [url, configDir] = process.argv.slice(2);
  if (!url || !configDir) {
    process.stderr.write("usage: conversation-files-stage.ts <gateway url> <config dir>\n");
    process.exit(2);
  }
  await stageConversationFiles({
    url: new URL(url).origin,
    token: readFileSync(join(configDir, "token"), "utf8").trim(),
  });
}
