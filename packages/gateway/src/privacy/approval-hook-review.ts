// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ApprovalHookReview } from "./approval-hook.js";

/** A field's name as words: `workflowPurpose` reads "Workflow purpose". */
function fieldLabel(key: string): string {
  const words = key
    .replace(/Json$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function scalar(key: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "none";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number" && /At$/.test(key) && Number.isFinite(new Date(value).getTime()))
    return new Date(value).toISOString();
  return String(value);
}

/** A JSON column's content; any other value as it is. */
function contentOf(key: string, value: unknown): unknown {
  if (typeof value !== "string" || !key.endsWith("Json")) return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function outline(value: object, indent: string): string[] {
  return Object.entries(value).flatMap(([key, raw]) => {
    const content = contentOf(key, raw);
    const label = Array.isArray(value) ? "-" : `${fieldLabel(key)}:`;
    if (content !== null && typeof content === "object") {
      const inner = outline(content, `${indent}  `);
      return inner.length ? [`${indent}${label}`, ...inner] : [`${indent}${label} none`];
    }
    // Every line of a value stays under its own field, so none can pass for another field.
    const text = scalar(key, content).replace(/\r\n?|\n/g, `\n${indent}    `);
    return [`${indent}${label} ${text}`];
  });
}

/**
 * A review's complete plain text: what is asked in `introduction`, then every
 * field of `disclosure` by name. Receivers render it as untrusted text.
 */
export function approvalHookReview(
  title: string,
  introduction: string,
  disclosure: object,
): ApprovalHookReview {
  return { title, text: `${introduction}\n\nFull details\n${outline(disclosure, "").join("\n")}` };
}
