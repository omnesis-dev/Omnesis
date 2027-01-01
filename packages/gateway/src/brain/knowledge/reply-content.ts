// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Seek the complete record within this budget. A prefix can turn a
 * conditional statement into what looks like a standalone answer. */
export const MAX_RENDERED_REPLY_BYTES = 2048;

/** A normalized message can start with its title, Markdown fields and
 * a rule. Skip only that entire shape for matching. Never strip quotes,
 * conditions or signatures to manufacture a bare decision. Readers
 * still receive the original record, including the headers. */
export function shortReplyText(
  title: string,
  content: string | null,
  limit = 128,
): string | undefined {
  if (!content || content.includes("\0") || Buffer.byteLength(content) > MAX_RENDERED_REPLY_BYTES)
    return;
  let text = content;
  if (text.startsWith("# ")) {
    const lines = text.split("\n");
    const rule = lines.indexOf("---");
    if (!title || lines[0] !== "# " + title || rule < 2) return;
    const fields = lines.slice(1, rule);
    if (fields[0] === "") fields.shift();
    if (fields.at(-1) === "") fields.pop();
    if (
      !fields.length ||
      fields.some((line) => !/^\*\*\p{L}[\p{L}\p{M} _-]*:\*\*(?: |$)/u.test(line))
    )
      return;
    text = lines.slice(rule + 1).join("\n");
  }
  if (Buffer.byteLength(text) > limit) return;
  return text.trim() || undefined;
}
