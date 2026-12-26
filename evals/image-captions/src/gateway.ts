// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** An isolated gateway from this checkout, with a fictional phone that sends pictures to it. */

import type { LoadedPicture } from "./pictures.js";

const SOURCE = "photos:local";

export interface CaptionDetails {
  state: string;
  images: number;
  described: number;
  nothing: number;
  failed: number;
  waiting: number;
  reason?: string;
}

export interface Hit {
  title: string;
  imageMatch?: true;
}

export type EvalGateway = Awaited<ReturnType<typeof startGateway>>;

export const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function startGateway() {
  // The spawned gateway inherits this environment: nothing of a real install may reach it.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("OMNESIS_")) delete process.env[key];
  }
  process.env.OMNESIS_RUNTIME_MODE = "test";
  process.env.OMNESIS_TELEMETRY = "off";
  // The harness reads the environment when it loads.
  const { MultiCollectorHarness } =
    await import("../../../packages/collector/src/e2e/multi-collector-harness.js");
  const harness = new MultiCollectorHarness();
  await harness.start();

  const call = async (path: string, method: string, body?: unknown, token?: string) => {
    const reply = await fetch(`${harness.gatewayUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token ?? harness.bootstrapToken}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: reply.status, text: await reply.text() };
  };
  const json = async <T>(path: string, method = "GET", body?: unknown, token?: string) => {
    const { status, text } = await call(path, method, body, token);
    if (status >= 300) throw new Error(`${method} ${path}: HTTP ${status} ${text.slice(0, 300)}`);
    return (text === "" ? undefined : JSON.parse(text)) as T;
  };

  const { pairingCode } = await json<{ pairingCode: string }>("/admin/devices/pair", "POST", {
    kind: "ios",
  });
  const { token: phone } = await json<{ token: string }>("/devices/pair", "POST", {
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
  await json(
    "/devices/sources/bulk-upsert",
    "POST",
    { sources: [{ type: "photos", accountId: "local", enabled: true }] },
    phone,
  );

  const documents = new Map<string, string>();
  return {
    json,
    /** Change the configuration; the reply says why a model was refused. */
    configure: async (patch: unknown) => {
      const { status, text } = await call("/admin/config", "PATCH", patch);
      return { ok: status < 300, status, text: text.slice(0, 400) };
    },
    /** Send a photo whose own text says nothing about it. */
    async send(picture: LoadedPicture, order: number): Promise<void> {
      const name = `IMG_${String(2000 + order)}`;
      const at = new Date(Date.UTC(2026, 4, 2) - order * 31 * 3_600_000).toISOString();
      const about = { providerId: "photos", sourceId: SOURCE, externalId: picture.id };
      await json(
        "/documents",
        "POST",
        {
          documents: [
            {
              ...about,
              title: name,
              content: name,
              contentHash: `eval-${picture.id}`,
              metadata: { documentType: "photo" },
              sourceCreatedAt: at,
              sourceUpdatedAt: at,
            },
          ],
        },
        phone,
      );
      await json(
        "/documents/preview",
        "PUT",
        {
          ...about,
          contentType: "image/jpeg",
          width: picture.width,
          height: picture.height,
          capturedAt: at,
          image: picture.bytes.toString("base64"),
        },
        phone,
      );
      documents.set(name, picture.id);
    },
    indexedChunks: async () =>
      (await json<{ totalChunks?: number }>("/index/stats")).totalChunks ?? 0,
    captions: () => json<CaptionDetails>("/admin/image-captions"),
    status: () =>
      json<{ imageSearch?: { state: string; images: number; embedded: number } }>("/status"),
    async search(text: string): Promise<Array<{ id: string; imageMatch: boolean }>> {
      const { results } = await json<{ results: Hit[] }>("/search", "POST", { text });
      return results.map(({ title, imageMatch }) => ({
        id: documents.get(title) ?? title,
        imageMatch: imageMatch === true,
      }));
    },
    /** What the gateway kept for each picture, by picture. */
    async kept(): Promise<Map<string, string>> {
      const kept = new Map<string, string>();
      const { ids } = await json<{ ids: string[] }>("/documents/ids?sourceId=photos:local");
      for (let from = 0; from < ids.length; from += 100) {
        const { docs } = await json<{
          docs: Record<string, { title: string; caption?: { text: string } }>;
        }>("/documents/bulk", "POST", { ids: ids.slice(from, from + 100) });
        for (const { title, caption } of Object.values(docs)) {
          const id = documents.get(title);
          if (id && caption) kept.set(id, caption.text);
        }
      }
      return kept;
    },
    stop: () => harness.destroy(),
  };
}
