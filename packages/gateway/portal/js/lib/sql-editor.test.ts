// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { useState } from "preact/hooks";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, expect, test, vi } from "vitest";
import type { EditorState, TransactionSpec } from "@codemirror/state";
// @ts-expect-error — portal modules are plain JS.
import { SqlEditor } from "./sql-editor.js";

interface TestView {
  state: EditorState;
  dispatch(spec: TransactionSpec): void;
}
const current = vi.hoisted(() => ({ view: null as TestView | null, dispatches: 0 }));

// Keep real CodeMirror state, SQL extensions and update notifications; replace
// only the DOM view so the test can deliberately interleave controlled edits.
vi.mock("@codemirror/view", async (importOriginal) => {
  const original = await importOriginal<typeof import("@codemirror/view")>();
  return {
    ...original,
    EditorView: class {
      static theme = original.EditorView.theme;
      static updateListener = original.EditorView.updateListener;
      state: EditorState;
      constructor({ state }: { state: EditorState }) {
        this.state = state;
        current.view = this;
      }
      dispatch(spec: TransactionSpec) {
        if (++current.dispatches > 24) throw new Error("Controlled editor values did not settle");
        const transaction = this.state.update(spec);
        this.state = transaction.state;
        for (const listener of this.state.facet(original.EditorView.updateListener)) {
          listener({ docChanged: transaction.docChanged, state: this.state } as never);
        }
      }
      focus() {}
      destroy() {}
    },
  };
});

let host: HTMLElement;
afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
  current.view = null;
  current.dispatches = 0;
});

test("rapid edits after an imperative insert settle without stale controlled-value echoes", async () => {
  const dom = parseHTML("<html><body><div id='test'></div></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  host = dom.document.querySelector("#test") as unknown as HTMLElement;
  function ControlledEditor() {
    const [sql, setSql] = useState("SELECT  FROM documents");
    return h("div", {},
      h(SqlEditor, { value: sql, onChange: setSql }),
      h("output", {}, sql),
      h("button", { onClick: () => setSql("SELECT title FROM documents") }, "Load saved query"),
    );
  }
  await act(async () => { render(h(ControlledEditor, {}), host); });
  const view = current.view!;
  await act(async () => {
    view.dispatch({ changes: { from: 7, to: 7, insert: "documents" } });
    // Let the parent render the insert while its passive effects remain
    // pending, then deliver the next editor transaction before the next paint.
    await Promise.resolve();
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "SELECT id FROM documents" } });
  });
  expect(view.state.doc.toString()).toBe("SELECT id FROM documents");
  expect(host.querySelector("output")?.textContent).toBe("SELECT id FROM documents");
  expect(current.dispatches).toBe(2);
  await act(async () => { (host.querySelector("button") as HTMLButtonElement).click(); });
  expect(view.state.doc.toString()).toBe("SELECT title FROM documents");
  expect(current.dispatches).toBe(3);
});
