// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { deserialize } from "node:v8";
import { article, podcast } from "./article.js";
import { musicPage } from "./identity.js";

const chunks: Buffer[] = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { href, body, full, feed, render } = deserialize(Buffer.concat(chunks)) as {
  href: string;
  body: Uint8Array;
  full: boolean;
  feed: boolean;
  render: boolean;
};
const html = new TextDecoder().decode(body);
const url = new URL(href);
let result;
if (render) {
  const { renderPage } = await import("./render.js");
  result = article(await renderPage(url, html), true, false, url);
} else {
  result = feed ? podcast(html, full, url) : article(html, full, musicPage(url), url);
}
process.stdout.write(JSON.stringify(result));
