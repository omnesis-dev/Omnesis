// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// @ts-expect-error — portal modules are plain JavaScript.
import { setLocalePreference } from "../lib/i18n.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { readingSteps } from "./cognition-reading.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { runViewFilterOptions, TranscriptViewer } from "./cognition.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { OBSERVATION_STATE_FILTERS, observationScoreParts } from "./cognition-observations.js";
vi.mock("../components/agent/assistant-markdown.js", () => ({ AssistantMarkdown: ({ text }: { text: string }) => h("div",{},text) }));
let host: HTMLElement;
beforeEach(async () => {
  const dom=parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document",dom.document);
  vi.stubGlobal("window",dom.window);
  vi.stubGlobal("CustomEvent",dom.window.CustomEvent);
  const storage=new Map<string,string>();
  vi.stubGlobal("localStorage",{getItem:(key:string)=>storage.get(key) ?? null,setItem:(key:string,value:string)=>storage.set(key,value),removeItem:(key:string)=>storage.delete(key)});
  host=dom.document.querySelector("main") as unknown as HTMLElement;
  await setLocalePreference("en");
});
afterEach(async () => { render(null,host); await setLocalePreference("en"); vi.unstubAllGlobals(); });
it("reads filter and score labels in the current language without reimporting modules",async () => {
  expect(OBSERVATION_STATE_FILTERS[0].label).toBe("Open");
  expect(runViewFilterOptions(2)[1].label).toBe("Running (2)");
  await setLocalePreference("it");
  expect(OBSERVATION_STATE_FILTERS[0].label).toBe("Aperte");
  expect(runViewFilterOptions(2)[1].label).toBe("In esecuzione (2)");
  expect(observationScoreParts({consequence:3})[0].label).toBe("Conseguenza");
});
it("localizes a transcript's controls while retaining the injected Watch loader and original content",async () => {
  await setLocalePreference("it");
  const loadTranscript=vi.fn().mockResolvedValue({transcript:{attempt:1,kind:"example",startedAt:1700000000000,finishedAt:1700000001000,outcome:"completed",events:[],finalText:"Original model text"}});
  await act(async () => render(h(TranscriptViewer,{refs:[{fileName:"watch-example.json",attempt:1}],loadTranscript}),host));
  for(let step=0;step<3;step++) await act(async()=>{await new Promise(resolve=>setTimeout(resolve,0));});
  expect(loadTranscript).toHaveBeenCalledWith("watch-example.json");
  expect(host.textContent).toContain("Trascrizione");
  expect(host.textContent).toContain("Risposta finale");
  expect(host.textContent).toContain("Original model text");
  const raw=[...host.querySelectorAll("button")].find(button=>button.textContent==="Grezza");
  expect(raw).toBeDefined();
  await act(async()=>raw?.click());
  expect(host.textContent).toContain("Testo finale");
  expect(host.querySelector(".brain-reading")).toBeNull();
  expect(host.textContent).toContain("Original model text");
});

function startReading(toolCallId: string, tool = "knowledge_next_frontier") {
  return { type: "agent.tool.start", payload: { toolCallId, tool, args: { id: "hidden-key" } } };
}
function resultReading(toolCallId: string, result: unknown) {
  return { type: "agent.tool.result", payload: { toolCallId, result } };
}
function offers(...items: unknown[]) {
  return { kind: "structured", resultType: "knowledge_next_frontier", data: { items } };
}
function part(offset: number, returnedCharacters: number, rest: object) {
  return { kind: "document", document: { title: "Glass kiln", content: "original text",
    contentRange: { offset, returnedCharacters, totalCharacters: 20, ...rest } } };
}
const comparison = {
  ref: "wiki:glaze#claim:kiln", topic: "Firing schedule",
  statement: "The studio runs the kiln on Tuesdays.", check: "Read both originals.",
};

it("distinguishes an earlier wiki suggestion from a full read without echoing its text", () => {
  const complete = { source: { title: "Studio hours" }, sourceRead: { status: "complete" } };
  const offer = { ...complete, compareEarlier: comparison };
  const steps: { status: string }[] = readingSteps([startReading("test"), resultReading("test", offers(
    offer,
    { ...offer, compareEarlier: { ...comparison, ref: "source:manual" } },
    { ...offer, compareEarlier: { ...comparison, statement: " " } },
    { ...offer, source: { ...complete.source, contentTruncated: true } },
    { ...offer, sourceRead: { status: "partial", nextOffset: 80 } },
    { ...offer, sourceRead: { status: "unavailable" } },
    complete,
  ))]);
  expect(steps.map(({ status }) => status)).toEqual([
    "comparison", "complete", "complete", "complete", "partial", "unavailable", "complete",
  ]);
  expect(steps[0]).toEqual({ name: "Studio hours", call: 1, status: "comparison" });
});

it("keeps the first gap even after a final page and pairs overlapping calls by id", () => {
  const source = { title: "Glass kiln", id: "hidden-key", content: "original text" };
  expect(readingSteps([
    startReading("first"), startReading("slice", "fetch_many"),
    resultReading("slice", { kind: "document.batch", items: [
      part(0, 5, { nextOffset: 5 }), part(12, 8, { endOfDocument: true }),
      part(20, 0, { endOfDocument: true }), part(99, 0, { endOfDocument: true }), { kind: "error" },
    ] }),
    resultReading("first", offers({ source, sourceRead: { status: "partial", nextOffset: 5 } })),
    startReading("new"), resultReading("new", offers(
      { source, sourceRead: { status: "required", nextOffset: 0 } },
      { source, sourceRead: { status: "unavailable" } },
      { source, sourceRead: { status: "complete" } },
    )),
  ])).toEqual([
    { call: 2, name: "Glass kiln", status: "page", offset: 0, length: 5, total: 20, next: 5 },
    { call: 2, name: "Glass kiln", status: "end", offset: 12, length: 8, total: 20 },
    { call: 2, name: "Glass kiln", status: "end", offset: 20, length: 0, total: 20 },
    { call: 2, name: "Glass kiln", status: "end", offset: 99, length: 0, total: 20 },
    { call: 1, name: "Glass kiln", status: "partial", offset: 5 },
    { call: 3, name: "Glass kiln", status: "required", offset: 0 },
    { call: 3, name: "Glass kiln", status: "unavailable" },
    { call: 3, name: "Glass kiln", status: "complete" },
  ]);
});
it("shows source reference offsets without copying text or continuation cursors", () => {
  const read = (id: string, offset: number, nextCursor: string | null, ref = "source:manual") => [
    startReading(id, "knowledge_reference"),
    resultReading(id, { kind: "structured", resultType: "knowledge_reference", data: {
      ref, sourceMetadata: { title: "Glaze guide" }, text: "source text", revision: "version",
      contentRange: { offset, returnedCharacters: 11, totalCharacters: 22 }, nextCursor,
    } }),
  ];
  expect(readingSteps([
    ...read("r1", 0, "hidden-cursor"), ...read("r2", 11, null),
    ...read("r3", 0, "token", "source:manual#quote"), ...read("r4", 0, "token", "wiki:page"),
  ])).toEqual([
    { call: 1, name: "Glaze guide", status: "page", offset: 0, length: 11, total: 22, next: 11 },
    { call: 2, name: "Glaze guide", status: "end", offset: 11, length: 11, total: 22 },
  ]);
});
it("separates unchanged sources, other inputs and page lengths without exposing keys or versions", () => {
  const wiki = { inputVersionsOmitted: true, fetchRequired: { kind: "wiki", title: "Firing clay" } };
  const inputs = { "source:kiln": "hidden-revision", "wiki:clay": 3 };
  expect(readingSteps([
    startReading("list"), resultReading("list", offers(
      { ...wiki, inputReview: { unchangedSources: 42, remaining: inputs } }, wiki,
    )),
    startReading("versions", "knowledge_maintenance_inputs"),
    resultReading("versions", { kind: "structured", resultType: "knowledge_maintenance_inputs",
      data: { inputVersions: inputs, inputFingerprint: "hidden-stamp" } }),
  ])).toEqual([
    { call: 1, wiki: true, name: "Firing clay", status: "directory", same: 42, other: 2 },
    { call: 1, wiki: true, name: "Firing clay", status: "paged" },
    { call: 2, status: "versions", size: 2 },
  ]);
});
it("skips mismatched, unpaired and malformed results and older transcripts", () => {
  expect(readingSteps(null)).toEqual([]);
  const offered = offers({ source: {}, sourceRead: { status: "complete" } });
  expect(readingSteps([
    null, {}, resultReading("orphan", offered), startReading("other", "fetch_many"),
    resultReading("other", offered), startReading("error"), resultReading("error", { kind: "error" }),
    resultReading("error", offered), startReading("malformed"), resultReading("malformed", offers(
      null, { source: {} }, { source: {}, sourceRead: { status: "partial", nextOffset: -1 } },
      { source: {}, sourceRead: { status: "invented" } },
    )),
    startReading("invalid", "fetch_many"), resultReading("invalid", { kind: "document.batch",
      items: [part(0, 2, { nextOffset: 7 }), part(2, 40, { endOfDocument: true }), null] }),
  ])).toEqual([]);
});
it("shows recorded reading progress in both modes and clears it between attempts", async () => {
  const events = [startReading("a"), resultReading("a", offers(
    { source: { title: "<em>Notebook</em>", content: "original text" }, sourceRead: { status: "partial", nextOffset: 1280 } },
    { source: {}, sourceRead: { status: "complete" }, compareEarlier: comparison },
    ...Array.from({ length: 11 }, () => ({ source: { title: "   " }, sourceRead: { status: "complete" } })),
  ))];
  const refs = [{ fileName: "latest.json", attempt: 2 }, { fileName: "first.json", attempt: 1 }];
  const loadTranscript = vi.fn(async (fileName: string) => ({ transcript: {
    attempt: fileName === "latest.json" ? 2 : 1, kind: "synthesis", startedAt: 1700000000000,
    finishedAt: 1700000001000, outcome: "completed", events: fileName === "latest.json" ? events : [], finalText: "",
  } }));
  await act(async () => render(h(TranscriptViewer, { refs, loadTranscript }), host));
  const loaded = () => act(async () => { await loadTranscript.mock.results.at(-1)?.value; });
  await loaded();
  const details = host.querySelector<HTMLDetailsElement>(".brain-reading")!;
  expect(details.querySelector("summary")?.textContent).toBe("Reading progress (13)");
  expect(details.querySelector("ul")).toBeNull();
  await act(async () => { details.open = true; details.dispatchEvent(new window.Event("toggle")); });
  expect(details.textContent).toContain("First gap at 1,280");
  expect(details.textContent).toContain("<em>Notebook</em>");
  expect(details.querySelector("em")).toBeNull();
  expect(details.textContent).toContain("Source document");
  expect(details.textContent).toContain("Full text received. An earlier wiki statement was offered for comparison.");
  expect(details.textContent).not.toMatch(/Firing schedule|wiki:glaze|on Tuesdays|Read both/);
  expect(details.textContent).not.toMatch(/original text|hidden-key/);
  const click = (label: string) => act(async () => {
    [...host.querySelectorAll("button")].find(button => button.textContent === label)!.click();
  });
  expect(details.querySelectorAll("li")).toHaveLength(12);
  await click("Show more");
  expect(details.querySelectorAll("li")).toHaveLength(13);
  expect(details.querySelector("button")).toBeNull();
  await click("Raw");
  expect(host.querySelector(".brain-reading")?.textContent).toContain("First gap at 1,280");
  expect(loadTranscript).toHaveBeenCalledTimes(1);
  await click("attempt 1");
  await loaded();
  expect(loadTranscript).toHaveBeenCalledWith("first.json");
  expect(host.querySelector(".brain-reading")).toBeNull();
});
