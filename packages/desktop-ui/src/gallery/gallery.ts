// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { symbolName } from "../protocol/shapes.js";
import { ui, type Children, type UiNode } from "../runtime/element.js";
import type { Block, SymbolName } from "../protocol/shapes.js";
import type { UiRuntime } from "../runtime/runtime.js";

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="12" fill="#4f7fd9"/><path d="M10 16h12M16 10v12" stroke="#fff" stroke-width="3"/></svg>`;
const PICTURE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360" fill="#23314d"/><rect x="60" y="70" width="520" height="220" rx="12" fill="#eef2fa"/></svg>`;

const blocks: readonly Block[] = [
  { kind: "heading", level: 2, spans: [{ text: "Marathon plan" }] },
  {
    kind: "paragraph",
    spans: [
      { text: "Entries close on " },
      { text: "12 March", bold: true },
      { text: ", and the " },
      { text: "start time", italic: true },
      { text: " moved. The old one was " },
      { text: "09:00", strike: true },
      { text: "; read the " },
      { text: "race notes", link: "document:race", tooltip: "Race notes" },
      { text: " for " },
      { text: "changes", highlight: true },
      { text: "." },
      { text: "1", link: "source:1", citation: true, tooltip: "Race office, 4 March" },
    ],
  },
  { kind: "bullet", level: 1, spans: [{ text: "Collect the number" }] },
  { kind: "bullet", level: 2, spans: [{ text: "Bring identification" }] },
  { kind: "numbered", level: 1, number: 1, spans: [{ text: "Warm up" }] },
  { kind: "task", level: 1, checked: true, spans: [{ text: "Pay the entry fee" }] },
  { kind: "quote", spans: [{ text: "Doors open at seven.", tone: "secondary" }] },
  { kind: "code", language: "sh", spans: [{ text: "echo ready", code: true }] },
  { kind: "rule" },
  {
    kind: "table",
    rows: [
      { cells: [[{ text: "Week" }], [{ text: "Distance" }]] },
      { cells: [[{ text: "1" }], [{ text: "24 km" }]] },
      { cells: [[{ text: "2" }], [{ text: "28 km" }]] },
    ],
  },
];

const pages = ["controls", "content", "status", "data", "conversation"] as const;
type PageName = (typeof pages)[number];
const symbols: { readonly [P in PageName]: SymbolName } = {
  controls: "settings",
  content: "document",
  status: "info",
  data: "database",
  conversation: "chat",
};

/**
 * Every node kind with every property, event and slot, on pages an application developer can try.
 * It needs no library, so a renderer can be built and photographed on its own.
 */
export class Gallery {
  readonly #runtime: UiRuntime;
  readonly #values = new Map<string, unknown>();
  #page: PageName = "controls";
  #pushed = false;
  #overlay: "dialog" | "alert" | undefined;
  #last = "nothing yet";
  readonly #logo: string;
  readonly #picture: string;

  constructor(runtime: UiRuntime) {
    this.#runtime = runtime;
    this.#logo = runtime.asset("image/svg+xml", LOGO, "gallery-logo");
    this.#picture = runtime.asset("image/svg+xml", PICTURE, "gallery-picture");
  }

  start(): void {
    this.#runtime.start();
  }

  close(): Promise<void> {
    this.#runtime.close();
    return Promise.resolve();
  }

  /** Shows a page, for a test that visits all of them. */
  open(page: PageName | "pushed" | "dialog" | "alert" | "setup"): void {
    this.#overlay = page === "dialog" || page === "alert" ? page : undefined;
    this.#pushed = page === "pushed";
    this.#values.set("setup", page === "setup");
    if ((pages as readonly string[]).includes(page)) this.#page = page as PageName;
    this.#runtime.invalidate();
  }

  render(): UiNode {
    const setup = this.#value("setup", false);
    return ui.window(
      {
        title: "Omnesis Gallery",
        layout: setup ? "setup" : "library",
        keepsWorking: setup,
        sidebar: !setup && this.#sidebar(),
        overlays: [this.#tray(), this.#dialog()],
      },
      ui.pageStack(
        { onBack: () => this.#set(() => (this.#pushed = false)) },
        ui.page(
          {
            key: this.#page,
            name: `gallery-${this.#page}`,
            title: this.#page[0]!.toUpperCase() + this.#page.slice(1),
            subtitle: `Last event: ${this.#last}`,
            icon: { symbol: symbols[this.#page] },
            width: this.#page === "data" ? "wide" : "reading",
            scrolls: this.#page !== "conversation",
            hidesTitle: this.#page === "conversation",
            glow: this.#page === "status",
            onReachEnd: this.#log("page reachEnd"),
            actions: [
              ui.button({
                name: "gallery-open-page",
                title: "Open a page",
                symbol: "chevronRight",
                iconOnly: true,
                onActivate: () => this.open("pushed"),
              }),
              ui.button({
                name: "gallery-open-dialog",
                title: "Dialog",
                onActivate: () => this.open("dialog"),
              }),
              ui.button({
                name: "gallery-open-alert",
                title: "Alert",
                onActivate: () => this.open("alert"),
              }),
            ],
            banner: ui.statusCard({
              name: "gallery-strip",
              kind: "attention",
              title: "A strip above the page",
              onClose: this.#log("strip close"),
            }),
            corner: ui.statusCard({
              name: "gallery-corner",
              kind: "info",
              title: "A card in the corner",
              message: "It lies over the page.",
              onClose: this.#log("corner close"),
              actions: ui.button({
                name: "gallery-corner-action",
                title: "Review",
                style: "suggested",
                onActivate: this.#log("corner action"),
              }),
            }),
            footer: this.#page === "conversation" && this.#composer(),
          },
          this.#body(),
        ),
        this.#pushed &&
          ui.page(
            { key: "pushed", name: "gallery-pushed", title: "A pushed page", width: "full" },
            ui.text({ text: "Go back with the header button, Alt+Left or the mouse." }),
          ),
      ),
    );
  }

  #body(): Children {
    switch (this.#page) {
      case "controls":
        return this.#controls();
      case "content":
        return this.#content();
      case "status":
        return this.#status();
      case "data":
        return this.#data();
      case "conversation":
        return this.#conversation();
    }
  }

  #sidebar(): UiNode {
    return ui.sidebar(
      {
        title: "Omnesis",
        subtitle: "Remote library · Study",
        footer: ui.sidebarStatus({
          name: "gallery-status",
          title: "Finish setup",
          detail: "Two steps left",
          status: { kind: "attention", label: "Needs attention" },
          onActivate: this.#log("status activate"),
        }),
      },
      pages.map((page) =>
        ui.navItem({
          key: page,
          name: `gallery-nav-${page}`,
          title: page[0]!.toUpperCase() + page.slice(1),
          symbol: symbols[page],
          selected: page === this.#page,
          ...(page === "data" ? { count: 3, attention: true } : {}),
          onActivate: () => this.open(page),
        }),
      ),
      ui.navSection(
        {
          name: "gallery-conversations",
          title: "Conversations",
          searchLabel: "Search conversations",
          query: this.#value("query", ""),
          busy: false,
          onSearch: this.#edit("query"),
          onReachEnd: this.#log("conversations reachEnd"),
        },
        ["Race day logistics", "Budget for the fourth quarter", "Books to return"].map(
          (title, index) =>
            ui.conversationItem({
              key: title,
              name: `gallery-conversation-${index}`,
              title,
              selected: index === 0,
              pinned: index === 0,
              unread: index === 1,
              busy: index === 2,
              menu: [
                { id: "pin", title: "Pin", symbol: "pin", checked: index === 0 },
                { id: "rename", title: "Rename…", disabled: true },
                {
                  id: "delete",
                  title: "Delete…",
                  symbol: "delete",
                  destructive: true,
                  sectionStart: true,
                },
              ],
              onActivate: this.#log("conversation activate"),
              onMenu: this.#log("conversation menu"),
            }),
        ),
      ),
    );
  }

  #controls(): Children {
    const icon = { asset: this.#logo, darkAsset: this.#logo, symbol: "source" as const };
    const options = [
      {
        value: "a",
        title: "Everything",
        detail: "All sources and documents",
        icon,
        group: "Common",
        badge: "New",
      },
      { value: "b", title: "Chosen sources", detail: "Only the ones you pick", group: "Common" },
      { value: "c", title: "Nothing", group: "Other", disabled: true },
    ];
    return [
      ui.group(
        {
          title: "Rows",
          description: "Related rows under one heading.",
          busy: false,
          actions: ui.button({
            title: "Add",
            symbol: "add",
            style: "flat",
            onActivate: this.#log("add"),
          }),
        },
        ui.row({
          name: "gallery-row",
          title: "A row that opens a page",
          subtitle: "With an icon, a value and a menu",
          icon: { ...icon, background: "#eef2fa", badge: true },
          value: "12 items",
          status: { kind: "ready", label: "Synced" },
          badge: "Beta",
          maxLines: 1,
          menu: [{ id: "remove", title: "Remove", destructive: true }],
          onActivate: this.#log("row activate"),
          onMenu: this.#log("row menu"),
        }),
        ui.row({
          name: "gallery-linked-row",
          title: "A row with links",
          subtitleSpans: [{ text: "From " }, { text: "Maya Reeves", link: "person:1" }],
          icon: { symbol: "person", color: "#4f7fd9", template: true },
          selected: true,
          onLink: this.#log("row link"),
          trailing: ui.button({ title: "Review", onActivate: this.#log("trailing") }),
        }),
        ui.row({
          title: "Collected on",
          subtitle: "Desk and Studio",
          property: true,
        }),
        ui.row({
          title: "Desk",
          subtitle: "Checking files · 3 of 10",
          progress: 0.3,
          icon: { asset: this.#logo, tile: true },
        }),
        ui.row(
          {
            name: "gallery-row-with-files",
            title: "A row with files",
            subtitle: "2 hours ago",
            onActivate: this.#log("row with files"),
          },
          ui.thumbnails({
            name: "gallery-thumbnails",
            label: "Attachments",
            items: [
              { id: "harbour", title: "Harbour at dusk.jpg", asset: this.#logo, symbol: "image" },
              { id: "form", title: "Entry form.pdf", symbol: "document" },
              { id: "rest", title: "3 more attachments", more: "+3" },
            ],
            onSelect: this.#log("thumbnail select"),
          }),
        ),
        ui.row({
          title: "A row that opens in place",
          status: { kind: "attention", label: "Needs you" },
          statusLeads: true,
          expanded: this.#value("rowExpanded", false),
          onActivate: () => this.#edit("rowExpanded")(!this.#value("rowExpanded", false)),
        }),
        ui.row({ title: "Opens a browser", external: true, onActivate: this.#log("external") }),
        ui.row({
          title: "Delete everything",
          destructive: true,
          disabled: true,
          busy: true,
          onActivate: this.#log("delete"),
        }),
        ui.expander(
          {
            name: "gallery-expander",
            title: "More settings",
            subtitle: "Hidden until opened",
            icon: { symbol: "tools" },
            status: { kind: "off" },
            value: "2",
            expanded: this.#value("expanded", true),
            onToggle: this.#edit("expanded"),
            checked: this.#value("chosen", true),
            onCheck: this.#edit("chosen"),
            trailing: ui.badge({ text: "Optional" }),
          },
          ui.row({ title: "Inside" }),
        ),
      ),
      ui.group(
        { title: "Settings" },
        ui.switchRow({
          name: "gallery-switch",
          title: "Collect in the background",
          subtitle: "Keeps going when the window is closed",
          icon: { symbol: "power" },
          value: this.#value("switch", true),
          disabled: false,
          busy: false,
          onChange: this.#edit("switch"),
        }),
        ui.checkRow({
          title: "Agree without a row",
          value: false,
          plain: true,
          onChange: this.#log("plain check"),
        }),
        ui.checkRow({
          name: "gallery-check",
          title: "Include archived items",
          subtitle: "Older than a year",
          icon: { symbol: "backup" },
          value: this.#value("check", false),
          disabled: false,
          onChange: this.#edit("check"),
        }),
        ui.selectRow({
          name: "gallery-select",
          title: "What to share",
          subtitle: "Applies to new connections",
          icon: { symbol: "privacy" },
          value: this.#value("select", "a"),
          placeholder: "Choose",
          options,
          searchable: true,
          disabled: false,
          busy: false,
          onChange: this.#edit("select"),
        }),
        ui.sliderRow({
          name: "gallery-slider",
          title: "Keep for",
          subtitle: "Older items are removed",
          min: 1,
          max: 24,
          step: 1,
          value: this.#value("slider", 6),
          valueLabel: `${this.#value("slider", 6)} months`,
          disabled: false,
          onChange: this.#edit("slider"),
          onCommit: this.#log("slider commit"),
        }),
      ),
      ui.radioGroup({
        style: "cards",
        name: "gallery-radio",
        label: "What to share",
        value: this.#value("radio", "a"),
        options,
        disabled: false,
        onChange: this.#edit("radio"),
      }),
      ui.group(
        { title: "Text" },
        ui.textRow({
          name: "gallery-text",
          label: "Name",
          placeholder: "Your name",
          help: "Shown to your devices",
          input: "text",
          value: this.#value("text", ""),
          focus: true,
          disabled: false,
          busy: false,
          onChange: this.#edit("text"),
          onSubmit: this.#log("text submit"),
          onBlur: this.#log("text blur"),
          trailing: ui.button({ title: "Check", onActivate: this.#log("check") }),
        }),
        ui.textRow({
          label: "Password",
          input: "secret",
          value: this.#value("secret", ""),
          error: "That password is too short.",
          onChange: this.#edit("secret"),
        }),
        ui.textRow({
          label: "Notes",
          input: "multiline",
          value: this.#value("notes", "One\nTwo"),
          onChange: this.#edit("notes"),
        }),
        ui.textRow({
          label: "A text in Markdown",
          input: "multiline",
          document: true,
          value: this.#value("document", "# Sharing\n\n- Share plans."),
          onChange: this.#edit("document"),
        }),
        ui.textRow({
          label: "Date",
          input: "date",
          value: this.#value("date", "2030-03-12"),
          onChange: this.#edit("date"),
        }),
      ),
      ui.stack(
        { direction: "horizontal", gap: "tight", align: "center", justify: "start", wrap: true },
        (["normal", "suggested", "destructive", "removal", "flat", "link", "pill"] as const).map(
          (style) => ui.button({ key: style, title: style, style, onActivate: this.#log(style) }),
        ),
        ui.button({
          title: "Working",
          icon,
          busy: true,
          disabled: true,
          selected: true,
          isDefault: true,
          tooltip: "Something is under way",
          onActivate: this.#log("working"),
        }),
        ui.menuButton({
          name: "gallery-menu",
          title: "More",
          symbol: "more",
          icon: { symbol: "more" },
          style: "flat",
          iconOnly: true,
          disabled: false,
          busy: false,
          items: [
            { id: "one", title: "First" },
            { id: "two", title: "Second", sectionStart: true },
          ],
          onChoose: this.#log("menu"),
        }),
      ),
      ui.searchField({
        compact: true,
        name: "gallery-search",
        value: this.#value("search", ""),
        placeholder: "Search your library",
        busy: false,
        focus: false,
        onChange: this.#edit("search"),
        onSubmit: this.#log("search submit"),
        trailing: ui.button({
          title: "Filters",
          symbol: "filter",
          iconOnly: true,
          onActivate: this.#log("filters"),
        }),
      }),
      ui.chips({
        name: "gallery-chips",
        label: "Filters",
        items: [
          {
            id: "mail",
            title: "Mail",
            icon,
            selected: true,
            removable: true,
            count: 12,
            tooltip: "Only mail",
          },
          { id: "notes", title: "Notes" },
        ],
        onSelect: this.#log("chip select"),
        onRemove: this.#log("chip remove"),
        trailing: ui.button({
          title: "More filters",
          style: "pill",
          onActivate: this.#log("more filters"),
        }),
      }),
      ui.tabs({
        items: [
          { id: "day", title: "Day", icon: { symbol: "calendar" }, count: 4 },
          { id: "week", title: "Week" },
        ],
        selected: this.#value("tab", "day"),
        style: "segments",
        onSelect: this.#edit("tab"),
      }),
      ui.tabs({
        name: "gallery-tabs",
        items: [
          { id: "all", title: "All" },
          { id: "waiting", title: "Waiting", count: 2 },
        ],
        selected: this.#value("tabs", "all"),
        style: "tabs",
        onSelect: this.#edit("tabs"),
      }),
      ui.tabs({
        items: [
          { id: "general", title: "General", icon: { symbol: "settings" } },
          { id: "storage", title: "Storage", icon: { symbol: "storage" } },
        ],
        selected: this.#value("places", "general"),
        style: "places",
        onSelect: this.#edit("places"),
      }),
    ];
  }

  #content(): Children {
    return [
      ...(["display", "title", "heading", "body", "caption", "mono", "figure"] as const).map(
        (style) =>
          ui.text({
            key: style,
            text: `Text as ${style}`,
            style,
            maxLines: 2,
            selectable: true,
            align: "start",
          }),
      ),
      ...(
        ["normal", "secondary", "tertiary", "accent", "success", "warning", "danger"] as const
      ).map((tone) => ui.text({ key: tone, text: `Tone ${tone}`, tone })),
      ui.text({
        name: "gallery-text-link",
        spans: [{ text: "Text with " }, { text: "a link", link: "https://example.com" }],
        onLink: this.#log("text link"),
      }),
      ui.divider({}),
      ui.richText({
        name: "gallery-rich-text",
        blocks,
        compact: false,
        onLink: this.#log("rich link"),
      }),
      ui.image({
        name: "gallery-image",
        asset: this.#picture,
        description: "A page on a desk",
        aspectRatio: 16 / 9,
        maxHeight: 240,
        rounded: true,
        onActivate: this.#log("image"),
      }),
      ui.image({ description: "A picture that is loading", aspectRatio: 16 / 9, maxHeight: 120 }),
      ui.code({
        name: "gallery-code",
        text: "claude mcp add omnesis https://example.com/mcp",
        label: "Command",
        copyable: true,
        wrap: true,
        onCopy: this.#log("copy"),
      }),
      ui.code({ text: "0417 92", compare: true, copyTitle: "Copy Code" }),
      ui.card({}, [
        ui.facts({
          items: [
            { label: "Runs on", value: "Studio desktop", status: "ready" },
            { label: "Last seen", value: "5 minutes ago" },
          ],
        }),
      ]),
      ui.qr({
        description: "A code to scan",
        modules: Array.from({ length: 21 }, (_, y) =>
          Array.from({ length: 21 }, (_, x) =>
            (x * 7 + y * 5 + x * y) % 3 === 0 ? "1" : "0",
          ).join(""),
        ),
      }),
      ui.grid(
        { minTileWidth: 32, maxColumns: 16 },
        symbolName.values.map((symbol) =>
          ui.icon({ key: symbol, icon: { symbol }, size: 20, description: symbol }),
        ),
      ),
    ];
  }

  #status(): Children {
    return [
      this.#value("failure", false) &&
        ui.statusCard({
          name: "gallery-failure",
          kind: "failed",
          title: "The last thing on this page failed",
          reveal: true,
          onClose: () => this.#edit("failure")(false),
        }),
      ...(["ready", "working", "attention", "failed", "paused", "off", "info"] as const).map(
        (kind) =>
          ui.statusCard({
            key: kind,
            kind,
            title: `A ${kind} card`,
            message: "One sentence about it.",
          }),
      ),
      ui.statusCard({ kind: "info", title: "A card with a sign of its own", symbol: "sparkle" }),
      ui.statusCard({
        kind: "attention",
        title: "A card about something",
        icon: { asset: this.#logo, symbol: "source" },
      }),
      ui.card(
        {},
        ui.textRow({
          label: "A note",
          value: "",
          placeholder: "Write something",
          input: "multiline",
          bare: true,
          onChange: this.#log("note"),
        }),
      ),
      ui.statusCard(
        {
          name: "gallery-details",
          kind: "failed",
          title: "The connection was refused",
          message: "Sign in again to keep collecting.",
          detailsTitle: "Details",
          expanded: this.#value("details", false),
          onToggle: this.#edit("details"),
          details: ui.text({ text: "The server answered 401.", style: "mono", selectable: true }),
          actions: ui.button({
            title: "Sign In",
            style: "suggested",
            onActivate: this.#log("sign in"),
          }),
        },
        ui.badge({ text: "Two devices", tone: "warning", icon: { symbol: "devices" } }),
        ui.badge({ text: "Paused", status: "paused" }),
      ),
      ui.progress({ label: "Downloading", detail: "150 MB of 600 MB", value: 0.25 }),
      ui.progress({ label: "Getting ready…" }),
      ui.steps({
        title: "Plan · 1 of 2 done",
        plan: false,
        items: [
          { id: "1", title: "Create your library", state: "done" },
          {
            id: "2",
            title: "Get search ready",
            detail: "Downloading",
            state: "active",
            progress: 0.4,
          },
          { id: "3", title: "Connect a phone", state: "pending" },
          { id: "4", title: "Import a backup", state: "skipped" },
          { id: "5", title: "Check the address", state: "failed" },
        ],
      }),
      ...(["rows", "tiles", "text", "conversation", "chart", "image"] as const).map((shape) =>
        ui.skeleton({ key: shape, shape, count: 3 }),
      ),
      ui.landing(
        {
          title: "Ask about your library",
          message: "Answers name the items they come from.",
          caption: ui.text({ text: "Automatic", style: "caption" }),
          align: "start",
          quiet: true,
        },
        ui.button({ title: "Start", onActivate: this.#log("landing") }),
      ),
      ui.empty(
        { title: "Nothing here yet", message: "Add a source to begin.", symbol: "source" },
        ui.button({
          title: "Add a Source",
          style: "suggested",
          onActivate: this.#log("add source"),
        }),
      ),
      ui.button({
        name: "gallery-fail",
        title: "Fail",
        onActivate: () => this.#edit("failure")(true),
      }),
    ];
  }

  #data(): Children {
    return [
      ui.table({
        name: "gallery-table",
        label: "Sources",
        columns: [
          { id: "name", title: "Source", weight: 2, priority: 0, sortable: true },
          { id: "state", title: "State", weight: 1, priority: 1 },
          { id: "count", title: "Items", align: "end", weight: 0, priority: 2, sortable: true },
        ],
        rows: ["Mail", "Calendar", "Notes"].map((title, index) => ({
          id: title,
          cells: [
            { text: title, detail: "maya@example.com", icon: { asset: this.#logo } },
            {
              status: {
                kind: index === 1 ? "attention" : "ready",
                label: index === 1 ? "Sign in again" : "Synced",
              },
            },
            {
              text: `${(index + 1) * 1200}`,
              tone: "secondary",
              tooltip: "Counted today",
              link: "count",
            },
          ],
          menu: [{ id: "sync", title: "Sync now" }],
          busy: index === 2,
          selected: index === 0,
        })),
        sortColumn: "name",
        sortDescending: false,
        onActivate: this.#log("table activate"),
        onSort: this.#log("table sort"),
        onMenu: this.#log("table menu"),
        onLink: this.#log("table link"),
        onReachEnd: this.#log("table reachEnd"),
      }),
      ui.grid(
        { minTileWidth: 150 },
        ["Mail", "Calendar", "Notes", "Photos"].map((title, index) =>
          ui.tile(
            {
              key: title,
              name: `gallery-tile-${index}`,
              title,
              detail: "Two accounts",
              icon: { asset: this.#logo, badge: true },
              status: { kind: "ready" },
              badge: "Lab",
              selected: index === 0,
              disabled: index === 3,
              busy: index === 2,
              square: true,
              menu: [{ id: "open", title: "Open" }],
              onActivate: this.#log("tile"),
              onMenu: this.#log("tile menu"),
            },
            index === 1 && ui.badge({ text: "3 new", tone: "accent" }),
          ),
        ),
      ),
      ui.split(
        {
          name: "gallery-split",
          ratio: 0.5,
          secondaryTitle: "Details",
          secondaryOpen: this.#value("split", false),
          onToggle: this.#edit("split"),
          secondary: ui.card(
            {
              name: "gallery-card",
              tone: "accent",
              padded: true,
              onActivate: this.#log("card"),
            },
            ui.text({ text: "A card that opens something" }),
          ),
        },
        ui.card({ selected: true }, ui.text({ text: "2.4 TB", style: "figure" })),
      ),
      ui.meter({
        name: "gallery-meter",
        label: "Storage",
        total: 100,
        totalLabel: "100 GB",
        legend: true,
        segments: [
          { id: "docs", label: "Documents", value: 40, valueLabel: "40 GB", color: "#4f7fd9" },
          { id: "files", label: "Files", value: 25, valueLabel: "25 GB", tone: "warning" },
        ],
        onSelect: this.#log("meter"),
      }),
      ui.histogram({
        label: "Items by month",
        height: 120,
        bars: Array.from({ length: 24 }, (_, index) => ({
          value: 20 + ((index * 13) % 40),
          ...(index < 8 ? { removed: 10 } : {}),
          ...(index % 6 === 0 ? { label: `Month ${index + 1}` } : {}),
          tooltip: `${index + 1}`,
        })),
      }),
      ui.timeline(
        { label: "Activity" },
        ui.timelineItem(
          {
            name: "gallery-timeline-item",
            title: "Answer sent",
            subtitle: "To the calendar assistant",
            time: "09:12",
            group: "Today",
            icon: { symbol: "answer" },
            status: { kind: "ready" },
            expanded: this.#value("timeline", true),
            onActivate: this.#log("timeline"),
            onToggle: this.#edit("timeline"),
            actions: ui.button({
              title: "Open in its application",
              symbol: "external",
              iconOnly: true,
              style: "flat",
              onActivate: this.#log("timeline action"),
            }),
          },
          ui.text({ text: "Two sources were used." }),
        ),
        ui.timelineItem({
          title: "Access changed",
          time: "08:40",
          group: "Yesterday",
          inside: true,
        }),
      ),
      ui.trail(
        { label: "Sources" },
        ui.trailItem(
          {
            name: "gallery-trail-item",
            title: "Race weekend",
            subtitle: "09:12",
            group: "Mon · 4 March 2024",
            icon: { asset: this.#logo, color: "#C45A5A" },
            onActivate: this.#log("trail"),
            actions: ui.button({
              title: "Open in its application",
              symbol: "external",
              iconOnly: true,
              style: "flat",
              onActivate: this.#log("trail action"),
            }),
          },
          ui.remark({
            name: "gallery-remark",
            text: "Says when to arrive: https://example.com",
            spans: [
              { text: "Says when to arrive: " },
              { text: "https://example.com", link: "https://example.com" },
            ],
            onLink: this.#log("remark link"),
          }),
          ui.quotation({
            text: "Doors open at seven.",
            author: "Maya Reeves",
            authorColor: "#2A627F",
            authorDarkColor: "#7AAFCB",
            spoken: true,
            note: "Says when to arrive",
          }),
          ui.quotation({ text: "See you there.", author: "You", own: true, spoken: true }),
          ui.quotation({
            name: "gallery-quotation",
            text: "The race starts at nine: https://example.com/race",
            spans: [
              { text: "The race starts at nine: " },
              { text: "https://example.com/race", link: "https://example.com/race" },
            ],
            author: "Race office",
            note: "From https://example.com",
            noteSpans: [
              { text: "From " },
              { text: "https://example.com", link: "https://example.com" },
            ],
            onLink: this.#log("quotation link"),
          }),
        ),
        ui.trailItem({
          title: "Entry list",
          kind: "document",
          subtitle: "10:40",
          group: "Mon · 4 March 2024",
          icon: { symbol: "folder", color: "#4A7FD6" },
        }),
      ),
      ui.diff({
        label: "Policy changes",
        lines: [
          { kind: "same", spans: [{ text: "Share calendar events." }], before: 1, after: 1 },
          { kind: "removed", spans: [{ text: "Share all mail." }], before: 2 },
          {
            kind: "added",
            spans: [{ text: "Share mail " }, { text: "from work", highlight: true }],
            after: 2,
          },
          { kind: "gap", spans: [{ text: "12 lines" }] },
        ],
      }),
    ];
  }

  #conversation(): Children {
    return ui.transcript(
      {
        name: "gallery-transcript",
        conversation: "race",
        atAnswer: true,
        onReachStart: this.#log("transcript reachStart"),
      },
      ui.userMessage({
        name: "gallery-message",
        text: "When does the race start?",
        time: "09:10",
        pending: false,
        attachments: [{ id: "map", title: "map.png", asset: this.#picture }],
        menu: [{ id: "copy", title: "Copy", symbol: "copy" }],
        onMenu: this.#log("message menu"),
        onAttachment: this.#log("attachment"),
      }),
      ui.answer(
        {
          name: "gallery-answer",
          blocks,
          streaming: false,
          onLink: this.#log("answer link"),
          activity: ui.toolActivity(
            {
              name: "gallery-activity",
              kind: "look",
              title: "Searched your library",
              detail: "race start time",
              icon: { symbol: "search" },
              state: "done",
              scope: { asset: this.#logo },
              current: "Race day information",
              currentIcon: { symbol: "document" },
              sources: [{ asset: this.#logo }, { symbol: "mail" }],
              fading: false,
              expanded: this.#value("activity", false),
              onToggle: this.#edit("activity"),
            },
            ui.text({ text: "4 results" }),
          ),
          sources: ui.trail(
            { label: "Sources" },
            ui.trailItem({
              title: "Race office",
              subtitle: "4 March",
              icon: { asset: this.#logo },
            }),
          ),
          actions: ui.button({
            title: "Copy",
            symbol: "copy",
            iconOnly: true,
            style: "flat",
            onActivate: this.#log("copy answer"),
          }),
        },
        ui.chips({
          label: "Follow-ups",
          items: [{ id: "a", title: "Add it to my calendar" }],
          onSelect: this.#log("follow-up"),
        }),
      ),
      ui.userMessage({ text: "Thanks", pending: true }),
      ui.answer({ blocks: [], thinking: true }),
    );
  }

  #composer(): UiNode {
    return ui.composer({
      name: "gallery-composer",
      value: this.#value("composer", ""),
      placeholder: "Ask about your library",
      attachments: [
        { id: "a", title: "entry.pdf", icon: { symbol: "document" }, busy: true },
        { id: "b", title: "big.mov", error: "Too large" },
      ],
      canAttach: true,
      canRecord: true,
      recording: this.#value("recording", false),
      transcribing: false,
      sending: this.#value("sending", false),
      followUps: true,
      disabled: false,
      focus: 1,
      onChange: this.#edit("composer"),
      onSubmit: () => this.#edit("sending")(true),
      onStop: () => this.#edit("sending")(false),
      onAttach: this.#log("composer attach"),
      onFiles: this.#log("composer files"),
      onRemoveAttachment: this.#log("composer remove"),
      onRecord: () => this.#edit("recording")(!this.#value("recording", false)),
      options: ui.menuButton({
        title: "Automatic",
        symbol: "model",
        style: "flat",
        items: [{ id: "auto", title: "Automatic", checked: true }],
        onChoose: this.#log("model"),
      }),
    });
  }

  #tray(): UiNode {
    return ui.tray({
      key: "tray",
      tooltip: "Omnesis is up to date",
      status: { kind: "ready" },
      items: [
        { id: "open", title: "Open Omnesis" },
        { id: "quit", title: "Quit", sectionStart: true },
      ],
      onActivate: this.#log("tray"),
      onChoose: this.#log("tray menu"),
    });
  }

  #dialog(): Children {
    const close = () => this.#set(() => (this.#overlay = undefined));
    if (this.#overlay === "dialog") {
      return ui.dialog(
        {
          name: "gallery-dialog",
          title: "Rename the library",
          subtitle: "Your devices show the new name.",
          size: "small",
          onClose: close,
          actions: ui.button({
            title: "Save",
            style: "suggested",
            isDefault: true,
            onActivate: close,
          }),
        },
        ui.textRow({
          label: "Name",
          value: this.#value("name", "Study"),
          onChange: this.#edit("name"),
        }),
      );
    }
    return (
      this.#overlay === "alert" &&
      ui.alert(
        {
          name: "gallery-alert",
          title: "Delete this conversation?",
          message: "It is deleted from your library on every device.",
          actions: [
            { id: "cancel", title: "Cancel", style: "cancel" },
            { id: "archive", title: "Archive", style: "default", disabled: true },
            { id: "delete", title: "Delete", style: "destructive" },
          ],
          onChoose: close,
        },
        ui.checkRow({
          title: "Also delete its files",
          value: this.#value("files", false),
          onChange: this.#edit("files"),
        }),
      )
    );
  }

  #value<T>(name: string, initial: T): T {
    return (this.#values.get(name) as T | undefined) ?? initial;
  }

  #edit(name: string): (value: unknown) => void {
    return (value) =>
      this.#set(() => {
        this.#values.set(name, value);
        this.#last = `${name} = ${JSON.stringify(value)}`;
      });
  }

  #log(name: string): (value?: unknown) => void {
    return (value) =>
      this.#set(
        () => (this.#last = value === undefined ? name : `${name} ${JSON.stringify(value)}`),
      );
  }

  #set(change: () => void): void {
    change();
    this.#runtime.invalidate();
  }
}
