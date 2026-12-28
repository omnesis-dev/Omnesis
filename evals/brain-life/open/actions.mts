// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { jsonReply } from "../dialogue-protocol.mjs";
import type { NextTurn } from "../../../packages/collector/src/e2e/brain-bench/puppet-plan.js";

type Offered = { function: { name: string; parameters: Record<string, unknown> } };
const object = (properties: Record<string, unknown>) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});
const one = (value: string) => ({ type: "string", enum: [value] });
const raw = z.record(z.string(), z.unknown());
const field = z.object({
  type: z.enum(["object", "string", "integer", "number", "boolean", "array", "null"]).optional(),
  anyOf: z.array(raw).optional(),
  properties: z.record(z.string(), raw).optional(),
  required: z.array(z.string()).optional(),
  items: raw.optional(),
  additionalProperties: z.union([z.literal(false), raw]).optional(),
  enum: z.array(z.union([z.string(), z.number()])).optional(),
  minLength: z.number().optional(),
  maxLength: z.number().optional(),
  minItems: z.number().optional(),
  maxItems: z.number().optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
});

// The CLI's strict schema requires closed objects with every field present.
// Distinguish an omitted argument from a deliberate clear. Give maps with
// arbitrary document IDs a closed wire representation. Never ask the model
// to escape a JSON document as the contents of another string.
function strict(input: unknown, key?: string): Record<string, unknown> {
  const {
    type,
    anyOf,
    properties = {},
    required = [],
    additionalProperties,
    items,
    ...bounds
  } = field.parse(input);
  if (anyOf) return { anyOf: anyOf.map((value) => strict(value)) };
  // The two loop tools leave deadline unconstrained. Offer their documented
  // object shape and the gateway's legacy string form without admitting an
  // opaque JSON blob as an alternative at every field.
  if (!type && key === "deadline")
    return strict({
      anyOf: [
        { type: "string", minLength: 1 },
        { type: "null" },
        {
          type: "object",
          required: ["type"],
          properties: {
            type: { type: "string", enum: ["any_time", "by", "approximate", "on_day"] },
            date: { type: "string" },
            note: { type: "string" },
          },
        },
      ],
    });
  if (!type) throw Error("Unknown tool schema");
  if (type === "null") return object({ setNull: one("yes") });
  if (type === "array") return { type, items: strict(items), ...bounds };
  if (type !== "object") return { type, ...bounds };
  if (additionalProperties) {
    if (Object.keys(properties).length) throw Error("Mixed map and fixed fields");
    return object({
      entriesByKey: {
        type: "array",
        items: object({ key: { type: "string" }, value: strict(additionalProperties) }),
      },
    });
  }
  return object(
    Object.fromEntries(
      Object.entries(properties).map(([name, child]) => {
        if (name === "entriesByKey" || name === "setNull") throw Error("Reserved tool field");
        const value = strict(child, name);
        return [name, required.includes(name) ? value : { anyOf: [value, { type: "null" }] }];
      }),
    ),
  );
}
const entryList = z.array(z.strictObject({ key: z.string().min(1), value: z.unknown() }));
function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode);
  if (!value || typeof value !== "object") return value;
  if (Object.hasOwn(value, "setNull")) return null;
  if ("entriesByKey" in value) {
    const entries = entryList.parse(value.entriesByKey);
    const seen = new Set(["__proto__", "prototype", "constructor"]);
    return Object.fromEntries(
      entries.map(({ key, value }) => {
        if (seen.has(key)) throw Error("Invalid map key");
        seen.add(key);
        return [key, decode(value)];
      }),
    );
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, decode(v)]),
  );
}

const action = z.strictObject({
  next: z.union([
    z.strictObject({ tool: z.string(), arguments: raw }),
    z.strictObject({ answer: z.string().trim().min(1).max(16_000) }),
  ]),
});
export function actions(tools: Offered[]) {
  const shapes = new Map(tools.map(({ function: fn }) => [fn.name, strict(fn.parameters)]));
  return {
    schema: object({
      next: {
        anyOf: [
          object({ answer: { type: "string", minLength: 1, maxLength: 16_000 } }),
          ...Array.from(shapes, ([name, parameters]) =>
            object({ tool: one(name), arguments: parameters }),
          ),
        ],
      },
    }),
    read(text: string, phase: (stage: string) => void): NextTurn {
      phase("action-json");
      const payload = jsonReply(text);
      phase("action-envelope");
      const reply = action.parse(payload).next;
      if ("answer" in reply) return { kind: "final", text: reply.answer };
      phase("unauthorized-tool");
      const shape = shapes.get(reply.tool);
      if (!shape) throw Error("Tool was not offered");
      phase("action-arguments");
      const checked = z.fromJSONSchema(shape).parse(reply.arguments);
      phase("action-map");
      const args = raw.parse(decode(checked));
      // The gateway retains the original tool validator, grants and run
      // fences. A syntax check here cannot grant any read or write.
      return { kind: "tool", name: reply.tool, args };
    },
  };
}
