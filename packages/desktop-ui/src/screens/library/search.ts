// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { friendlyDate } from "../../app/friendly-date.js";
import { Screen } from "../../app/navigator.js";
import { plainFailure } from "../../app/plain-failure.js";
import { isAbort } from "../../library/api.js";
import { sourceIdentity } from "../../library/catalog.js";
import { Pictures, previewRef } from "../../library/pictures.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { firstSource } from "../first-source.js";
import { openDocument, showSettings } from "../links.js";
import { failureCard } from "./failure-card.js";
import {
  diagnosticsFields,
  scoreBreakdown,
  scoreLine,
  searchDiagnostics,
} from "./search-diagnostics.js";
import { suggestions, syntaxNote, topics } from "./search-guide.js";
import { repeatsTitle, snippetSpans } from "./snippet.js";
import { SourcePicker, sourceTypes } from "./source-picker.js";
import { itemTitle } from "./item-title.js";
import type { App } from "../../app/app.js";
import type { Span } from "../../protocol/shapes.js";

const PAGE = 30;
const MOST = 210;
/** The part of the results read at a glance. */
const TOP = 10;
const READINESS_MS = 4000;

const searchResult = z.looseObject({
  documentId: z.string(),
  sourceId: z.string(),
  documentType: z.string().nullish(),
  title: z.string().nullish(),
  sourceCreatedAt: z.string().nullish(),
  author: z.string().nullish(),
  chunkText: z.string().nullish(),
  preview: previewRef.nullish(),
  /** Found by what the picture shows. */
  imageMatch: z.boolean().nullish(),
  scoreBreakdown: scoreBreakdown.nullish(),
});
const searchAnswer = z.looseObject({
  results: z.array(searchResult),
  /** How many items a picture matched; absent from a library that does not count them. */
  imageMatches: z.number().nullish(),
  notices: z
    .array(
      z.looseObject({
        level: z.string(),
        message: z.string(),
        filter: z.string().nullish(),
        token: z.string().nullish(),
      }),
    )
    .nullish(),
  ...diagnosticsFields,
});
type SearchAnswer = z.infer<typeof searchAnswer>;

const readiness = z.looseObject({
  indexer: z
    .looseObject({
      status: z.string(),
      progress: z.number().nullish(),
      reason: z.string().nullish(),
      keywordIndexingActive: z.boolean().nullish(),
    })
    .nullish(),
});
type Readiness = z.infer<typeof readiness>["indexer"];

interface Shown {
  /** What the owner typed, for the highlights and the page's own sentences. */
  readonly query: string;
  /** The whole request, so more of the same results can be asked for. */
  readonly text: string;
  readonly answer: SearchAnswer;
  /** Only pictures. */
  readonly imagesOnly: boolean;
  /** The library had no more than it returned. */
  readonly complete: boolean;
}

/** Search over the whole library or some of its sources. */
export class SearchScreen extends Screen {
  readonly #app: App;
  readonly #pictures: Pictures;
  readonly #sources = new Set<string>();
  #query: string;
  #shown: Shown | undefined;
  #searching: AbortController | undefined;
  #more = false;
  #moreFailed = false;
  #failure: string | undefined;
  #diagnostics = false;
  #guide = false;
  #readiness: Readiness;
  #readinessOpen = false;

  constructor(app: App, query = "") {
    super();
    this.#app = app;
    this.#query = query;
    this.#pictures = this.adopt(new Pictures(app));
    this.own(app.library.subscribe(() => this.changed()));
    // The library finds pictures, or stops finding them, by what they show.
    this.own(
      app.library.followImageUnderstanding(() => {
        if (this.#shown || this.#searching) void this.#search();
      }),
    );
    this.own(() => this.#searching?.abort());
    this.every(READINESS_MS, () => this.#checkReadiness());
    if (query.trim()) void this.#search();
  }

  /** The library may still be loading what it needs to find items by meaning. */
  async #checkReadiness(): Promise<void> {
    if (this.#readiness?.status === "ready") return;
    try {
      const { indexer } = await this.#app.library.api.json("GET", "/search/readiness", readiness);
      if (this.disposed || JSON.stringify(indexer) === JSON.stringify(this.#readiness)) return;
      this.#readiness = indexer ?? { status: "ready" };
      this.changed();
    } catch {
      // Searching says for itself when it does not work.
    }
  }

  /** The request: the owner's words, then one filter for each chosen source. */
  get #text(): string {
    const filters = [...this.#sources].sort().map((type) => `source:${type}`);
    return [this.#query.trim(), ...filters].filter(Boolean).join(" ");
  }

  async #request(
    text: string,
    limit: number,
    imagesOnly: boolean,
    signal: AbortSignal,
  ): Promise<SearchAnswer> {
    return this.#app.library.api.json("POST", "/search", searchAnswer, {
      body: {
        text,
        limit,
        verbose: this.#diagnostics,
        timeZone: this.#app.hello.timeZone,
        ...(imagesOnly ? { imagesOnly } : {}),
      },
      signal,
    });
  }

  /** Everything that matches, unless `imagesOnly` keeps only the pictures. */
  async #search(imagesOnly = false): Promise<void> {
    const text = this.#text;
    if (!text) return;
    this.#searching?.abort();
    const request = new AbortController();
    this.#searching = request;
    this.#failure = undefined;
    this.#more = this.#moreFailed = false;
    const query = this.#query.trim();
    this.changed();
    try {
      const answer = await this.#request(text, PAGE, imagesOnly, request.signal);
      if (this.disposed || this.#searching !== request) return;
      this.#shown = { query, text, answer, imagesOnly, complete: answer.results.length < PAGE };
      this.#pictures.load(answer.results.map((result) => result.preview));
      const count = answer.results.length;
      this.#app.run(this.#app.call("announce", { text: this.#countLabel(count) }));
    } catch (error) {
      if (isAbort(error) || this.disposed || this.#searching !== request) return;
      this.#shown = undefined;
      this.#failure = plainFailure(error, "Search could not finish. Try again.");
      this.#app.run(this.#app.call("announce", { text: this.#failure }));
    }
    this.#searching = undefined;
    this.changed();
  }

  /** The library ranks a longer list each time; what is already on the page keeps its place. */
  async #loadMore(): Promise<void> {
    const shown = this.#shown;
    if (!shown || shown.complete || this.#more || this.#searching) return;
    const limit = shown.answer.results.length + PAGE;
    this.#more = true;
    this.#moreFailed = false;
    const request = new AbortController();
    this.#searching = request;
    this.changed();
    try {
      const answer = await this.#request(shown.text, limit, shown.imagesOnly, request.signal);
      if (this.disposed || this.#searching !== request) return;
      const known = new Set(shown.answer.results.map((result) => result.documentId));
      const added = answer.results.filter((result) => !known.has(result.documentId));
      this.#shown = {
        ...shown,
        answer: { ...shown.answer, results: [...shown.answer.results, ...added] },
        complete: added.length === 0 || answer.results.length < limit || limit >= MOST,
      };
      this.#pictures.load(added.map((result) => result.preview));
    } catch (error) {
      if (isAbort(error) || this.disposed || this.#searching !== request) return;
      this.#moreFailed = true;
    }
    this.#more = false;
    this.#searching = undefined;
    this.changed();
  }

  #edit(query: string): void {
    this.#query = query;
    if (query.trim() === "") this.#reset();
    this.changed();
  }

  #reset(): void {
    this.#searching?.abort();
    this.#searching = undefined;
    this.#shown = undefined;
    this.#failure = undefined;
    this.#more = this.#moreFailed = false;
  }

  #try(query: string): void {
    this.#query = query;
    void this.#search();
  }

  /** Sources apply at once to the search on the page, and start one that has no words yet. */
  #changeSources(change: () => void): void {
    const active = this.#shown || this.#searching || this.#failure || !this.#query.trim();
    change();
    if (active && this.#text) void this.#search(this.#shown?.imagesOnly);
    else if (!this.#text) this.#reset();
    this.changed();
  }

  #toggleSource(type: string): void {
    this.#changeSources(() => {
      if (!this.#sources.delete(type)) this.#sources.add(type);
    });
  }

  #clearSources(): void {
    this.#changeSources(() => this.#sources.clear());
  }

  #countLabel(count: number): string {
    return count === 1 ? "1 result" : `${this.#app.formats.number(count)} results`;
  }

  render(): UiNode {
    return ui.page(
      { title: "Search", width: "wide", onReachEnd: () => void this.#loadMore() },
      ui.searchField({
        name: "library-search-input",
        value: this.#query,
        placeholder: "Search your library",
        focus: true,
        busy: this.#searching !== undefined && !this.#more,
        onChange: (value) => this.#edit(value),
        onSubmit: (value) => {
          this.#query = value;
          void this.#search();
        },
        trailing: ui.button({
          name: "library-search-submit",
          title: "Search",
          style: "suggested",
          disabled: this.#text === "",
          onActivate: () => void this.#search(),
        }),
      }),
      this.#filters(),
      this.#readinessCard(),
      this.#content(),
    );
  }

  /** The sources to search at the start of the line, and what explains a search at its end. */
  #filters(): UiNode {
    const selected = [...this.#sources]
      .map((type) => ({ type, ...sourceIdentity(this.#app, type) }))
      .sort((left, right) => left.name.localeCompare(right.name));
    const choosable = selected.length > 0 || (sourceTypes(this.#app)?.length ?? 0) > 0;
    return ui.stack(
      {
        key: "filters",
        direction: "horizontal",
        justify: choosable ? "fill" : "end",
        align: "center",
      },
      choosable &&
        ui.stack(
          { key: "sources", direction: "horizontal", gap: "tight", align: "center", wrap: true },
          ui.button({
            name: "library-search-sources",
            title: "Sources",
            symbol: "filter",
            tooltip: "Choose which sources to search",
            onActivate: () =>
              this.#app.nav.present(
                new SourcePicker(
                  this.#app,
                  () => this.#sources,
                  (type) => this.#toggleSource(type),
                ),
              ),
          }),
          selected.length > 0 &&
            ui.chips({
              name: "search-sources",
              label: "Sources to search",
              items: selected.map(({ type, name, icon }) => ({
                id: type,
                title: name,
                icon,
                selected: true,
                removable: true,
              })),
              onRemove: (type) => this.#toggleSource(type),
            }),
          selected.length > 1 &&
            ui.button({
              name: "search-clear-sources",
              title: "Clear All",
              style: "link",
              onActivate: () => this.#clearSources(),
            }),
        ),
      ui.button({
        name: "library-search-diagnostics",
        title: "Show Search Diagnostics",
        style: "flat",
        selected: this.#diagnostics,
        tooltip: "Show how the search was read and why each result ranks where it does",
        onActivate: () => {
          this.#diagnostics = !this.#diagnostics;
          // Results found without them carry no explanation.
          if (this.#diagnostics && this.#shown) void this.#search(this.#shown.imagesOnly);
          this.changed();
        },
      }),
    );
  }

  /** Says why results may miss items that use other words, and what to do about it. */
  #readinessCard(): Children {
    const state = this.#readiness;
    if (!state || state.status === "ready") return null;
    const starting = state.status === "spawning" || state.status === "loading-model";
    if (starting) {
      return ui.statusCard(
        {
          name: "search-readiness",
          kind: "working",
          title: "Search is still starting",
          message: "For now it only finds items that contain your exact words.",
        },
        typeof state.progress === "number" && ui.progress({ value: state.progress }),
      );
    }
    const failed = state.status === "failed";
    return ui.statusCard({
      name: "search-readiness",
      kind: failed ? "attention" : "info",
      title: "Search only finds your exact words",
      message: failed
        ? "Finding items by meaning could not start. Restarting Omnesis usually fixes this."
        : "Choose a search model to also find items by meaning.",
      ...(state.reason
        ? {
            detailsTitle: "Technical details",
            expanded: this.#readinessOpen,
            onToggle: (open: boolean) => {
              this.#readinessOpen = open;
              this.changed();
            },
            details: ui.text({ style: "mono", selectable: true, text: state.reason }),
          }
        : {}),
      actions:
        !failed &&
        ui.button({
          name: "search-choose-model",
          title: "Choose a Model",
          onActivate: () => showSettings(this.#app, "ai"),
        }),
    });
  }

  #content(): Children {
    if (this.#failure) {
      return ui.statusCard({
        name: "library-search-error",
        kind: "failed",
        title: this.#failure,
        actions: ui.button({
          name: "search-retry",
          title: "Try Again",
          onActivate: () => void this.#search(),
        }),
      });
    }
    // The results of the search before stay while the next one runs.
    if (this.#shown) return this.#results(this.#shown);
    if (this.#searching) return ui.skeleton({ key: "searching", shape: "rows", count: 6 });
    return this.#start();
  }

  #start(): Children {
    const first = firstSource(
      this.#app,
      "Choose a source to make it searchable. Your originals stay where they are.",
    );
    if (first) {
      return ui.empty(
        {
          key: "no-sources",
          name: "search-no-sources",
          title: "Search your mail, notes and files",
          message: first.message,
          symbol: "search",
        },
        first.action,
      );
    }
    return [
      ui.stack(
        { key: "start", gap: "tight" },
        ui.text({ style: "title", text: "Find something in your data" }),
        ui.text({
          tone: "secondary",
          text: "Start with a few words, a person or a date. Use filters to narrow the results.",
        }),
      ),
      ui.stack(
        { name: "search-suggestions", direction: "horizontal", gap: "tight", wrap: true },
        suggestions.map(({ label, query }) =>
          ui.button({
            name: `search-suggestion-${query}`,
            title: label,
            tooltip: query,
            onActivate: () => this.#try(query),
          }),
        ),
      ),
      ui.divider({ key: "rule" }),
      this.#syntax(),
    ];
  }

  #syntax(): UiNode {
    return ui.group(
      { key: "syntax" },
      ui.expander(
        {
          name: "search-guide-toggle",
          title: "Search filters and syntax",
          expanded: this.#guide,
          onToggle: (open) => {
            this.#guide = open;
            this.changed();
          },
        },
        this.#guide &&
          topics(this.#app.library.sources?.[0]).map((topic) =>
            ui.stack(
              { key: topic.title, gap: "tight" },
              ui.text({ style: "heading", text: topic.title }),
              ui.text({ tone: "secondary", text: topic.detail }),
              ui.chips({
                name: `search-examples-${topic.title.toLowerCase().replaceAll(" ", "-")}`,
                label: `Examples: ${topic.title}`,
                items: topic.examples.map((example) => ({ id: example, title: example })),
                onSelect: (query) => this.#try(query),
              }),
            ),
          ),
        this.#guide && ui.text({ key: "note", tone: "secondary", text: syntaxNote }),
      ),
    );
  }

  #results(shown: Shown): Children {
    const results = shown.answer.results.filter((result) =>
      this.#app.library.hasDocument(result.documentId),
    );
    const notices = (shown.answer.notices ?? []).filter((notice) => notice.level === "error");
    if (results.length === 0) {
      const filtered = this.#sources.size > 0;
      return [
        ui.empty(
          {
            key: "nothing",
            name: "search-nothing",
            title: !shown.query
              ? "Nothing in these sources yet"
              : this.#onlyPictures(shown)
                ? `Only pictures match “${shown.query}”`
                : `No results for “${shown.query}”`,
            message: this.#nothingAdvice(shown, filtered),
            symbol: "search",
          },
          filtered &&
            shown.query !== "" &&
            ui.button({
              name: "search-every-source",
              title: "Search Every Source",
              onActivate: () => this.#clearSources(),
            }),
        ),
        this.#pictureMatches(shown),
        notices.length > 0 && this.#syntax(),
        this.#explained(shown),
      ];
    }
    return [
      this.#pictureMatches(shown),
      this.#explained(shown),
      ui.text({
        key: "count",
        name: "search-count",
        style: "caption",
        tone: "secondary",
        text: shown.complete
          ? this.#countLabel(results.length)
          : `First ${this.#countLabel(results.length)}`,
      }),
      ui.group(
        {
          key: "results",
          name: "search-results",
          busy: this.#searching !== undefined && !this.#more,
        },
        results.map((result) => this.#result(result, shown.query)),
      ),
      this.#more && ui.skeleton({ key: "more", shape: "rows", count: 3 }),
      this.#moreFailed &&
        failureCard("search-more-failed", "More results could not be loaded.", {
          name: "search-more-retry",
          again: () => void this.#loadMore(),
        }),
    ];
  }

  /** Whether pictures match where no words do. */
  #onlyPictures({ answer, imagesOnly }: Shown): boolean {
    return this.#app.library.imageUnderstanding && !imagesOnly && (answer.imageMatches ?? 0) > 0;
  }

  /** Pictures the top of the list leaves out, and the way to see only those. */
  #pictureMatches({ answer, imagesOnly }: Shown): Children {
    if (!this.#app.library.imageUnderstanding) return null;
    const count = answer.imageMatches ?? 0;
    const top = answer.results.slice(0, TOP).filter((result) => result.imageMatch).length;
    if (!imagesOnly && count <= top) return null;
    const matches =
      count === 1 ? "1 picture matches" : `${this.#app.formats.number(count)} pictures match`;
    return ui.group(
      { key: "pictures" },
      ui.row({
        name: "search-pictures",
        title: imagesOnly ? "Showing only pictures" : matches,
        icon: { symbol: "image" },
        trailing: ui.button({
          name: "search-pictures-toggle",
          title: imagesOnly ? "Show All Results" : "Show Only Pictures",
          disabled: this.#searching !== undefined,
          onActivate: () => void this.#search(!imagesOnly),
        }),
      }),
    );
  }

  #nothingAdvice(shown: Shown, filtered: boolean): string {
    const ownerUnknown = shown.answer.notices?.some(
      ({ filter, level, token }) =>
        filter === "person" && level === "error" && /:me$/i.test(token ?? ""),
    );
    if (ownerUnknown) {
      return "Omnesis doesn’t know which person is you yet. Tell it in People.";
    }
    return filtered
      ? "Try fewer words, or search every source."
      : "Try fewer or different words, or a person’s name.";
  }

  #result(result: SearchAnswer["results"][number], query: string): UiNode {
    const { name, icon } = sourceIdentity(this.#app, result.sourceId);
    const { preview } = result;
    const understands = this.#app.library.imageUnderstanding;
    const snippet =
      understands && repeatsTitle(result) ? [] : snippetSpans(result.chunkText ?? "", query);
    const scores = this.#diagnostics ? scoreLine(result.scoreBreakdown) : "";
    const date = friendlyDate(this.#app.formats, result.sourceCreatedAt);
    const subtitle: Span[] = [
      ...(snippet.length > 0 ? [...snippet, { text: "\n" }] : []),
      { text: [name, date, result.author].filter(Boolean).join(" · "), tone: "tertiary" },
      ...(scores ? [{ text: `\n${scores}`, tone: "tertiary" as const }] : []),
    ];
    return ui.row({
      name: `search-document-${result.documentId}`,
      title: itemTitle(result.title),
      subtitleSpans: subtitle,
      maxLines: scores ? 5 : 4,
      icon,
      ...(understands && result.imageMatch ? { badge: "Matched by image" } : {}),
      onActivate: () => openDocument(this.#app, result.documentId, result),
      trailing: understands
        ? this.#pictures.thumbnail(preview, result.title, result.imageMatch ? 84 : 64)
        : this.#pictures.whole(preview, `Preview of ${result.title || "this item"}`, 64),
    });
  }

  #explained({ answer }: Shown): Children {
    return (
      this.#diagnostics &&
      searchDiagnostics(answer, answer.results.length, {
        formats: this.#app.formats,
        timeZone: this.#app.hello.timeZone,
      })
    );
  }
}
