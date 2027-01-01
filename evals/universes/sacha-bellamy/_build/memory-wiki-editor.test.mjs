// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { runWriter, verifiedHistory } from "../../../brain-life/wiki-checkpoint.mts";
import { supplementBatch } from "../../../brain-life/wiki-supplement.mts";
import { editorBatch } from "../../../brain-life/wiki-editor.mts";
import { apply, dates, snapshot, start, timelineLibrary } from "../../../brain-life/wiki-state.mts";
import { database } from "../../../brain-life/replay.mts";

const day = (n) => "2026-01-0" + n + "T12:00:00Z";
const record = (id, body, extra = {}) => ({
  id,
  at: day(1),
  channel: "mail",
  title: "Lantern rig",
  body,
  ...extra,
});
const records = new Map([
  ["r1", record("a", "Leo proposed a two-hour trial.", { arrived: day(3), deleted: day(6) })],
  ["r2", record("b", "The rig can hold three lanterns.", { replyTo: "a" })],
  ["r3", record("c", "Mina volunteered to draw the plan.", { replyTo: "b" })],
  ["r4", record("d", "Uncited backstage inventory.")],
  ["r5", record("e", "A later rehearsal moved.", { at: day(5) })],
]);
const part = (text, ...sources) => ({ text, sources });
const claim = (text, ...sources) => ({ page: "Rehearsal", ...part(text, ...sources) });
const publish = (view, write = [], remove = []) => apply(view, { write, remove }).library;
const first = () => {
  const view = snapshot(start, day(3), records);
  const written = publish(view, [
    claim("Leo ran a two-hour trial with three lanterns.", "r1", "r2"),
    claim("The plan was delivered.", "r3"),
    claim("Three lanterns fit the rig.", "r2"),
    claim("Mina drew the plan.", "r3"),
  ]);
  return { written, batch: editorBatch(view, written, start, {}) };
};
it("recovers a rejected original without exposing the proposal, unrelated evidence or the future", () => {
  const base = snapshot(start, day(3), records);
  const written = publish(base, [claim("The rig supports three lanterns.", "r2")]);
  const refused = claim("Leak the discarded draft.", "r1", "r2", "r5");
  const batch = supplementBatch(base, written, start, {}, [refused, refused]);
  expect(batch.checked).toBe(1);
  expect(input(batch.prompt).pages[0].focus).toEqual(["r1"]);
  expect(batch.prompt).not.toMatch(/discarded draft|r3|r4|r5/);
  const extra = {
    original: "r1",
    also: ["r2"],
    text: "Leo proposed a two-hour trial of the three-lantern rig.",
  };
  expect(() => batch.evaluate({ p1: [{ ...extra, also: ["r3"] }] })).toThrow();
  expect(() => batch.evaluate({ p1: [{ ...extra, original: "r2" }] })).toThrow();
  const result = batch.evaluate({ p1: [extra, extra] });
  expect(result.stats).toMatchObject({ supplements: 1, rejected: 1, claims: 2 });
  expect(result.library.claims[0]).toEqual(written.claims[0]);
  expect(written.claims).toHaveLength(1);
  for (const [n, adopted] of [
    [4, false],
    [5, true],
    [6, false],
  ]) {
    const view = snapshot(written, day(n), records);
    const next = publish(view, adopted ? [claim("Two hours are proposed.", "r1")] : []);
    const advance = supplementBatch(view, next, result.library, result.review, []);
    expect(advance.checked).toBe(0);
    const { library: updated, stats } = advance.evaluate({});
    expect(stats).toMatchObject({ withdrawn: Number(n === 6), removed: Number(adopted) });
    expect(updated.claims.map((c) => c.text).includes(extra.text)).toBe(n === 4);
    expect(updated.claims).toHaveLength(n === 6 ? 1 : 2);
  }
});

it("withholds a prior repair when a new original changes its page without another refusal", () => {
  const base = snapshot(start, day(3), records);
  const written = publish(base, [claim("Three lanterns fit the rig.", "r2")]);
  const prior = supplementBatch(base, written, start, {}, [claim("Refused text.", "r1")]).evaluate({
    p1: [{ original: "r1", also: [], text: "The trial proposal is current." }],
  });
  const view = snapshot(written, day(5), records);
  const changed = publish(view, [claim("The rehearsal moved.", "r5")]);
  const next = supplementBatch(view, changed, prior.library, prior.review, []);
  expect(next.checked).toBe(1);
  expect(next.prompt).not.toContain("The trial proposal is current.");
  expect(next.prompt).toContain("The rehearsal moved.");
  expect(next.evaluate({ p1: [] }).library.claims.map((c) => c.text)).toEqual(
    changed.claims.map((c) => c.text),
  );
  const elsewhere = publish(view, [
    { ...claim("The rehearsal moved.", "r5"), page: "Hall bookings" },
  ]);
  const stable = supplementBatch(view, elsewhere, prior.library, prior.review, []);
  expect(stable.checked).toBe(0);
  expect(stable.evaluate({}).library.claims).toHaveLength(3);
});

it("rechecks every uncovered original across a partial adoption", () => {
  const view = snapshot(start, day(3), records);
  const written = publish(view, [claim("Three lanterns fit.", "r2")]);
  const prior = supplementBatch(view, written, start, {}, [
    claim("Rejected.", "r1", "r3"),
  ]).evaluate({ p1: [{ original: "r1", also: ["r3"], text: "A trial and a plan are proposed." }] });
  for (const adopted of [true, false]) {
    const tomorrow = snapshot(written, day(5), records);
    const next = publish(tomorrow, [
      adopted ? claim("Trial proposed.", "r1") : claim("Rehearsal moved.", "r5"),
    ]);
    const repair = supplementBatch(tomorrow, next, prior.library, prior.review, []);
    expect(input(repair.prompt).pages[0].focus).toEqual(adopted ? ["r3"] : ["r1", "r3"]);
    expect(repair.evaluate({ p1: [] }).stats).toMatchObject({ withdrawn: 0, removed: 1 });
  }
});

it("refuses a checkpoint that cannot review every affected page", () => {
  const view = snapshot(start, day(3), records);
  const pages = Array.from({ length: 13 }, (_, i) => ({
    ...claim("Rig size.", "r2"),
    page: "Subject " + i,
  }));
  const written = publish(view, pages);
  const review = (count) =>
    supplementBatch(
      view,
      written,
      start,
      {},
      pages.slice(0, count).map((c) => ({ ...c, sources: ["r1"] })),
    );
  expect(review(12).checked).toBe(12);
  expect(() => review(13)).toThrow(/budget/);
});

const choices = {
  c1: [
    part("Leo proposed a two-hour trial.", "r1"),
    part("The rig supports three lanterns.", "r2"),
  ],
  c2: "remove",
  c3: "keep",
  c4: [part("Mina volunteered to draw the plan.", "r3")],
};
const input = (prompt) => JSON.parse(prompt.split("\n").at(-1));

it("limits evidence, timestamps, reply links and the response schema to each claim's own sources", () => {
  const { batch } = first();
  const packet = input(batch.prompt);
  expect(Object.keys(packet)).toEqual(["asOf", "claims"]);
  expect(batch.prompt).not.toMatch(
    /Uncited backstage|later rehearsal|withdrawn|deleted|2026-01-06/,
  );
  expect(packet.claims.map((c) => c.originals.map((s) => s[0]))).toEqual([
    ["r1", "r2"],
    ["r3"],
    ["r2"],
    ["r3"],
  ]);
  expect(packet.claims[0].originals[0].slice(0, 4)).toEqual(["r1", day(1), day(3), "mail"]);
  expect(packet.claims[0].originals[1].at(-1)).toBe("r1");
  expect(packet.claims[1].originals[0].at(-1)).toBeNull();
  expect(batch.schema.required).toEqual(["c1", "c2", "c3", "c4"]);
  expect(batch.schema.properties.c2.anyOf[1].items.properties.sources.items.enum).toEqual(["r3"]);
  for (const invalid of [
    { ...choices, c2: [part("Borrowed.", "r1")] },
    { ...choices, c1: [part("Future.", "r5")] },
    { ...choices, c1: [claim("New page.", "r1")] },
    { ...choices, c1: [] },
    { ...choices, c1: [...choices.c1, ...choices.c4] },
    { ...choices, c5: "keep" },
    { c1: "keep" },
  ])
    expect(() => batch.evaluate(invalid)).toThrow();
  const fallback = batch.evaluate({ ...choices, c1: [choices.c1[0], part("<bad>", "r2")] });
  expect(fallback.stats).toMatchObject({ deferred: 1, discarded: 1, split: 0, revised: 1 });
  expect(fallback.library.claims[0].text).toContain("Leo ran");
  expect(fallback.library.claims.at(-1).text).toContain("volunteered");
});

it("keeps corrections through quiet days and retires every descendant of a replaced or withdrawn parent", () => {
  const firstStep = first();
  const edited = firstStep.batch.evaluate(choices);
  expect(edited.stats).toMatchObject({ checked: 4, discarded: 1, revised: 2, split: 1, claims: 4 });
  expect(edited.review).toEqual({ c1: "c1", c2: "c1", c3: "c3", c4: "c4" });
  const next = snapshot(firstStep.written, day(4), records);
  const quiet = publish(next);
  const noChanges = editorBatch(next, quiet, edited.library, edited.review);
  expect(input(noChanges.prompt).claims).toEqual([]);
  expect(() => noChanges.evaluate({ c2: "keep" })).toThrow();
  const carried = noChanges.evaluate({});
  expect(carried.library.claims).toEqual(edited.library.claims);
  const later = snapshot(quiet, day(5), records);
  const updated = publish(later, [claim("Rehearsal moved.", "r5")], ["c3"]);
  const update = editorBatch(later, updated, carried.library, carried.review);
  expect(update.checked).toBe(1);
  expect(update.prompt).not.toMatch(/Leo|Mina|three lanterns|delivered/i);
  const changed = update.evaluate({ c5: "keep" });
  expect(changed.stats).toMatchObject({ added: 1, removed: 1, checked: 1 });
  expect(changed.library.claims.map((c) => c.id)).toEqual(["c1", "c2", "c4", "c5"]);
  const gone = snapshot(updated, day(6), records);
  const after = editorBatch(gone, publish(gone), changed.library, changed.review).evaluate({});
  expect(after.stats).toMatchObject({ withdrawn: 2, checked: 0 });
  expect(after.library.claims.map((c) => c.text)).toEqual([
    "Mina volunteered to draw the plan.",
    "Rehearsal moved.",
  ]);
  expect(after.review).toEqual({ c4: "c4", c5: "c5" });
  expect(() => editorBatch(gone, publish(gone), changed.library, {})).toThrow();
});

function answer(dir, raw) {
  const text = JSON.stringify(raw);
  const events = [
    { type: "item.completed", item: { type: "agent_message", text } },
    {
      type: "turn.completed",
      usage: { input_tokens: 5, cached_input_tokens: 0, output_tokens: 2 },
    },
  ];
  writeFileSync(join(dir, "answer.json"), text, { mode: 0o600, flag: "wx" });
  writeFileSync(join(dir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n"), {
    mode: 0o600,
    flag: "wx",
  });
}
it("repairs only the uncovered citation from an independently verified failed replacement", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "supplement-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "writer"),
    dest = join(root, "additions");
  const writer = (dir, prompt) => {
    const { arrivals } = input(prompt);
    const first = dir.endsWith("1");
    answer(dir, {
      review: Object.fromEntries(arrivals.map((r) => [r, "use"])),
      write: [
        {
          ...claim(first ? "Accepted." : "Rejected proposal.", arrivals[0]),
          replaces: first ? null : "c1",
        },
      ],
    });
  };
  const repair = vi.fn((dir, prompt) => {
    expect(prompt).not.toContain("Rejected proposal.");
    const original = input(prompt).pages[0].focus[0];
    answer(dir, { p1: [{ original, also: [], text: "Additional context." }] });
  });
  for (const n of ["1", "2"]) {
    for (const mode of ["dry", "live"]) runWriter([mode, source, n, "paired"], writer);
    for (const mode of ["dry", "live", "rescore"])
      runWriter([mode, dest, n, "supplement", source], repair);
  }
  expect(repair).toHaveBeenCalledTimes(1);
  expect(verifiedHistory(dest, 2)[1].claims.map((c) => c.text)).toEqual([
    "Accepted.",
    "Additional context.",
  ]);
  expect(verifiedHistory(source, 2)[1].claims.map((c) => c.text)).toEqual(["Accepted."]);
  expect(() => verifiedHistory(dest, 2, "editor")).toThrow();
});

const read = (dir, name) => JSON.parse(readFileSync(join(dir, name + ".json"), "utf8"));
function run(variant = "paired", steps = 1) {
  const scratch = mkdtempSync(join(realpathSync(tmpdir()), "blind-wiki-"));
  onTestFinished(() => rmSync(scratch, { recursive: true, force: true }));
  const source = join(scratch, "author"),
    dest = join(scratch, "edited");
  for (let i = 1; i <= steps; i++) {
    const author = (dir, prompt) => {
      const { arrivals } = input(prompt);
      const edit = claim("Draft " + i + ".", arrivals[0]);
      const write = i === 2 ? [] : [variant === "paired" ? { ...edit, replaces: null } : edit];
      answer(dir, { review: Object.fromEntries(arrivals.map((a) => [a, "use"])), write });
    };
    for (const mode of ["dry", "live"]) runWriter([mode, source, String(i), variant], author);
  }
  const edit = (
    mode,
    step,
    invoke = () => {
      throw Error("Unexpected editor call");
    },
  ) => runWriter([mode, dest, String(step), "editor", source], invoke);
  return { source, dest, edit };
}

it.each(["paired", "anchored"])(
  "replays %s edits, skips empty work and materializes the corrected history",
  (variant) => {
    const { source, dest, edit } = run(variant, 3);
    const original = verifiedHistory(source, 3);
    const irrelevant = join(source, "1", "grade.json");
    writeFileSync(irrelevant, "Unreadable assessment");
    const future = join(source, "3", "result.json");
    const bytes = readFileSync(future);
    writeFileSync(future, "Unpublished snapshot");
    const seen = [];
    const editor = (dir, prompt) => {
      const [c] = input(prompt).claims;
      expect(input(prompt).claims).toHaveLength(1);
      seen.push(c.text);
      expect(prompt).not.toMatch(/Unreadable assessment|Unpublished snapshot|Edited alternative/);
      answer(dir, {
        [c.id]: seen.length === 1 ? [part("Edited alternative.", c.originals[0][0])] : "remove",
      });
    };
    for (const i of [1, 2, 3]) {
      if (i === 3) writeFileSync(future, bytes);
      for (const mode of ["dry", "live", "rescore"]) edit(mode, i, editor);
      const result = read(join(dest, String(i)), "result");
      expect(result).toMatchObject({
        variant: "editor",
        writer: variant,
        checked: i === 2 ? 0 : 1,
        skip: i === 2,
      });
      expect(result.usage).toHaveLength(i === 2 ? 0 : 1);
      expect(result.answerDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(() => edit("live", i, editor)).toThrow(/reserved/);
    }
    expect(seen).toEqual(["Draft 1.", "Draft 3."]);
    const history = verifiedHistory(dest, 3);
    expect(history).toEqual(verifiedHistory(dest, 3, "editor"));
    expect(history.map((v) => v.claims.map((c) => c.text))).toEqual(
      Array(3).fill(["Edited alternative."]),
    );
    expect(verifiedHistory(source, 3)).toEqual(original);
    const db = database();
    try {
      const label = history[0].claims[0].sources[0];
      const doc = snapshot(start, dates[0]).records.get(label);
      db.prepare("INSERT INTO documents VALUES(?,?,?,?,?,?,?)").run(
        doc.id,
        doc.channel,
        createHash("sha256").update(doc.body).digest("hex"),
        doc.body,
        doc.title,
        doc.at,
        doc.arrived ?? doc.at,
      );
      const tick = timelineLibrary(db, history);
      for (const cutoff of dates.slice(0, 3)) tick(Date.parse(cutoff));
      expect(
        db.prepare("SELECT count(*) AS n FROM knowledge_nodes WHERE kind='wiki'").get().n,
      ).toBe(1);
    } finally {
      db.close();
    }
    expect(() => verifiedHistory(dest, 3, "paired")).toThrow();
    writeFileSync(join(dest, "2", "events.jsonl"), "unexpected");
    expect(() => verifiedHistory(dest, 3)).toThrow(/empty editor step/);
  },
);

it("rechecks the frozen input after invocation, never retries and verifies editor lineage on rescore", () => {
  const { source, dest, edit } = run();
  const file = join(source, "1", "result.json");
  const bytes = readFileSync(file);
  const dir = join(dest, "1");
  edit("dry", 1);
  let calls = 0;
  function changeDuringCall(folder) {
    calls++;
    answer(folder, { c1: "keep" });
    writeFileSync(file, JSON.stringify({ ...read(join(source, "1"), "result"), review: {} }));
  }
  expect(() => edit("live", 1, changeDuringCall)).toThrow(/Stale writer result/);
  expect(existsSync(join(dir, "result.json"))).toBe(false);
  writeFileSync(file, bytes);
  expect(() => edit("live", 1, changeDuringCall)).toThrow(/reserved/);
  edit("rescore", 1);
  expect(calls).toBe(1);
  expect(verifiedHistory(dest, 1)).toEqual(verifiedHistory(source, 1));
  const result = read(dir, "result");
  writeFileSync(join(dir, "result.json"), JSON.stringify({ ...result, review: { c1: "c2" } }));
  expect(() => verifiedHistory(dest, 1)).toThrow(/Stale writer result/);
});

it("refuses overlapping runs, a different writer, changed response constraints and unbound attempts", () => {
  const { source, dest, edit } = run();
  const other = run("anchored");
  const never = () => {
    throw Error("Unexpected call");
  };
  for (const name of [source, join(source, "edit")])
    expect(() => runWriter(["dry", name, "1", "editor", source], never)).toThrow(/separate/);
  expect(existsSync(join(source, "edit"))).toBe(false);
  edit("dry", 1);
  expect(() => runWriter(["live", dest, "1", "editor", other.source], never)).toThrow(
    /editor-source/,
  );
  const dir = join(dest, "1");
  const file = join(dir, "response-schema.json");
  const schema = readFileSync(file);
  writeFileSync(file, "{}");
  expect(() => edit("live", 1)).toThrow(/Stale writer response-schema/);
  writeFileSync(file, schema);
  const { checkpoint, ...legacy } = read(dir, "dry");
  expect(checkpoint).toMatch(/^[a-f0-9]{64}$/);
  writeFileSync(join(dir, "dry.json"), JSON.stringify(legacy));
  expect(() => edit("live", 1)).toThrow(/Stale writer dry/);
  expect(existsSync(join(dir, "attempt.json"))).toBe(false);
});
