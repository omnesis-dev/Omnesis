// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { refusal } from "../../testing/library-stub.js";
import { credentialsAnswer, display, modelsAnswer, settingsTests } from "../../testing/settings.js";

const tests = settingsTests();
const PENDING = "/admin/models/pending";
const PHOTOS = "photos:maya@example.com";
const NOTE =
  "Files are read while each source syncs. Files in items a source has not reached yet are not counted.";
const PAUSED = "Work continues when the model is available again.";

const models = {
  embedder: "Qwen3-Embedding-0.6B",
  "image-embedder": "Qwen3-VL-Embedding-2B",
  "image-captioner": "Qwen3-VL-8B-Instruct",
  transcriber: "whisper-large-v3-turbo",
  ocr: "dots.ocr",
} as const;
type Role = keyof typeof models;
const roles = Object.keys(models) as Role[];

interface Work {
  readonly state: string;
  readonly pending: number;
  readonly total?: number;
}
type Works = Readonly<Record<Role, Work>>;

const units: Readonly<Record<Role, string>> = {
  embedder: "document",
  "image-embedder": "picture",
  "image-captioner": "picture",
  transcriber: "recording",
  ocr: "file",
};
const all = (state: string): Works => ({
  embedder: { state, pending: 1240, total: 98_000 },
  "image-embedder": { state, pending: 5600, total: 9000 },
  "image-captioner": { state, pending: 7150, total: 9000 },
  transcriber: { state, pending: 12 },
  ocr: { state, pending: 3 },
});
const working = all("working");
const noSpeechModel: Works = { ...all("paused"), transcriber: { state: "off", pending: 12 } };
const idle = Object.fromEntries(
  roles.map((role) => [role, { ...working[role], state: "idle", pending: 0 }]),
) as unknown as Works;

const answer = (works: Partial<Works>): object => ({
  roles: Object.entries(works).map(([role, work]) => ({
    role,
    unit: units[role as Role],
    ...work,
  })),
});

const search = ({ state, pending }: Work): object => ({
  state: { working: "indexing", paused: "unavailable" }[state] ?? "ready",
  model: `studio/${models["image-embedder"]}`,
  reason: state === "paused" ? "The model server is not answering." : null,
  images: 9000,
  embedded: 9000 - pending,
  bytes: 720_000_000,
  sources: [{ sourceId: PHOTOS, images: 9000, bytes: 720_000_000 }],
});
const captions = ({ state, pending }: Work): object => ({
  state: { working: "describing", paused: "unavailable" }[state] ?? "ready",
  model: `studio/${models["image-captioner"]}`,
  reason: state === "paused" ? "The model server is not answering." : null,
  images: 9000,
  described: 9000 - pending,
  waiting: pending,
  describeExisting: true,
});

/** A library whose models all run on its own computer, with this much waiting for each. */
function withWork(works: Works, advertised = true): void {
  const used = roles.filter((role) => works[role].state !== "off");
  const assigned = (role: Role): object => ({
    kind: "http",
    backendKey: "studio",
    model: models[role],
    onHost: true,
  });
  tests.library.imageUnderstanding = true;
  tests.library
    .on("GET", "/status", advertised ? { capabilities: { modelPending: { min: 1, max: 1 } } } : {})
    .on(
      "GET",
      "/admin/models",
      modelsAnswer(
        {
          allowRemoteInference: true,
          backends: {
            acme: {
              type: "http",
              url: "https://ai.example.com/v1",
              status: "ready",
              hasApiKey: true,
              preset: "acme",
              models: ["acme-large"],
              modelRoles: { "acme-large": ["agent"] },
            },
            studio: {
              type: "http",
              url: "http://127.0.0.1:9001/v1",
              status: roles.some((role) => works[role].state === "paused")
                ? "unreachable"
                : "ready",
              models: Object.values(models),
              modelRoles: Object.fromEntries(roles.map((role) => [models[role], [role]])),
            },
          },
          assignments: {
            agent: { kind: "http", backendKey: "acme", model: "acme-large", onHost: false },
            ...Object.fromEntries(used.map((role) => [role, assigned(role)])),
          },
        },
        {
          capabilities: ["agent", ...roles].map((role) => ({
            role,
            title: role,
            description: `Does ${role}.`,
          })),
          recentModels: {},
          assignmentDisplays: {
            agent: display("acme", "Acme AI", "acme-large"),
            ...Object.fromEntries(
              used.map((role) => [
                role,
                display("http", "studio", models[role], {
                  available: works[role].state !== "paused",
                }),
              ]),
            ),
          },
        },
      ),
    )
    .on("GET", "/admin/model-credentials", credentialsAnswer())
    .on("GET", "/admin/image-search", search(works["image-embedder"]))
    .on("GET", "/admin/image-captions", captions(works["image-captioner"]));
  if (advertised) tests.library.on("GET", PENDING, answer(works));
}

async function openList(works: Works, advertised = true) {
  withWork(works, advertised);
  const opened = await tests.open("ai");
  const lines = () =>
    roles.map((role) => opened.ui.get(`model-capability-${role}`).props.subtitle as string);
  return { ...opened, lines };
}

async function openPage(role: Role, work: Work) {
  const opened = await openList({ ...idle, [role]: work });
  await opened.ui.act(`model-capability-${role}`);
  const bar = () => opened.ui.find("model-pending-progress")?.props;
  return { ...opened, bar };
}

const reads = () => tests.library.to("GET", PENDING).length;

describe("the list of what AI does", () => {
  it("list-working: says how much waits for each model", async () => {
    const { lines } = await openList(working);
    expect(lines()).toEqual([
      "1,240 documents waiting",
      "5,600 pictures waiting",
      "7,150 pictures waiting",
      "12 recordings waiting",
      "3 files waiting",
    ]);
  });

  it("list-idle: says nothing new when nothing waits", async () => {
    const { lines, ui } = await openList(idle);
    expect(lines()).toEqual([
      "Finds things by what they mean, not only exact words.",
      "9,000 pictures searchable",
      "9,000 pictures described",
      "Turns voice notes and recordings into text.",
      "Reads the text in photos and scanned documents.",
    ]);
    expect(ui.text()).not.toContain("Nothing waiting");
  });

  it("list-attention: also while a model cannot run, or none is chosen", async () => {
    const { lines } = await openList(noSpeechModel);
    expect(lines()).toEqual([
      "1,240 documents waiting",
      "5,600 pictures waiting",
      "7,150 pictures waiting",
      "12 recordings waiting for a model",
      "3 files waiting",
    ]);
  });

  it("older-gateway: is as it was, and asks nothing, when the library does not say", async () => {
    const { app, lines, ui } = await openList(working, false);
    expect(lines()).toEqual([
      "Finds things by what they mean, not only exact words.",
      "3,400 of 9,000 pictures searchable",
      "1,850 of 9,000 pictures described",
      "Turns voice notes and recordings into text.",
      "Reads the text in photos and scanned documents.",
    ]);
    for (const role of roles) {
      await ui.act(`model-capability-${role}`);
      expect(ui.find("model-pending")).toBeUndefined();
      expect(ui.find("model-pending-progress")).toBeUndefined();
      expect(ui.text()).not.toContain("waiting");
      app.nav.back();
      await ui.settle();
    }
    expect(reads()).toBe(0);
  });
});

describe("the page of one model", () => {
  const documents = (state: string, pending: number): Work => ({ state, pending, total: 98_000 });

  it("embedder-working: says what waits, how much is done, and shows it", async () => {
    const { ui, bar } = await openPage("embedder", documents("working", 1240));
    expect(ui.get("model-pending").props).toEqual({
      kind: "working",
      title: "1,240 documents waiting",
    });
    expect(bar()).toEqual({ label: "96,760 of 98,000 done", value: 96_760 / 98_000 });
    const shown = ui.all().map(({ name }) => name);
    const at = shown.indexOf("model-pending");
    expect(at).toBeGreaterThan(shown.indexOf("model-current-embedder"));
    expect(at).toBeLessThan(shown.indexOf("model-backend-embedder"));
  });

  it("embedder-paused: says that the work continues later", async () => {
    const { ui, bar } = await openPage("embedder", documents("paused", 1240));
    expect(ui.get("model-pending").props).toEqual({
      kind: "attention",
      title: "1,240 documents waiting",
      message: PAUSED,
    });
    expect(bar()?.label).toBe("96,760 of 98,000 done");
  });

  it.each(["embedder", "transcriber"] as const)(
    "%s: does not say that work continues while the owner has to choose another model",
    async (role) => {
      withWork(idle);
      const gone = {
        kind: "unresolved",
        reason: `Unknown backend "acme" in assignment "acme/${models[role]}"`,
        reasonCode: "service_removed",
      };
      tests.library
        .on("GET", "/admin/models", modelsAnswer({ assignments: { [role]: gone } }))
        .on("GET", PENDING, answer({ [role]: { state: "paused", pending: 12 } }));
      const { ui } = await tests.open("ai");
      await ui.act(`model-capability-${role}`);
      expect(ui.get(`model-current-${role}`).props.message).toBe(
        "The service this used was removed. Choose another model.",
      );
      expect(ui.get("model-pending").props.title).toMatch(/^12 .* waiting$/);
      expect(ui.text()).not.toContain(PAUSED);
    },
  );

  it("embedder-idle: says that nothing waits", async () => {
    const { ui, bar } = await openPage("embedder", documents("idle", 0));
    expect(ui.get("model-pending").props).toEqual({ kind: "ready", title: "Nothing waiting" });
    expect(bar()).toBeUndefined();
  });

  it("embedder-one: counts a single one as one", async () => {
    const { ui, bar } = await openPage("embedder", documents("working", 1));
    expect(ui.get("model-pending").props.title).toBe("1 document waiting");
    expect(bar()?.label).toBe("97,999 of 98,000 done");
  });

  it("never shows less than nothing done", async () => {
    const { bar } = await openPage("embedder", { state: "working", pending: 12, total: 10 });
    expect(bar()).toEqual({ label: "0 of 10 done", value: 0 });
  });

  it("transcriber-working: shows no bar without a total", async () => {
    const { ui, bar } = await openPage("transcriber", working.transcriber);
    expect(ui.get("model-pending").props).toEqual({
      kind: "working",
      title: "12 recordings waiting",
    });
    expect(bar()).toBeUndefined();
  });

  it("transcriber-paused: says that the work continues later", async () => {
    const { ui } = await openPage("transcriber", { state: "paused", pending: 12 });
    expect(ui.get("model-pending").props.message).toBe(PAUSED);
  });

  it("transcriber-idle: says that nothing waits", async () => {
    const { ui } = await openPage("transcriber", idle.transcriber);
    expect(ui.get("model-pending").props.title).toBe("Nothing waiting");
  });

  it("transcriber-no-model: says what a model would do", async () => {
    const { ui } = await openPage("transcriber", { state: "off", pending: 12 });
    expect(ui.get("model-pending").props).toEqual({
      kind: "off",
      title: "12 recordings waiting for a model",
    });
  });

  it("transcriber-off: says nothing when there is nothing to do", async () => {
    const { ui } = await openPage("transcriber", { state: "off", pending: 0 });
    expect(ui.find("model-pending")).toBeUndefined();
  });

  it("ocr-working: says what the number leaves out", async () => {
    const { ui } = await openPage("ocr", working.ocr);
    expect(ui.get("model-pending").props).toMatchObject({
      title: "3 files waiting",
      message: NOTE,
    });
  });

  it("ocr-paused: says both", async () => {
    const { ui } = await openPage("ocr", { state: "paused", pending: 3 });
    expect(ui.get("model-pending").props.message).toBe(`${PAUSED} ${NOTE}`);
  });

  it("ocr-idle: says it too when nothing waits", async () => {
    const { ui } = await openPage("ocr", idle.ocr);
    expect(ui.get("model-pending").props).toMatchObject({
      title: "Nothing waiting",
      message: NOTE,
    });
  });
});

describe("the pages about pictures", () => {
  const cards = [
    {
      id: "image-search",
      role: "image-embedder",
      card: "image-search-state",
      waiting: "5,600 pictures waiting",
      done: "3,400 of 9,000 done",
      ready: "9,000 pictures searchable",
      again: "image-search-reembed",
      unavailable: "Pictures can’t be found by what they show right now",
    },
    {
      id: "descriptions",
      role: "image-captioner",
      card: "image-descriptions-state",
      waiting: "7,150 pictures waiting",
      done: "1,850 of 9,000 done",
      ready: "9,000 pictures described",
      again: "image-descriptions-again",
      unavailable: "Pictures can’t be described right now",
    },
  ] as const;

  for (const { id, role, card, waiting, done, ready, again, unavailable } of cards) {
    it(`${id}-working: replaces only how far it is`, async () => {
      const { ui, bar } = await openPage(role, working[role]);
      expect(ui.get(card).props).toMatchObject({ kind: "working", title: waiting });
      expect(bar()?.label).toBe(done);
      expect(ui.all().filter(({ kind }) => kind === "progress")).toHaveLength(1);
      expect(ui.find("model-pending")).toBeUndefined();
    });

    it(`${id}-paused: keeps the reason, and says what waits`, async () => {
      const { ui, bar } = await openPage(role, { ...working[role], state: "paused" });
      expect(ui.get(card).props).toMatchObject({ kind: "attention", title: unavailable });
      expect(ui.text()).toContain("The model server is not answering.");
      expect(ui.get("model-pending").props.text).toBe(waiting);
      expect(bar()).toBeUndefined();
    });

    it(`${id}-idle: stays as it is without the numbers`, async () => {
      const { ui } = await openPage(role, idle[role]);
      expect(ui.get(card).props).toMatchObject({ kind: "ready", title: ready });
      expect(ui.get(again)).toBeDefined();
      expect(ui.find("model-pending")).toBeUndefined();
    });

    it(`${id}: is paused while the library has not noticed why`, async () => {
      withWork(working);
      tests.library.on("GET", PENDING, answer({ [role]: { ...working[role], state: "paused" } }));
      const { ui } = await tests.open("ai");
      await ui.act(`model-capability-${role}`);
      expect(ui.get(card).props).toMatchObject({ kind: "attention", title: waiting });
      expect(ui.get(card).props.message).toContain(PAUSED);
    });

    it(`${id}: says what waits for a model when none is chosen`, async () => {
      withWork({ ...idle, [role]: { state: "off", pending: 9000 } });
      const { ui } = await tests.open("ai");
      await ui.act(`model-capability-${role}`);
      expect(ui.get("model-pending").props.title).toBe("9,000 pictures waiting for a model");
    });
  }
});

describe("reading what waits", () => {
  it("asks at once when the status of pictures changes", async () => {
    const { ui } = await openPage("image-captioner", idle["image-captioner"]);
    expect(ui.get("image-descriptions-state").props.title).toBe("9,000 pictures described");
    tests.library
      .on("POST", "/admin/image-captions/redescribe", {})
      .on("GET", "/admin/image-captions", captions({ state: "working", pending: 9000 }))
      .on(
        "GET",
        PENDING,
        answer({ "image-captioner": { ...working["image-captioner"], pending: 9000 } }),
      );
    await ui.act("image-descriptions-again");
    await ui.act("image-descriptions-again-confirm", "choose", "confirm");
    await ui.settle();
    expect(ui.get("image-descriptions-state").props.title).toBe("9,000 pictures waiting");
  });

  it("understands what a library sends", async () => {
    withWork(idle);
    const fixture = new URL("../../../../../wire-fixtures/model-pending.json", import.meta.url);
    tests.library.on("GET", PENDING, JSON.parse(readFileSync(fixture, "utf8")) as object);
    const { ui } = await tests.open("ai");
    expect(roles.map((role) => ui.get(`model-capability-${role}`).props.subtitle)).toEqual([
      "1,240 documents waiting",
      "5,600 pictures waiting",
      "7,150 pictures waiting",
      "12 recordings waiting",
      "3 files waiting",
    ]);
  });

  it("leaves out only what it cannot read", async () => {
    withWork(idle);
    tests.library.on("GET", PENDING, {
      roles: [
        "nonsense",
        { role: "embedder", state: "working", pending: "many", unit: "document" },
        { role: "unheard-of", state: "working", pending: 5, unit: "document" },
        { role: "transcriber", state: "dreaming", pending: 5, unit: "recording" },
        { role: "ocr", state: "working", pending: 2, unit: "scroll", total: "all" },
      ],
    });
    const { ui } = await tests.open("ai");
    const line = (role: Role) => ui.get(`model-capability-${role}`).props.subtitle;
    expect(line("embedder")).toBe("Finds things by what they mean, not only exact words.");
    expect(line("transcriber")).toBe("Turns voice notes and recordings into text.");
    expect(line("ocr")).toBe("2 items waiting");
    await ui.act("model-capability-ocr");
    expect(ui.find("model-pending-progress")).toBeUndefined();
  });

  it("keeps the last answer when a read fails", async () => {
    const { app, ui, lines } = await openList(working);
    tests.library.on("GET", PENDING, () => {
      throw refusal(500);
    });
    await ui.act("model-capability-ocr");
    app.nav.back();
    await ui.settle();
    expect(reads()).toBeGreaterThan(1);
    expect(lines()[0]).toBe("1,240 documents waiting");
  });

  it("starts once the library offers it", async () => {
    const { app, ui, lines } = await openList(working, false);
    withWork(working);
    await tests.library.switchImageUnderstanding(app, true);
    await ui.settle();
    expect(lines()[0]).toBe("1,240 documents waiting");
  });

  it("follows the work closely, rarely once it is done, and not at all out of sight", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { app, ui } = await openList(working);
    await vi.advanceTimersByTimeAsync(10_000);
    const busy = reads();
    expect(busy).toBeGreaterThan(2);
    tests.library.on("GET", PENDING, answer(idle));
    await vi.advanceTimersByTimeAsync(5000);
    const done = reads();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(reads()).toBe(done);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(reads()).toBeGreaterThan(done);
    await ui.act("ai-instructions");
    const hidden = reads();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(reads()).toBe(hidden);
    app.nav.back();
    await ui.settle();
    expect(reads()).toBe(hidden + 1);
  });
});
