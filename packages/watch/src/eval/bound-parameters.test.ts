// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { watchDslSchema } from "../dsl/schema.js";
import { boundContent, patternLiteralText } from "./bound-parameters.js";

function lexicalWatch(terms: string[], match: "token" | "regex") {
  return watchDslSchema.parse({
    watch: {
      name: "bound",
      ontology_fingerprint: "bound",
      firing_policy: "stays_active",
      nodes: [
        {
          id: "document",
          type: "source.document_event",
          filter: { source: "notes", event: ["created"] },
          recall: { lexical: { terms, match, exact: true } },
          output_map: { document: "$e.docId" },
        },
      ],
      sink: { input: "document", output_map: { document: "$n.document.document" } },
    },
  }).watch;
}

describe("a lexical arm's matched subjects", () => {
  it("are a pattern's words, not its syntax", () => {
    expect(patternLiteralText("(?:invoice|facture)\\s+INV-\\d{4,6}")).toBe("invoice facture INV-");
    expect(patternLiteralText("\\bcafé\\b")).toBe("café");
    expect(patternLiteralText("(?<code>[a-f0-9]{8}) build\\p{Script=Greek}+")).toBe("build");
  });

  it("read a regex arm through its words and skip a pattern of pure shape", () => {
    const content = boundContent(
      lexicalWatch(["(?:invoice|facture)\\s+INV-\\d{4,6}", "\\b[A-Z]{2}\\d{6}\\b"], "regex"),
    );
    expect(content).toEqual([{ at: "document.lexical_terms.0", text: "invoice facture INV-" }]);
  });

  it("read a literal arm's terms as written", () => {
    expect(boundContent(lexicalWatch(["XR-4471"], "token"))).toEqual([
      { at: "document.lexical_terms.0", text: "XR-4471" },
    ]);
  });
});
