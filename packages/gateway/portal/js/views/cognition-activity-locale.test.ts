// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// @ts-expect-error — portal modules are plain JavaScript.
import { setLocalePreference } from "../lib/i18n.js";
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
  expect(host.textContent).toContain("Original model text");
});
