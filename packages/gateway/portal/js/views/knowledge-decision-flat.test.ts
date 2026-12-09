// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ getKnowledgePendingWork: vi.fn(), getKnowledgeDecisionAudit: vi.fn() }));
vi.mock("../api.js", async (original) => ({ ...(await original<Record<string, unknown>>()), ...api }));
// @ts-expect-error — portal modules are plain JavaScript.
import { PendingWorkDetails } from "./knowledge-pending-details.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { DecisionContextDetails } from "./knowledge-decision-context.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { KnowledgeDecisionAudit } from "./knowledge-decision-audit.js";
let host: HTMLElement;
beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  host = dom.document.querySelector("main") as unknown as HTMLElement;
  api.getKnowledgePendingWork.mockResolvedValue({ items: [{id:"work_example",dueAt:1700000000000,subjectRef:{kind:"wiki",id:"wiki_example",title:"Planning notes"},decisions:{items:[]}}],nextCursor:null });
  api.getKnowledgeDecisionAudit.mockResolvedValue({items:[],nextCursor:null});
});
afterEach(() => { render(null, host); vi.unstubAllGlobals(); });
async function flush() {
  for (let step = 0; step < 3; step++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}
async function mount<Props>(view: import("preact").VNode<Props>) { await act(async () => render(view,host)); await flush(); }
it("shows flat pending checks without an open gesture and retains the exact bounded group query", async () => {
  await mount(h(PendingWorkDetails,{flat:true,group:{reason:"change",tier:"soon",readiness:"pending_content"}}));
  expect(api.getKnowledgePendingWork).toHaveBeenCalledWith({reason:"change",tier:"soon",readiness:"pending_content",limit:20,cursor:undefined});
  expect(host.querySelector("details")).toBeNull();
  expect(host.textContent).toContain("Planning notes");
  expect(host.textContent).toContain("2023");
  expect(host.textContent).toContain("No recorded judgement is associated with this work");
});
it("keeps the default pending disclosure lazy for callers that did not request a flat view", async () => {
  await mount(h(PendingWorkDetails,{group:{reason:"review",tier:"routine"}}));
  expect(api.getKnowledgePendingWork).not.toHaveBeenCalled();
  const details = host.querySelector("details")!;
  await act(async () => { details.open=true; details.dispatchEvent(new window.Event("toggle")); });
  await flush();
  expect(api.getKnowledgePendingWork).toHaveBeenCalledOnce();
});
it("retries flat contextual checks in place because there is no disclosure to reopen", async () => {
  const load=vi.fn().mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValue({items:[]});
  await mount(h(DecisionContextDetails,{flat:true,contextKey:"wiki_example",load}));
  expect(host.querySelector("details")).toBeNull();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Checks could not be loaded");
  await act(async () => (host.querySelector("button") as HTMLButtonElement).click());
  await flush();
  expect(load).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("No recorded judgement for this context");
});
it("opens the dedicated audit as a flat filterable section", async () => {
  await mount(h(KnowledgeDecisionAudit,{flat:true}));
  expect(host.querySelector("details")).toBeNull();
  expect(host.textContent).toContain("Retained decision history");
  expect(api.getKnowledgeDecisionAudit).toHaveBeenLastCalledWith({limit:20});
  const select=host.querySelector("select")!;
  await act(async () => { Object.defineProperty(select,"value",{value:"review",configurable:true}); select.dispatchEvent(new window.Event("change",{bubbles:true})); });
  await flush();
  expect(api.getKnowledgeDecisionAudit).toHaveBeenLastCalledWith({purpose:"review",limit:20});
});
