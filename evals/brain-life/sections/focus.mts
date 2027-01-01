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
import { books, type Collection } from "./cases.mjs";
import { independent, openVolume, type Volume } from "./catalog.mjs";

/** Score a hint only after the view has been serialized. A useful
 * pointer can be one of several required records. A page can match
 * without the specific claim leading to any required record. */
export function evaluateHint(
  link: { ref: string; targetClaimId?: string } | undefined,
  c: Collection,
  request: Collection["requests"][number],
) {
  if (!link?.targetClaimId) return "none";
  const page = c.edition.pages.find((p) => link.ref === "wiki:" + p.id);
  const claim = page?.claims.find((k) => k.id === link.targetClaimId);
  if (!page || !claim) throw Error("Unresolvable link");
  if (page.id !== request.page) return "other_page";
  if (!request.proof.length) return "absent";
  if (!request.proof.some((p) => p.doc === claim.doc)) return "other_claim";
  return request.proof.length > 1 ? "partial" : "complete";
}

export async function measureCollection(book: string, c: Collection, now = instant) {
  const rows = [];
  for (const linked of [true, false]) {
    const source = await publishLibrary(c.rows, c.edition, linked, now);
    try {
      for (const rootMaxChars of [8000, 2000, 900]) {
        for (const request of c.requests) {
          const { id, kind, q, page } = request;
          const { overview } = captureOwnerOrientation(source.gatewayDb, {
            query: q,
            now,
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
            hint: evaluateHint(links[0], c, request),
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
  return rows;
}
async function measure(volumes: readonly Volume[]) {
  const rows = [];
  for (const book of volumes) rows.push(...(await measureCollection(book, openVolume(book))));
  return rows;
}

if (import.meta.main) {
  const later = process.argv[2] === "--independent";
  if (process.argv.length !== (later ? 3 : 2)) throw Error("Use no arguments or --independent");
  const restore = isolate();
  try {
    process.stdout.write(JSON.stringify(await measure(later ? independent : books)) + "\n");
  } finally {
    restore();
  }
}
