// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Largest preview image the gateway stores. */
const MAX_THUMBNAIL_BYTES = 512 * 1024;
const THUMBNAIL_TYPES = new Set(["image/jpeg", "image/webp"]);

/** A result's preview as a path on the paired gateway; anything else is no picture. */
export function previewPath(value: unknown): string | undefined {
  const url = value && typeof value === "object" ? (value as { url?: unknown }).url : undefined;
  return typeof url === "string" && isPreviewPath(url) ? url : undefined;
}

export function isPreviewPath(value: unknown): value is string {
  return typeof value === "string" && /^\/documents\/[A-Za-z0-9_-]{1,256}\/preview$/.test(value);
}

/** The picture as a data URL a Find page can show without holding a credential. */
export async function readThumbnail(response: Response): Promise<string | null> {
  const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (!response.ok || !type || !THUMBNAIL_TYPES.has(type)) {
    await response.body?.cancel();
    return null;
  }
  const bytes = await readBounded(response);
  if (!bytes?.length) return null;
  let binary = "";
  for (let at = 0; at < bytes.length; at += 8192)
    binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return `data:${type};base64,${btoa(binary)}`;
}

async function readBounded(response: Response): Promise<Uint8Array | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_THUMBNAIL_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/** How many pictures a Find page asks the worker for at once. */
const CONCURRENT_THUMBNAILS = 4;

/**
 * The pictures of one Find page. The page redraws its rows often, so each
 * picture is asked for once and kept for as long as the page is open.
 */
export class FindThumbnails {
  private readonly images = new Map<string, Promise<string | null>>();
  private readonly drawn = new Set<string>();
  private readonly waiting: (() => void)[] = [];
  private active = 0;

  constructor(private readonly fetch: (resultId: string) => Promise<string | null>) {}

  /** Puts the picture over `icon`'s content once it can be drawn; until then the icon stays. */
  show(document: Document, icon: HTMLElement, result: { id: string; preview?: string }): void {
    const path = result.preview;
    if (!path) return;
    let image = this.images.get(path);
    if (!image) {
      image = this.load(result.id).catch(() => null);
      this.images.set(path, image);
    }
    void image.then((source) => {
      if (!source || !icon.isConnected) return;
      const img = document.createElement("img");
      img.alt = "";
      img.className = "find-thumbnail";
      img.hidden = !this.drawn.has(path);
      img.addEventListener("load", () => {
        this.drawn.add(path);
        img.hidden = false;
      });
      img.addEventListener("error", () => img.remove());
      img.src = source;
      icon.appendChild(img);
    });
  }

  /** A new search asks again for the pictures that could not be fetched. */
  forgetMissing(): void {
    for (const [path, image] of this.images)
      void image.then((source) => {
        if (!source && this.images.get(path) === image) this.images.delete(path);
      });
  }

  private async load(resultId: string): Promise<string | null> {
    if (this.active >= CONCURRENT_THUMBNAILS)
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active++;
    try {
      return await this.fetch(resultId);
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}
