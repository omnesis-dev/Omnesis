// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Where does the right page first become visible? Score only after
 * collecting the real view and the scripted reader's unaided selection. */
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { namedPagesNote } from "@omnesis/gateway/src/brain/knowledge/page-directory.js";
import { isolate } from "../gateway.mjs";
import { instant } from "../pockets/cases.mjs";
import { publishLibrary } from "../pockets/library.mjs";
import { rootView, trace } from "../pockets/trace.mjs";
import { books, collection } from "./cases.mjs";

async function measure() {
  const rows = [];
  for (const book of books) {
    const c = collection(book);
    for (const linked of [true, false]) {
      const source = await publishLibrary(c.rows, c.edition, linked);
      try {
        for (const rootMaxChars of [8000, 2000, 900]) {
          for (const { id, kind, q, page } of c.requests) {
            const { overview } = captureOwnerOrientation(source.gatewayDb, {
              query: q,
              now: instant,
              timeZone: "UTC",
              tasks: false,
              rootMaxChars,
              excludedSources: [],
            });
            const choose = (text: string) => trace(text, q).pages[0]?.ref;
            const choice = choose(overview);
            const note = namedPagesNote(source.gatewayDb, q, true);
            const withNote = choose(overview + "\n" + note);
            const line = overview.split("\n").find((l) => l.startsWith("{"));
            const root = line && rootView.parse(JSON.parse(line));
            if (!root || (!root.text && !root.observations)) throw Error("Missing overview");
            const links = root.relatedPages ?? [];
            const ref = "wiki:" + page;
            rows.push({
              book,
              id,
              kind,
              linked,
              rootMaxChars,
              whole: !!root.text,
              bytes: Buffer.byteLength(overview),
              visible: overview.includes(JSON.stringify(ref)),
              rank: links.findIndex((p) => p.ref === ref) + 1,
              picked: !choice ? "none" : choice === ref ? "target" : "other",
              withNote: !withNote ? "none" : withNote === ref ? "target" : "other",
              noteBytes: Buffer.byteLength(note),
            });
          }
        }
      } finally {
        source.close();
      }
    }
  }
  return rows;
}

if (import.meta.main) {
  if (process.argv.length !== 2) throw Error("Use the three development libraries only");
  const restore = isolate();
  try {
    process.stdout.write(JSON.stringify(await measure()) + "\n");
  } finally {
    restore();
  }
}
