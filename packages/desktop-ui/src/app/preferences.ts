// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { Model } from "../runtime/model.js";

const values = z.record(z.string(), z.unknown());

/**
 * Choices about this window and this person, such as the theme or a reminder they dismissed. They are
 * kept apart from the library, hold nothing private, and a damaged file only brings defaults back.
 */
export class Preferences extends Model {
  readonly #path: string | undefined;
  readonly #onError: (error: unknown) => void;
  #values: Record<string, unknown>;

  /** Without a path the choices last as long as the application runs. */
  constructor(path?: string, onError: (error: unknown) => void = () => {}) {
    super();
    this.#path = path;
    this.#onError = onError;
    this.#values = path === undefined ? {} : read(path);
  }

  get<T extends z.ZodType>(name: string, schema: T, fallback: z.output<T>): z.output<T> {
    const saved = schema.safeParse(this.#values[name]);
    return saved.success ? saved.data : fallback;
  }

  /** A choice that cannot be saved still holds until the application closes. */
  set(name: string, value: unknown): void {
    this.#values = { ...this.#values, [name]: value };
    this.changed();
    if (this.#path === undefined) return;
    try {
      mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
      const next = `${this.#path}.${process.pid}`;
      writeFileSync(next, JSON.stringify(this.#values), { mode: 0o600 });
      renameSync(next, this.#path);
    } catch (error) {
      this.#onError(error);
    }
  }
}

function read(path: string): Record<string, unknown> {
  try {
    return values.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return {};
  }
}
