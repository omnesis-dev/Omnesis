// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, it } from "vitest";
import { upsertDocuments } from "../../data/repositories/DocumentRepository.js";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { CONTEXTUAL_VERIFIER } from "./claim-context.js";
import { buildKnowledgeDocumentInput } from "./mirror.js";
import { ownerLifeOverview } from "./orientation-root.js";
import { saveKnowledgeNode } from "./storage.js";
import type { KnowledgeClaimState } from "./types.js";
import type Database from "better-sqlite3";

let db: Database.Database;
beforeEach(() => {
  db = createFreshTestMemoryDatabase();
});
afterEach(() => db.close());

const touring = "The puppet theatre travels by bicycle.";
const overview = (maxChars = 8000, now = 20, question = "") =>
  db.transaction(() => ownerLifeOverview(db, now, maxChars, () => {}, undefined, question))();

function seed(
  count: number,
  claims: KnowledgeClaimState[] = [],
  options: {
    crossLinks?: string[];
    projects?: boolean;
    directTour?: boolean;
    padSources?: boolean;
  } = {},
) {
  type Fact = { id: string; refs: string[]; text: string };
  function publish(id: string, facts: Fact[], kind: "wiki" | "root", title = id) {
    const { node } = saveKnowledgeNode(
      db,
      {
        id,
        kind,
        title,
        markdown: facts
          .map(({ id, refs, text }) => `<claim id="${id}" refs="${refs.join(" ")}">${text}</claim>`)
          .join("\n\n"),
        expectedRevision: 0,
        inputVersions: Object.fromEntries(
          facts.flatMap(({ refs }) =>
            refs.map((ref) => [ref, ref.startsWith("source:") ? "v1" : 1]),
          ),
        ),
        claims: kind === "root" ? claims : [],
      },
      10,
    );
    // Stand in only for the recorded contextual verdict. Each read checks
    // the actual pages, original versions and proof chain in SQLite.
    db.prepare(
      "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?",
    ).run(CONTEXTUAL_VERIFIER, id);
    upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
  }
  function topic(id: string, lines: string[], title = id): Fact[] {
    const source = id + "-note";
    db.prepare(
      `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,
      source_created_at,source_updated_at,ingested_at,updated_at)
      VALUES(@source,'fixture',@stream,@source,@id,@body,'v1',@at,@at,@at,@at)`,
    ).run({
      source,
      stream: "fixture:" + id,
      id,
      body: lines.join("\n") + (options.padSources ? " ".repeat(96 * 1024) : ""),
      at: new Date(5).toISOString(),
    });
    const facts = lines.map((text, i) => ({ id: id + i, refs: ["source:" + source], text }));
    publish(id, facts, "wiki", title);
    return facts.map((fact) => ({ ...fact, refs: [`wiki:${id}#claim:${fact.id}`] }));
  }
  const tiles = topic(
    "kiln",
    Array.from({ length: count }, (_, i) => `Tile ${i} is cooling.`),
  );
  const tour = topic("theatre", [touring]);
  if (options.crossLinks) tiles[0]!.refs.push(...options.crossLinks);
  if (options.directTour) tour[0]!.refs = ["source:theatre-note"];
  const projects = options.projects
    ? gallery.flatMap(([title, text], i) => topic("project" + i, [text], title))
    : [];
  publish("overview", [...tiles, ...tour, ...projects], "root");
}

it("preserves the whole overview when all sixteen observations fit", () => {
  seed(15);
  const { text, linked } = overview();
  expect(text).not.toContain('"partial"');
  expect(text).toContain("Tile 14 is cooling.\\n\\n" + touring);
  expect(linked).toEqual(new Set(["wiki:kiln", "wiki:theatre"]));
});

it("keeps a later subject and its route when many earlier observations cite the same page", () => {
  seed(16);
  const { text, linked } = overview();
  expect(text).toContain('"partial":true');
  expect(text).toContain(touring);
  expect(text.match(/Tile \d+ is cooling\./g)).toHaveLength(15);
  expect(text).not.toContain("Tile 15 is cooling.");
  expect(linked).toEqual(new Set(["wiki:kiln", "wiki:theatre"]));
  expect(text).not.toMatch(/verifiedSupport|fingerprint|#claim:/);
  const tight = overview(430);
  expect(tight.text.length).toBeLessThanOrEqual(430);
  expect(tight.text).toContain("Tile 0 is cooling.");
  expect(tight.text).toContain(touring);
});

it.each(["context", "alternative"])("ignores a %s link when counting subjects", (kind) => {
  const first: KnowledgeClaimState =
    kind === "context"
      ? { id: "kiln0", relations: { "wiki:theatre#claim:theatre0": "context" } }
      : { id: "kiln0", supportLogic: "any" };
  seed(16, [first], { crossLinks: ["wiki:theatre#claim:theatre0"] });
  if (kind === "alternative")
    db.exec(`UPDATE knowledge_claims SET witness_refs_json='["wiki:kiln#claim:kiln0"]'
      WHERE node_id='overview' AND id='kiln0'`);
  const { text } = overview();
  expect(text).toContain("Tile 0 is cooling.");
  expect(text).toContain(touring);
});

it("leaves all sixteen slots for eligible observations and drops expired support", () => {
  seed(20, [
    { id: "kiln0", modality: "proposal" },
    { id: "kiln1", validUntil: 20 },
    { id: "kiln2", validFrom: 21 },
    { id: "theatre0", validFrom: 20, validUntil: 40 },
  ]);
  db.exec(
    "UPDATE knowledge_claims SET verifier='obsolete' WHERE node_id='overview' AND id='kiln3'",
  );
  db.exec(
    "UPDATE knowledge_claims SET verification='rejected' WHERE node_id='overview' AND id='kiln4'",
  );
  const view = overview();
  expect(view.text.match(/Tile \d+ is cooling\./g)).toHaveLength(15);
  expect(view.text).not.toMatch(/Tile [0-4] is cooling/);
  expect(view.text).toContain(touring);
  expect(view.validUntil).toBe(40);
  const later = overview(8000, 40);
  expect(later.text).not.toMatch(/theatre|bicycle/);
  expect(later.text.match(/Tile \d+ is cooling\./g)).toHaveLength(16);
  expect(later.validUntil).toBeUndefined();
});

it.each([
  "UPDATE documents SET content_hash='v2' WHERE id='theatre-note'",
  "INSERT INTO removed_sources(id,removed_at) VALUES('fixture:theatre',15)",
])("withdraws a later subject and its link after a source change: %s", (change) => {
  seed(16);
  expect(overview().text).toContain(touring);
  db.exec(change);
  const view = overview();
  expect(view.text).not.toMatch(/theatre|bicycle/);
  expect(view.text).toContain("Tile 0 is cooling.");
  expect(view.linked).toEqual(new Set(["wiki:kiln"]));
});

const gallery = [
  [
    "Photo mural",
    "The panorama hangs over the workshop bench.",
    "Where is the panorama in the workshop?",
  ],
  ["Belt drive", "The weavers sold the power loom at auction.", "Who sold the loom?"],
  ["Freight", "Flap case TF-8046 travels in the middle wagon.", "Where did I put TF8046?"],
  ["Reserve", "La réserve de mica est à Saintelune.", "Où est la réserve de mica ?"],
  ["Shade", "An indigo glaze covers the rabbit bowl.", "Which glaze did I use for the rabbit?"],
  ["Archive", "En el ático guardé las plantillas de azulejos.", "¿Dónde guardé las plantillas?"],
  ["Primer", "Die ovale Vase steht im Brennraum.", "Wo steht die ovale Vase?"],
  [
    "Lid",
    "Unscrew the purple hinge before attaching the latch.",
    "Which hinge comes before the latch?",
  ],
  ["Clay", "The river clay must dry on muslin pads.", "How do I dry the river clay?"],
  ["Cork", "The cork cabinet uses a brass key.", "Which key fits the cork cabinet?"],
  ["Press", "Impression press type PK-9033 uses a narrow spring.", "Which spring goes on PK9033?"],
  ["Route", "Use the south ramp for the cargo tricycle.", "Which ramp takes the tricycle?"],
  [
    "Firing",
    "Le tessere verdi cuociono a bassa temperatura.",
    "A quale temperatura cuociono le tessere?",
  ],
  [
    "Fountain",
    "The solar pump powers both display basins.",
    "How many basins share the solar pump?",
  ],
  [
    "Sale",
    "The student stall takes vouchers until noon.",
    "How late does the student stall take vouchers?",
  ],
  ["Blade", "Diamond cutters are on loan until March.", "Are the diamond cutters on loan?"],
  ["Bell", "The brass bell belongs to the garden stage.", "What belongs on the garden stage?"],
  ["Gloves", "Heatproof gloves hang in the drying shed.", "Where do I hang the heatproof gloves?"],
  ["Tent", "De rode tent staat achter de schooltuin.", "Waar staat de rode tent?"],
  ["Film", "The animation reel needs a green filter.", "Which filter fits the animation reel?"],
] as const;

it("keeps the page answering the question even beyond the first sixteen projects", () => {
  seed(16, [], { projects: true });
  const generic = overview();
  expect(generic.linked.size).toBe(8);
  expect(generic.text).not.toContain(gallery.at(-1)![1]);
  for (const [i, [, line, query]] of gallery.entries()) {
    const view = overview(8000, 20, query);
    expect(view.text).toContain(line);
    expect(view.linked.has("wiki:project" + i)).toBe(true);
    expect(view.text.length).toBeLessThanOrEqual(8000);
    expect(view.text).toContain(touring);
    expect(view.text).toContain("Tile 0 is cooling.");
  }
  db.exec("INSERT INTO removed_sources(id,removed_at) VALUES('fixture:project19',15)");
  const missing = overview(8000, 20, gallery.at(-1)![2]);
  expect(missing.text).not.toContain(gallery.at(-1)![1]);
  expect(missing.linked.has("wiki:project19")).toBe(false);
});

it("points to the lines each page supports when the overview can share one heading", () => {
  seed(16, [{ id: "kiln0", relations: { "wiki:theatre#claim:theatre0": "context" } }], {
    crossLinks: ["wiki:theatre#claim:theatre0"],
  });
  const view = overview();
  const section = JSON.parse(view.text.split("\n").at(-1)!);
  expect(section.topic).toBe("overview");
  expect(section.observations).toHaveLength(16);
  expect(section.relatedPages).toMatchObject([
    { ref: "wiki:kiln", observationNumbers: [1, ...Array.from({ length: 14 }, (_, i) => i + 3)] },
    { ref: "wiki:theatre", observationNumbers: [2] },
  ]);
  expect(JSON.stringify(section)).not.toContain("claim:");
});

it("keeps a direct observation answering a question alongside page-backed subjects", () => {
  seed(1, [], { projects: true, directTour: true });
  const view = overview(8000, 20, "How does the puppet theatre tour?");
  expect(view.text).toContain(touring);
  expect(view.linked.has("wiki:kiln")).toBe(true);
  expect(view.linked.has("wiki:theatre")).toBe(false);
});
it("spends the original read budget on the match before checking earlier observations", () => {
  seed(1, [], { projects: true, padSources: true });
  const [, target, question] = gallery.at(-1)!;
  const view = overview(8000, 20, question);
  expect(view.text).toContain(target);
  expect(view.linked.has("wiki:project19")).toBe(true);
  expect(JSON.parse(view.text.split("\n").at(-1)!).observations.length).toBeLessThanOrEqual(5);
});
it.each(["context", "alternative"])(
  "prioritizes supporting routes when the first claim carries many %s links",
  (kind) => {
    const crossLinks = Array.from(
      { length: 8 },
      (_, i) => "wiki:project" + i + "#claim:project" + i + "0",
    );
    const first: KnowledgeClaimState =
      kind === "context"
        ? {
            id: "kiln0",
            relations: Object.fromEntries(crossLinks.map((ref) => [ref, "context" as const])),
          }
        : { id: "kiln0", supportLogic: "any" };
    seed(1, [first], { projects: true, crossLinks });
    if (kind === "alternative")
      db.exec(`UPDATE knowledge_claims SET witness_refs_json='["wiki:kiln#claim:kiln0"]'
      WHERE node_id='overview' AND id='kiln0'`);
    const view = overview(8000, 20, "Which tile is cooling?");
    expect(view.linked.size).toBe(8);
    expect([...view.linked].slice(0, 2)).toEqual(["wiki:kiln", "wiki:theatre"]);
  },
);
