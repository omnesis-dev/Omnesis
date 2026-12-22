// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { appEvents, type AppEventName } from "./host.js";
import type { FromApplication } from "./messages.js";
import type { FieldType } from "./schema.js";

const cache = new WeakMap<FieldType, z.ZodType>();

/** The runtime check for a protocol type. Unknown fields are dropped. */
export function schemaFor(type: FieldType): z.ZodType {
  const known = cache.get(type);
  if (known) return known;
  const schema = create(type);
  cache.set(type, schema);
  return schema;
}

function create(type: FieldType): z.ZodType {
  switch (type.kind) {
    case "string":
      return z.string();
    case "number":
      return z.number();
    case "integer":
      return z.number().int();
    case "boolean":
      return z.boolean();
    case "enum":
      return z.enum(type.values as [string, ...string[]]);
    case "list":
      return z.array(schemaFor(type.of));
    case "shape":
      return z.object(
        Object.fromEntries(
          Object.entries(type.fields).map(([name, field]) => {
            const schema = schemaFor(field.type);
            return [
              name,
              field.optional ? schema.nullish().transform((v) => v ?? undefined) : schema,
            ];
          }),
        ),
      );
  }
}

const incoming = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("event"),
    seq: z.number().int().positive(),
    node: z.number().int().positive(),
    name: z.string(),
    value: z.unknown().optional(),
  }),
  z.object({
    type: z.literal("app"),
    name: z.enum(Object.keys(appEvents) as [AppEventName, ...AppEventName[]]),
    value: z.unknown().optional(),
  }),
  z.object({
    type: z.literal("hostResult"),
    call: z.number().int(),
    value: z.unknown().optional(),
  }),
  z.object({ type: z.literal("hostError"), call: z.number().int(), message: z.string() }),
]);

export function parseFromApplication(
  message: unknown,
): Exclude<FromApplication, { type: "hello" }> {
  return incoming.parse(message);
}
