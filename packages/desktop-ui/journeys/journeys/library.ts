// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { library } from "../library.js";
import { createLevel, deleteLevel } from "./assistants.js";
import type { Journey } from "../journey.js";

export const libraryJourneys: readonly Journey[] = [
  {
    id: "search-document",
    title: "Search, open a result, look around in it and come back to the results",
    areas: ["library"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-search");
      await stage.see("search-suggestions");
      await stage.fill("library-search-input", "budget");
      await stage.press("Return");
      const result = await stage.first("search-document-");
      await stage.picture("results");
      await stage.click(result);
      await stage.read(/^Details$/u);
      await stage.picture("document");
      await stage.back();
      await stage.see(result);
      await stage.click("library-search-sources");
      await stage.click(await stage.first("search-source-option-"));
      await stage.picture("source-filter");
    },
  },
  {
    id: "document-voice-note",
    title: "Open a chat and see which message was a voice note",
    areas: ["library"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-search");
      await stage.fill("library-search-input", "middle pedal");
      await stage.press("Return");
      await stage.click(await stage.first("search-document-"));
      await stage.first("document-item-voice-note-");
      await stage.picture("voice-note");
    },
  },
  {
    id: "document-access",
    title: "See which assistants can read a document",
    areas: ["library/access"],
    starts: "library",
    async run(stage) {
      // Assistants may use the library for answers, and read nothing themselves.
      const level = await createLevel(stage, `Answers only ${Date.now() % 100_000}`, async () => {
        await stage.click("assistant-access-sources-allow-all");
      });
      await stage.click("sidebar-place-search");
      await stage.fill("library-search-input", "budget");
      await stage.press("Return");
      const result = await stage.first("search-document-");
      await stage.click(result);
      await stage.click("document-access");
      await stage.front("Who can read this?");
      const id = level.replace("level-", "");
      await stage.see(`document-access-${id}`);
      const { levels } = await library.get<{
        levels: ({ id: string } & Record<
          "answer" | "direct",
          { readable: boolean; text: string }
        >)[];
      }>(`/admin/documents/${result.replace("search-document-", "")}/access`);
      const verdict = levels.find((entry) => entry.id === id);
      if (!verdict?.answer.readable || verdict.direct.readable)
        throw new Error("The library decides something else than the access level says.");
      await stage.reads(verdict.answer.text);
      await stage.reads(verdict.direct.text);
      await stage.reads("Allowed");
      await stage.reads("Blocked");
      await stage.picture("access");
      await stage.click("document-filter-details", { part: "toggle" });
      await stage.picture("details");
      await stage.back();
      await stage.see("document-access");
      await deleteLevel(stage, level);
    },
  },
  {
    id: "developer-note",
    title: "Flag a document for the developer",
    areas: ["developer-notes"],
    starts: "library",
    async run(stage) {
      const text = `The date looks wrong ${Date.now() % 100_000}`;
      await stage.click("sidebar-place-search");
      await stage.fill("library-search-input", "budget");
      await stage.press("Return");
      const result = await stage.first("search-document-");
      await stage.click(result);
      await stage.click("document-more");
      await stage.click("document-more", { part: "flag" });
      await stage.fill("developer-note-text", text);
      await stage.picture("note");
      await stage.click("developer-note-save");
      await stage.gone("developer-note");
      const { annotations } = await library.get<{
        annotations: { note: string; targetId: string }[];
      }>("/dev/annotations");
      const kept = annotations.find(({ note }) => note === text);
      if (kept?.targetId !== result.replace("search-document-", ""))
        throw new Error("The library does not have the note about this document.");
    },
  },
  {
    id: "search-explained",
    title: "See how a search was read, what each stage found and why a result ranks where it does",
    areas: ["library"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-search");
      await stage.fill("library-search-input", "budget");
      await stage.press("Return");
      await stage.first("search-document-");
      await stage.click("library-search-diagnostics");
      await stage.see("search-diagnostics-original");
      await stage.see("search-diagnostics-bm25");
      await stage.see("search-diagnostics-vector");
      await stage.read(/(?:BM25|Vec): #\d/u);
      await stage.picture("explained");
    },
  },
  {
    id: "search-escape",
    title: "Leave a dialog and a page with Escape while their search field has the keyboard",
    areas: ["library", "sources"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-search");
      await stage.click("library-search-sources");
      await stage.fill("search-source-filter", "umbrella");
      await stage.read(/^No matching sources$/u);
      await stage.press("Escape");
      await stage.first("search-source-option-");
      await stage.press("Escape");
      await stage.gone("source-picker");
      await stage.click("sidebar-place-sources");
      await stage.click("add-source");
      await stage.fill("add-source-search", "notion");
      await stage.gone("add-source-gmail");
      await stage.press("Escape");
      await stage.see("add-source-gmail");
      await stage.press("Escape");
      await stage.gone("add-source-page");
    },
  },
  {
    id: "search-nothing",
    title: "Search for something the library does not have",
    areas: ["library"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-search");
      await stage.fill("library-search-input", "from:nobody@example.com umbrella");
      await stage.click("library-search-submit");
      await stage.read(/^(No results|Nothing)/u);
      await stage.picture("nothing");
    },
  },
  {
    id: "person",
    title: "Find a person, open them and read one of their documents",
    areas: ["people"],
    starts: "library",
    async run(stage) {
      await stage.click("sidebar-place-people");
      await stage.fill("people-search", "Daniel");
      // The sources know one identity of theirs, so the library merges nobody while this runs.
      const person = await stage.titled("person-", "Daniel Harper");
      await stage.click(person);
      await stage.see("person-documents");
      await stage.picture("person");
      await stage.click("person-merge");
      await stage.picture("merge");
      await stage.back();
      await stage.see("person-documents");
    },
  },
  {
    id: "note",
    title: "Tell Omnesis something from the keyboard, find it in the list and delete it",
    areas: ["notes"],
    starts: "library",
    async run(stage) {
      const text = "The spare key is in the blue drawer";
      await stage.click("sidebar-place-notes");
      await stage.fill("notes-composer", text);
      await stage.press("ctrl+Return");
      const note = await stage.titled("notes-note-", text);
      await stage.picture("saved");
      await stage.click(note, { part: "menu" });
      await stage.picture("menu");
      await stage.click(note, { part: "delete" });
      await stage.click("notes-confirm-delete", { part: "confirm" });
      await stage.gone(note);
    },
  },
  {
    id: "shared-items",
    title: "Find what was shared from a phone with its note, and open it",
    areas: ["notes"],
    starts: "library",
    async run(stage) {
      const id = randomUUID();
      const quotation = `The canal path is open again ${Date.now() % 100_000}`;
      await library.share({
        id,
        capturedAt: new Date().toISOString(),
        capturedTimeZoneId: "UTC",
        capturedUtcOffsetSeconds: 0,
        surface: "ios-share",
        text: "For the weekend walk",
        items: [{ kind: "text", text: quotation }],
      });
      await stage.click("sidebar-place-notes");
      await stage.see(`notes-note-${id}`, 60_000);
      await stage.titled(`notes-shared-${id}-`, quotation);
      await stage.reads("Quotation");
      await stage.picture("shared");
      await stage.click(`notes-shared-${id}-0`);
      await stage.read(/^Details$/u);
    },
  },
  {
    id: "merge-people",
    title: "Merge two people, then undo it",
    areas: ["people/merging"],
    starts: "library",
    async run(stage) {
      const find = async (name: string): Promise<string> => {
        await stage.click("sidebar-place-people");
        await stage.fill("people-search", name);
        return stage.titled("person-", name);
      };
      // The sources know one identity of each, so the library merges neither by itself meanwhile.
      await stage.click(await find("River Example"));
      await stage.click("person-merge");
      await stage.fill("merge-search", "Noor");
      await stage.click(await stage.titled("merge-with-", "Noor Haddad"));
      await stage.picture("question");
      await stage.click("merge-confirm", { part: "confirm" });
      await stage.gone("merge-search");
      await stage.see("person-documents");
      await stage.gone("person-applying", 30_000);
      await stage.picture("merged");
      await stage.click("sidebar-place-people");
      await stage.click("people-merges");
      await stage.click("people-merges", { part: "rules" });
      // The library keeps the name of whichever of the two it saw first.
      const decision = await stage.titled("merge-rule-expand-", ["River Example", "Noor Haddad"]);
      await stage.picture("decisions");
      await stage.click(decision.replace("expand", "undo"));
      await stage.click("merge-rules-confirm", { part: "confirm" });
      await stage.gone(decision);
      await find("Noor Haddad");
    },
  },
];
