// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, it } from "vitest";
import { prepareTurnContext } from "../../agent/turn-context.js";
import { upsertDocuments } from "../../data/repositories/DocumentRepository.js";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { captureOwnerOrientation } from "./owner-orientation.js";
import { CONTEXTUAL_VERIFIER } from "./claim-context.js";
import { buildKnowledgeDocumentInput } from "./mirror.js";
import { ownerLifeOverview } from "./orientation-root.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { recordStatements, queryPlan } from "./test-utils.js";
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
    projects?: true | number;
    rootRefs?: Record<string, string[]>;
    padSources?: boolean;
    nested?: boolean;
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
    return facts.map((fact) => ({
      ...fact,
      refs: options.rootRefs?.[fact.id] ?? [`wiki:${id}#claim:${fact.id}`],
    }));
  }
  const tiles = topic(
    "kiln",
    Array.from({ length: count }, (_, i) => `Tile ${i} is cooling.`),
  );
  const tour = topic("theatre", [touring]);
  if (options.nested)
    tiles[0]!.text = 'Tile 0 <claim id="heat" refs="wiki:kiln#claim:kiln0">is cooling.</claim>';
  if (options.crossLinks) tiles[0]!.refs.push(...options.crossLinks);
  const projects = options.projects
    ? gallery
        .slice(0, options.projects === true ? undefined : options.projects)
        .flatMap(([title, text], i) => topic("project" + i, [text], title))
    : [];
  publish("overview", [...tiles, ...tour, ...projects], "root");
}

it("tracks every persistent table opened by the snapshot including indexed and nested reads", () => {
  seed(4);
  const trace = recordStatements(db);
  const result = captureOwnerOrientation(db, {
    now: 1000,
    timeZone: "UTC",
    tasks: true,
    query: "kiln festival",
    rootMaxChars: 8000,
    excludedSources: [],
    proposeExcerpts: true,
    schedule: [
      {
        sourceId: "fixture:kiln",
        externalId: "x",
        fingerprint: "x",
        sourceUpdatedAt: 0,
        projectedAt: 1,
      },
    ],
  });
  trace.stop();
  expect(result.text).toContain("Tile 0");
  // Resolve actual table/index root pages, including reads behind CTEs.
  const roots = db
    .prepare<[], { rootpage: number; tbl_name: string }>(
      "SELECT rootpage,tbl_name FROM sqlite_master WHERE rootpage>0",
    )
    .all();
  const names = new Map(roots.map((r) => [r.rootpage, r.tbl_name]));
  // Page one is sqlite_schema. DDL is checked separately through schema_version.
  const opened = new Set<string>();
  for (const [sql, args] of trace.statements) {
    const plan = db
      .prepare<unknown[], { opcode: string; p2: number; p3: number }>("EXPLAIN " + sql)
      .all(...args);
    for (const { opcode, p2, p3 } of plan) {
      if (p3 === 0 && p2 !== 1 && (opcode === "OpenRead" || opcode === "ReopenIdx"))
        opened.add(names.get(p2) ?? `unknown ${p2}`);
    }
  }
  expect(opened.has("documents")).toBe(true);
  expect(opened.has("knowledge_claims")).toBe(true);
  const protectedTables = db
    .prepare<[], { tbl_name: string }>(
      "SELECT tbl_name FROM sqlite_master WHERE type='trigger' AND name GLOB 'knowledge_orientation_*' GROUP BY tbl_name HAVING count(*)=3",
    )
    .all();
  for (const row of protectedTables) opened.delete(row.tbl_name);
  expect([...opened]).toEqual([]);
});

it("checks empty answer routes by index and sees a later challenge to a nested observation", () => {
  seed(16);
  const trace = recordStatements(db);
  const before = overview().text;
  trace.stop();
  expect(before).toContain("Tile 0 is cooling.");
  const rev = readKnowledgeSourceRevision(db, "theatre-note");
  db.prepare(
    "INSERT INTO knowledge_discovery_targets(source_id,source_revision,node_id,created_at) VALUES('theatre-note',?,'kiln',1)",
  ).run(rev);
  db.prepare(
    "INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason) VALUES('theatre-note',?,'kiln',1,'kiln0','subject_update')",
  ).run(rev);
  const challenged = overview().text;
  expect(challenged).not.toContain("Tile 0 is cooling.");
  expect(challenged).toContain("Tile 1 is cooling.");
  db.exec("DELETE FROM knowledge_routing_hints");
  expect(overview().text).toBe(before);
  const routes = [...trace.statements].filter(([sql]) =>
    sql.includes("FROM knowledge_routing_hints"),
  );
  expect(routes).toHaveLength(1);
  const plan = queryPlan(db, ...routes[0]!).join(" ");
  expect(plan).toContain("knowledge_answer_routes");
  expect(plan).not.toMatch(/RECURSIVE|SCAN knowledge_routing_hints/u);
});

it("preserves the whole overview when all sixteen observations fit", () => {
  seed(15);
  const { text, linked } = overview();
  expect(text).not.toContain('"partial"');
  expect(text).toContain("Tile 14 is cooling.\\n\\n" + touring);
  expect(linked).toEqual(new Set(["wiki:kiln", "wiki:theatre"]));
});

it.each([false, true])(
  "keeps two subjects under a tight budget (direct original: %s)",
  (directTour) => {
    seed(12, [], directTour ? { rootRefs: { theatre0: ["source:theatre-note"] } } : {});
    const short = overview(430);
    expect(short.text).toContain("Tile 0 is cooling.");
    expect(short.text).toContain(touring);
    expect(short.text.length).toBeLessThanOrEqual(430);
    const full = overview();
    expect(full.text).toContain("Tile 11 is cooling.\\n\\n" + touring);
    expect(full.linked.has("wiki:theatre")).toBe(!directTour);
  },
);

it("links the reordered facts under a shared heading without dropping qualifications", () => {
  seed(7, [{ id: "theatre0", attribution: "The stage manager", validUntil: 30 }]);
  const view = overview();
  const section = JSON.parse(view.text.split("\n").at(-1)!);
  expect(section.topic).toEqual("overview");
  expect(section.observations[1]).toEqual({
    text: touring,
    attribution: "The stage manager",
    validUntil: 30,
  });
  expect(section.relatedPages).toEqual([
    { ref: "wiki:kiln", title: "kiln", observationNumbers: [1, 3, 4, 5, 6, 7, 8] },
    { ref: "wiki:theatre", title: "theatre", observationNumbers: [2] },
  ]);
  expect(view.validUntil).toEqual(30);
  expect(overview(8000, 30).text).not.toMatch(/bicycle|theatre|stage manager/);
});

it("spends its proof budget on available originals when a source is being removed", () => {
  seed(1, [], { projects: 4, padSources: true });
  db.exec("INSERT INTO removed_sources(id,removed_at) VALUES('fixture:theatre',15)");
  const { text, linked } = overview();
  expect(text).not.toContain(touring);
  expect(linked.has("wiki:theatre")).toBe(false);
  expect(text).toContain("Tile 0 is cooling.");
  for (const [, project] of gallery.slice(0, 4)) expect(text).toContain(project);
});

it("counts a direct original already supporting a displayed page only once", () => {
  seed(12, [], { crossLinks: ["source:kiln-note"], rootRefs: { kiln1: ["source:kiln-note"] } });
  const section = JSON.parse(overview(420).text.split("\n").at(-1)!);
  expect(section.observations.slice(0, 2)).toMatchObject([
    { text: "Tile 0 is cooling." },
    { text: touring },
  ]);
});

it("counts a matching page once when a second match also cites its original", () => {
  seed(2, [], { projects: 14, rootRefs: { kiln1: ["wiki:kiln#claim:kiln1", "source:kiln-note"] } });
  const view = overview(8000, 20, "Which tile is cooling?");
  expect(view.text).toContain("Tile 0 is cooling.");
  expect(view.text).not.toContain("Tile 1 is cooling.");
  expect(view.text).toContain(gallery[13]![1]);
});

it("keeps both matching direct originals when more than sixteen subjects compete", () => {
  seed(1, [], {
    projects: true,
    rootRefs: { theatre0: ["source:theatre-note"], project00: ["source:project0-note"] },
  });
  const view = overview(8000, 20, "Which puppet theatre and workshop panorama?");
  expect(view.text).toContain(touring);
  expect(view.text).toContain(gallery[0]![1]);
  expect(view.linked.has("wiki:project0")).toBe(false);
  expect(view.linked.has("wiki:theatre")).toBe(false);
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

it("keeps the first supporting page when a complete overview includes a nested observation", () => {
  seed(1, [], { projects: 7, nested: true });
  const view = overview();
  expect(JSON.parse(view.text.split("\n").at(-1)!).text).toContain("Tile 0 is cooling.");
  expect([...view.linked][0]).toBe("wiki:kiln");
  // A nested assertion cannot stand on its own when the whole text does not fit.
  const narrow = overview(450, 20, "Which tile is cooling?");
  expect(narrow.text).not.toContain("cooling.");
  expect(narrow.linked.has("wiki:kiln")).toBe(false);
});

it("does not turn part of a longer reference into a complete overview match", () => {
  seed(1, [], { projects: 11 });
  const focused = (ref: string, suffix: string) =>
    overview(8000, 20, ref.padStart(1024) + suffix).linked.has("wiki:project10");
  expect(focused("PK9033", "B")).toBe(false);
  expect(focused("PK9033", "-17")).toBe(false);
  expect(focused("PK9033-", "17")).toBe(false);
  expect(focused("PK9033-1", "7")).toBe(false);
  expect(focused("PK9033", "? More")).toBe(true);
});

it.each([9, 16, 17])(
  "keeps the matching support link on an overview of %i observations",
  (size) => {
    const count = size - 2; // The kiln and theatre come before the gallery.
    seed(1, [], { projects: count });
    const first = overview();
    const ref = "wiki:project" + (count - 1);
    expect(first.linked.has(ref)).toBe(false);
    const [, fact, question] = gallery[count - 1]!;
    const match = overview(8000, 20, question);
    expect(match.text).toContain(fact);
    expect([...match.linked][0]).toBe(ref);
    expect(match.linked.size).toBe(8);
    if (size <= 16) {
      const whole = (value: typeof match) => JSON.parse(value.text.split("\n").at(-1)!).text;
      expect(whole(match)).toContain(fact);
      expect(whole(match)).toBe(whole(first));
    }
    const partial = overview(460, 20, question);
    expect(partial.text.length).toBeLessThanOrEqual(460);
    expect(partial.text).toContain(fact);
    db.prepare("INSERT INTO removed_sources(id,removed_at) VALUES (?,15)").run(
      "fixture:project" + (count - 1),
    );
    const removed = overview(8000, 20, question);
    expect(removed.text).not.toContain(fact);
    expect(removed.linked.has(ref)).toBe(false);
  },
);

it("checks the matching claim first even if the overview has only nine observations", () => {
  seed(1, [], { projects: 7, padSources: true });
  const [, target, question] = gallery[6]!;
  const first = overview();
  expect(first.text).not.toContain(target);
  const view = overview(8000, 20, question);
  expect(view.text).toContain(target);
  expect(view.linked.has("wiki:project6")).toBe(true);
  expect(JSON.parse(view.text.split("\n").at(-1)!).observations.length).toBeLessThanOrEqual(5);
});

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

it("previews only the rendered overview and remaining directory, including qualifications and route-only fallbacks", () => {
  const now = Date.parse("2026-05-10T12:00:00Z");
  const bounds = { attribution: "Workshop steward", validFrom: now, validUntil: now + 60000 };
  seed(16, [{ id: "theatre0", ...bounds }], { projects: 9 });
  const read = (rootMaxChars: number, excludedSources: string[] = []) => {
    const request = {
      now,
      rootMaxChars,
      excludedSources,
      timeZone: "UTC",
      query: "",
      tasks: false,
    };
    const chat = captureOwnerOrientation(db, request);
    const view = captureOwnerOrientation(db, { ...request, preview: true });
    expect(chat.excerpts?.preview).toBeUndefined();
    expect(view.text).toEqual(chat.text);
    expect(view.excerpts?.validUntil).toBe(chat.excerpts?.validUntil);
    const { overview, directory } = view.excerpts!.preview!;
    const lines = chat.overview.split("\n");
    const root = lines.find((line) => line.startsWith("{"));
    expect(root).toBe(overview ? JSON.stringify(overview) : undefined);
    expect(directory.length).toBeGreaterThan(0);
    expect(lines.at(-1)).toBe(JSON.stringify(directory.map(({ title, ref }) => [title, ref])));
    return overview;
  };
  const full = read(8000);
  expect(full?.partial).toBe(true);
  expect(full?.observations).toContainEqual(expect.objectContaining({ text: touring, ...bounds }));
  expect(full?.relatedPages).toContainEqual(
    expect.objectContaining({ ref: "wiki:theatre", observationNumbers: [2] }),
  );
  expect(JSON.stringify(read(8000, ["fixture:theatre"]))).not.toContain(touring);
  expect(read(185)).toEqual({ ref: "wiki:overview", revision: 1 });
  expect(read(1)).toBeNull();
});

it("keeps a direct observation answering a question alongside page-backed subjects", () => {
  seed(1, [], { projects: true, rootRefs: { theatre0: ["source:theatre-note"] } });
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
it.each([
  ["context", true],
  ["alternative", true],
  ["context", 8],
  ["alternative", 8],
] as const)(
  "prioritizes supporting routes despite many %s links (gallery %s)",
  (kind, projects) => {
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
    seed(1, [first], { projects, crossLinks });
    if (kind === "alternative")
      db.exec(`UPDATE knowledge_claims SET witness_refs_json='["wiki:kiln#claim:kiln0"]'
      WHERE node_id='overview' AND id='kiln0'`);
    const view = overview(8000, 20, "Which tile is cooling?");
    expect(view.linked.size).toBe(8);
    expect([...view.linked].slice(0, 2)).toEqual(["wiki:kiln", "wiki:theatre"]);
  },
);

it.each([true, false])(
  "preserves a current overview across directory additions (Brain on %s)",
  async (brain) => {
    seed(1);
    const now = Date.parse("2026-05-10T12:00:00Z");
    let version = 1;
    const settings = () => ({ rootMaxChars: 2000, excludedSources: [] });
    let substitute = false;
    const capture = (request: Parameters<typeof captureOwnerOrientation>[1]) => {
      const view = captureOwnerOrientation(db, request);
      return substitute
        ? view.text.replace("bicycle", "tramcar")
        : { content: view.excerpts ?? view.text, directoryRefs: view.directoryRefs };
    };
    const prepare = () =>
      prepareTurnContext(
        {
          ownerClock: () => now,
          ownerOrientation: {
            dataVersion: () => version,
            settings,
            read: (request) => Promise.resolve(capture(request)),
            retained: (request) => Promise.resolve(capture({ ...request, retainedOnly: true })),
          },
        },
        { kind: "operator" },
        "How does the puppet theatre tour?",
        () => brain,
        "UTC",
      )!(new AbortController().signal);

    const first = await prepare();
    const sameLength = await prepare();
    const initial = first.systemPromptSection;
    expect(initial).toContain(touring);
    expect(sameLength.systemPromptSection).toBe(initial);
    expect(initial).not.toContain("Maintained pages");
    const { node } = saveKnowledgeNode(
      db,
      {
        id: "other",
        kind: "wiki",
        title: "Workshop index",
        expectedRevision: 0,
        markdown: '<claim id="late" refs="source:kiln-note">Tile 0 is cooling.</claim>',
        inputVersions: { "source:kiln-note": "v1" },
      },
      30,
    );
    upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
    version++;
    expect(first.systemPromptSection).not.toContain(touring);
    const next = await prepare();
    expect(next.systemPromptSection).toContain("wiki:other");
    await first.refresh!();
    expect(first.systemPromptSection).toBe(initial);
    // The same set of routes cannot authorize a different observation.
    expect(sameLength.systemPromptSection).not.toContain(touring);
    substitute = true;
    await sameLength.refresh!();
    expect(sameLength.systemPromptSection).not.toMatch(/bicycle|tramcar/u);
    substitute = false;
    const prior = next.systemPromptSection;
    const later = saveKnowledgeNode(
      db,
      {
        id: "instruments",
        kind: "wiki",
        title: "Glaze workshop",
        expectedRevision: 0,
        markdown: '<claim id="newer" refs="source:kiln-note">Tile 0 is cooling.</claim>',
        inputVersions: { "source:kiln-note": "v1" },
      },
      32,
    );
    upsertDocuments(db, [buildKnowledgeDocumentInput(later.node)]);
    version++;
    expect((await prepare()).systemPromptSection).toContain("wiki:instruments");
    await next.refresh!();
    expect(next.systemPromptSection).toBe(prior);
    // Withdrawing a page actually seen on the next turn still invalidates
    // that turn. Losing the source of the overview invalidates both.
    db.exec("UPDATE knowledge_nodes SET revision=revision+1 WHERE id='other'");
    version++;
    await next.refresh!();
    expect(next.systemPromptSection).not.toContain("wiki:other");
    db.exec("INSERT INTO removed_sources(id,removed_at) VALUES('fixture:theatre',35)");
    version++;
    await first.refresh!();
    expect(first.systemPromptSection).not.toContain(touring);
  },
);
