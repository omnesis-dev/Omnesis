// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { deserialize } from "node:v8";
import { article, podcast } from "./article.js";
import { musicPage } from "./identity.js";

const chunks: Buffer[] = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { href, body, full, feed, embed } = deserialize(Buffer.concat(chunks)) as {
  href: string;
  body: Uint8Array;
  full: boolean;
  feed: boolean;
  embed: boolean;
};
const html = new TextDecoder().decode(body);
let result = feed
  ? podcast(html, full, new URL(href))
  : article(html, full, musicPage(new URL(href)));
if (result.render && !embed) {
  try {
    const { renderPage } = await import("./render.js");
    const rendered = article(await renderPage(new URL(href), html), true);
    if (rendered.refused || rendered.text.length > result.text.length) result = rendered;
  } catch {
    // No installed sandboxed browser, a timeout, or a blocked script still
    // leaves the metadata from the anonymous HTML request.
  }
}
process.stdout.write(JSON.stringify(result));
