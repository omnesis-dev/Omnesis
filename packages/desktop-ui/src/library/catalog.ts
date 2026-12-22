// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { z } from "zod";
import { Model } from "../runtime/model.js";
import { isAbort, query, type LibraryApi } from "./api.js";
import { sourceDescriptor, type SourceDescriptor } from "./descriptors.js";
import type { Icon } from "../protocol/shapes.js";
import type { UiRuntime } from "../runtime/runtime.js";

const REFRESH_MS = 60_000;
const RETRY_MS = 5_000;

const meta = z.looseObject({ label: z.string().nullish(), icon: z.string().nullish() });
type Meta = z.infer<typeof meta>;

/** A descriptor that newer code cannot read is left out instead of hiding every other one. */
const descriptorList = z
  .object({ items: z.array(z.unknown()) })
  .transform(({ items }) => items.flatMap((item) => sourceDescriptor.safeParse(item).data ?? []));

const words = (type: string): string => {
  const text = type.replaceAll("-", " ").trim();
  return text ? text[0]!.toUpperCase() + text.slice(1) : "Source";
};

/** The name and logo of every kind of source, and what the library's computers can add. */
export class SourceCatalog extends Model {
  readonly #api: LibraryApi;
  #descriptors: readonly SourceDescriptor[] | undefined;
  #meta = new Map<string, Meta>();
  #refreshing: Promise<void> | undefined;
  #timer: NodeJS.Timeout | undefined;

  constructor(api: LibraryApi) {
    super();
    this.#api = api;
    this.own(() => clearTimeout(this.#timer));
    void this.refresh();
  }

  /** Undefined until they are first read. */
  get descriptors(): readonly SourceDescriptor[] | undefined {
    return this.#descriptors;
  }

  descriptor(type: string): SourceDescriptor | undefined {
    return this.#descriptors?.find(({ id }) => id === type);
  }

  name(type: string, account?: string): string {
    return (
      (account === undefined ? undefined : this.#meta.get(`${type}:${account}`)?.label) ??
      this.#meta.get(type)?.label ??
      this.descriptor(type)?.name ??
      words(type)
    );
  }

  icon(runtime: UiRuntime, type: string, account?: string): Icon {
    const image =
      (account === undefined ? undefined : this.#meta.get(`${type}:${account}`)?.icon) ??
      this.#meta.get(type)?.icon;
    const parts = /^data:(image\/[a-z+.-]+);base64,(.+)$/s.exec(image ?? "");
    if (!parts) return { symbol: "source" };
    const id = `source-icon-${createHash("sha256").update(parts[2]!).digest("base64url")}`;
    if (!runtime.hasAsset(id)) runtime.asset(parts[1]!, Buffer.from(parts[2]!, "base64"), id);
    return { symbol: "source", asset: id };
  }

  /** What one computer can collect, asked of that computer. */
  async forDevice(deviceId: string, type: string): Promise<SourceDescriptor | undefined> {
    const items = await this.#api.json(
      "GET",
      `/admin/sources/descriptors${query({ deviceId })}`,
      descriptorList,
    );
    return items.find(({ id }) => id === type);
  }

  refresh(): Promise<void> {
    return (this.#refreshing ??= this.#read().finally(() => (this.#refreshing = undefined)));
  }

  async #read(): Promise<void> {
    clearTimeout(this.#timer);
    let next = REFRESH_MS;
    try {
      const [descriptors, all] = await Promise.all([
        this.#api.json("GET", "/admin/source-descriptors", descriptorList),
        this.#api.json("GET", "/portal/source-meta.json", z.record(z.string(), z.unknown())),
      ]);
      if (this.disposed) return;
      this.#descriptors = descriptors;
      this.#meta = new Map(
        Object.entries(all).flatMap(([type, value]) => {
          const entry = meta.safeParse(value);
          return entry.success ? [[type, entry.data] as const] : [];
        }),
      );
      this.changed();
    } catch (error) {
      // The list of sources already says when the library is out of reach.
      if (isAbort(error)) return;
      next = RETRY_MS;
    }
    if (!this.disposed) this.#timer = setTimeout(() => void this.refresh(), next);
  }
}
