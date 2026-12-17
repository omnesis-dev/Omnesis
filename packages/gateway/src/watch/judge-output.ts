// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { assertNever } from "@omnesis/core";
import { parseValueType, type ValueType } from "@omnesis/watch";
import { z } from "zod";

function accepts(type: ValueType, value: unknown, spelling: string): boolean {
  switch (type.kind) {
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return Number.isFinite(value) && (spelling !== "int" || Number.isInteger(value));
    case "string":
      return typeof value === "string";
    case "id":
      return typeof value === "string" && value.length > 0;
    case "enum":
      return typeof value === "string" && type.values.includes(value);
    case "date":
      return z.iso.date().safeParse(value).success;
    case "timestamp":
      return z.iso.datetime({ offset: true }).safeParse(value).success;
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    case "list":
      return (
        Array.isArray(value) &&
        value.every((entry) => accepts(type.of, entry, spelling.slice(5, -1).trim()))
      );
    case "unknown":
      return value !== undefined;
    default:
      return assertNever(type);
  }
}
/** decision is synthesized from the final verdict, because is diagnostic only. */
export function validFields(
  schema: Readonly<Record<string, string>> | undefined,
  output: Record<string, unknown>,
): boolean {
  return Object.entries(schema ?? {}).every(([name, spelling]) => {
    const type = parseValueType(spelling);
    if (!type) return false;
    if (name === "decision") return type.kind === "boolean";
    if (name === "because") return type.kind === "string";
    return (
      Object.hasOwn(output, name) && accepts(type, output[name], spelling.trim().toLowerCase())
    );
  });
}
