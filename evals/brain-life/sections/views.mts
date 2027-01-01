// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Compare the model's view of the same page with and without a
 * second plainText field. Exercise the production first-item fitter.
 * Only the room left for one item changes. This is not a model trial. */
import { isDeepStrictEqual } from "node:util";
import { fitKnowledgeFrontierItem } from "@omnesis/gateway/src/brain/knowledge/engine-frontier.js";
import { knowledgeNodeView } from "@omnesis/gateway/src/brain/knowledge/node-view.js";
import {
  getKnowledgeNode,
  getKnowledgeClaims,
} from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { parseClaimMarkup } from "@omnesis/gateway/src/brain/knowledge/claims.js";
import { isolate } from "../gateway.mjs";
import { publishLibrary } from "../pockets/library.mjs";
import { books, collection } from "./cases.mjs";

async function measure() {
  const results = [];
  for (const book of books) {
    const c = collection(book);
    const source = await publishLibrary(c.rows, c.edition, true);
    try {
      for (const id of ["overview", ...c.edition.pages.map((p) => p.id)]) {
        const raw = getKnowledgeNode(source.gatewayDb, id);
        if (!raw || parseClaimMarkup(raw.markdown).text !== raw.plainText)
          throw Error("Page text mismatch");
        const claims = getKnowledgeClaims(source.gatewayDb, id);
        for (const editing of [true, false]) {
          const markdown = editing ? raw.markdown : raw.plainText;
          const current = knowledgeNodeView({ ...raw, claims, markdown });
          const duplicate = { ...current, plainText: raw.plainText };
          const { plainText: _, ...only } = duplicate;
          if (!isDeepStrictEqual(current, only) && !isDeepStrictEqual(current, duplicate))
            throw Error("Changed fields");
          const count = (node: typeof current | typeof duplicate) => {
            const text = JSON.stringify(node);
            const item = {
              id: raw.id,
              node,
              inputFingerprint: "f".repeat(64),
              inputVersions: { [raw.id]: raw.revision },
              depth: 0,
              pendingClaimIds: claims.map((c) => c.id),
            };
            return {
              bytes: Buffer.byteLength(text),
              characters: text.length,
              fits: editing
                ? [4096, 8192, 16384, 65536].map(
                    (n) => !!fitKnowledgeFrontierItem(item, n, true)?.node,
                  )
                : [],
            };
          };
          results.push({
            book,
            editing,
            root: id === "overview",
            current: count(current),
            one: count(only),
            two: count(duplicate),
          });
        }
      }
    } finally {
      source.close();
    }
  }
  return results;
}
if (import.meta.main) {
  const restore = isolate();
  try {
    process.stdout.write(JSON.stringify(await measure()) + "\n");
  } finally {
    restore();
  }
}
