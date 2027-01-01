// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  boolean,
  integer,
  list,
  number,
  oneOf,
  optional,
  required,
  string,
  type FieldType,
  type Fields,
} from "./schema.js";
import {
  alertAction,
  alignment,
  attachment,
  bar,
  block,
  chip,
  thumbnail,
  column,
  dataRow,
  diffLine,
  fact,
  icon,
  menuItem,
  option,
  rowChoice,
  segment,
  span,
  status,
  statusKind,
  step,
  symbolName,
  tabItem,
  textTone,
} from "./shapes.js";

export interface NodeDefinition {
  /** What the node means. Each application chooses the native control that says the same thing. */
  readonly doc: string;
  readonly props: Fields;
  /** Event name to the type of its value, or null for an event that carries none. */
  readonly events: { readonly [name: string]: FieldType | null };
  /** Named places for child nodes. `children` is the main one. */
  readonly slots: readonly string[];
  /** The property the user edits directly, together with the event that reports the edit. */
  readonly edits?: { readonly property: string; readonly event: string };
}

const node = <const D extends NodeDefinition>(definition: D): D => definition;

/**
 * Destructive is for the step that removes something for good. Removal is for the way there from an ordinary page: a
 * normal button whose words are in the danger colour.
 */
const buttonStyle = oneOf(
  "ButtonStyle",
  "normal",
  "suggested",
  "destructive",
  "removal",
  "flat",
  "link",
  "pill",
);

/** The vocabulary of every screen. A kind added here must be drawn by every application. */
export const nodes = {
  window: node({
    doc: "The one application window. Setup hides the sidebar.",
    props: {
      title: required(string),
      layout: required(oneOf("WindowLayout", "setup", "library")),
      keepsWorking: optional(
        boolean,
        "Closing the window leaves the application running, though no library is open yet.",
      ),
    },
    events: {},
    slots: ["sidebar", "children", "overlays"],
  }),
  sidebar: node({
    doc: "Primary navigation beside the pages.",
    props: { title: required(string), subtitle: optional(string) },
    events: {},
    slots: ["children", "footer"],
  }),
  navItem: node({
    doc: "One destination in the sidebar.",
    props: {
      title: required(string),
      symbol: required(symbolName),
      selected: optional(boolean),
      count: optional(integer),
      attention: optional(boolean),
    },
    events: { activate: null },
    slots: [],
  }),
  navSection: node({
    doc: "A titled, searchable list in the sidebar.",
    props: {
      title: required(string),
      query: optional(string),
      searchLabel: optional(string, "Present when the section can be searched."),
      busy: optional(boolean),
    },
    events: { search: string, reachEnd: null },
    slots: ["children"],
    edits: { property: "query", event: "search" },
  }),
  conversationItem: node({
    doc: "One conversation in the sidebar.",
    props: {
      title: required(string),
      selected: optional(boolean),
      pinned: optional(boolean),
      unread: optional(boolean, "Holds an answer the owner has not seen."),
      busy: optional(boolean),
      menu: optional(list(menuItem)),
    },
    events: { activate: null, menu: string },
    slots: [],
  }),
  sidebarStatus: node({
    doc: "The state of Omnesis on this computer, shown while it needs the owner's attention.",
    props: { title: required(string), detail: optional(string), status: required(status) },
    events: { activate: null },
    slots: [],
  }),
  tray: node({
    doc: "The status icon in the system tray and its menu.",
    props: {
      tooltip: required(string),
      status: required(status),
      items: required(list(menuItem)),
    },
    events: { activate: null, choose: string },
    slots: [],
  }),

  pageStack: node({
    doc: "Pages pushed on one another. The last child is showing.",
    props: {},
    events: { back: null },
    slots: ["children"],
  }),
  page: node({
    doc: "A titled, scrolling page. A card in its corner lies over the content, at the end of its last line.",
    props: {
      title: required(string),
      subtitle: optional(string),
      icon: optional(icon),
      width: optional(oneOf("PageWidth", "reading", "wide", "full")),
      scrolls: optional(boolean, "False when the content scrolls itself. Default true."),
      hidesTitle: optional(boolean),
      glow: optional(
        boolean,
        "The light of a new conversation, behind the whole page. Every other page is plain.",
      ),
    },
    events: { reachEnd: null },
    slots: ["actions", "banner", "children", "corner", "footer"],
  }),
  dialog: node({
    doc: "A short task over the window.",
    props: {
      title: required(string),
      subtitle: optional(string),
      size: optional(oneOf("DialogSize", "small", "medium", "large")),
    },
    events: { close: null },
    slots: ["children", "actions"],
  }),
  alert: node({
    doc: "A question that must be answered before going on.",
    props: {
      title: required(string),
      message: optional(string),
      actions: required(list(alertAction)),
    },
    events: { choose: string },
    slots: ["children"],
  }),

  group: node({
    doc: "Related rows under one heading. The description stands below them.",
    props: {
      title: optional(string),
      description: optional(string),
      busy: optional(boolean),
    },
    events: {},
    slots: ["children", "actions"],
  }),
  stack: node({
    doc: "Children one after another.",
    props: {
      direction: optional(oneOf("Direction", "vertical", "horizontal")),
      gap: optional(oneOf("Gap", "none", "tight", "normal", "loose")),
      align: optional(alignment, "Placement across the stack."),
      justify: optional(
        alignment,
        "Placement along the stack. Fill, when named on a horizontal stack, puts the last child at the far end and leaves the free space before it.",
      ),
      wrap: optional(boolean),
    },
    events: {},
    slots: ["children"],
  }),
  split: node({
    doc: "Two panes side by side that stack when the window is narrow. Alone, the first takes it all.",
    props: {
      ratio: optional(number, "Share of the width the first pane takes."),
      secondaryTitle: optional(
        string,
        "Present when the second pane leaves a narrow window and opens over the first under this title, which shows only there. The window then shows a button with it, and one to close the pane.",
      ),
      secondaryOpen: optional(boolean, "Whether it is open there. No effect in a wide window."),
    },
    events: { toggle: boolean },
    slots: ["children", "secondary"],
    edits: { property: "secondaryOpen", event: "toggle" },
  }),
  grid: node({
    doc: "Equal tiles in as many columns as fit.",
    props: { minTileWidth: required(number), maxColumns: optional(integer) },
    events: {},
    slots: ["children"],
  }),
  tile: node({
    doc: "A choice or an item in a grid.",
    props: {
      title: required(string),
      detail: optional(string),
      icon: optional(icon),
      status: optional(status),
      badge: optional(string),
      selected: optional(boolean),
      disabled: optional(boolean),
      busy: optional(boolean),
      square: optional(boolean),
      menu: optional(list(menuItem)),
    },
    events: { activate: null, menu: string },
    slots: ["children"],
  }),
  card: node({
    doc: "A surface that sets its content apart.",
    props: {
      tone: optional(textTone),
      padded: optional(boolean),
      selected: optional(boolean, "The one of its kind the owner came for."),
    },
    events: { activate: null },
    slots: ["children"],
  }),
  divider: node({ doc: "A thin separator.", props: {}, events: {}, slots: [] }),
  tabs: node({
    doc: "Switches between views of the same subject.",
    props: {
      items: required(list(tabItem)),
      selected: required(string),
      style: optional(
        oneOf("TabStyle", "tabs", "segments", "places"),
        "Places are the parts of a whole area, such as the settings: a large icon over each title, and a line below them all.",
      ),
    },
    events: { select: string },
    slots: [],
    edits: { property: "selected", event: "select" },
  }),

  row: node({
    doc: "One item of a group. It is a button when it has an activate handler. Its children stand below its words.",
    props: {
      title: required(string),
      subtitle: optional(string),
      subtitleSpans: optional(list(span), "Replaces subtitle."),
      property: optional(
        boolean,
        "The row states a fact about something: draw the title as a small secondary label, and the subtitle under it in normal size and colour.",
      ),
      icon: optional(icon),
      value: optional(string),
      status: optional(status),
      statusLeads: optional(
        boolean,
        "Draw the sign of the status before the title, where the icon goes, so the signs of a list stand in one column. Its label stays at the end of the row.",
      ),
      badge: optional(string),
      disabled: optional(boolean),
      busy: optional(boolean),
      selected: optional(boolean),
      destructive: optional(boolean),
      external: optional(boolean, "Opens outside the application."),
      expanded: optional(
        boolean,
        "Present when activating the row unfolds more of it in place, instead of leading elsewhere.",
      ),
      maxLines: optional(integer, "Limit for the subtitle."),
      progress: optional(number, "From 0 to 1: a thin bar under the subtitle."),
      menu: optional(list(menuItem)),
    },
    events: { activate: null, menu: string, link: string },
    slots: ["children", "trailing"],
  }),
  expander: node({
    doc: "A row that shows or hides the rows it contains.",
    props: {
      title: required(string),
      subtitle: optional(string),
      icon: optional(icon),
      status: optional(status),
      value: optional(string),
      expanded: required(boolean),
      checked: optional(
        boolean,
        "Present when the item can be chosen together with others: a check box at the very start of the row, before the icon, that does not unfold it.",
      ),
    },
    events: { toggle: boolean, check: boolean },
    slots: ["children", "trailing"],
    edits: { property: "expanded", event: "toggle" },
  }),
  switchRow: node({
    doc: "A setting that is on or off.",
    props: {
      title: required(string),
      subtitle: optional(string),
      icon: optional(icon),
      value: required(boolean),
      disabled: optional(boolean),
      busy: optional(boolean),
    },
    events: { change: boolean },
    slots: [],
    edits: { property: "value", event: "change" },
  }),
  checkRow: node({
    doc: "One of several independent choices.",
    props: {
      title: required(string),
      subtitle: optional(string),
      icon: optional(icon),
      value: required(boolean),
      plain: optional(
        boolean,
        "Only the box and its words, without the surface of a row: for something to agree to beside a button or below a text.",
      ),
      disabled: optional(boolean),
    },
    events: { change: boolean },
    slots: [],
    edits: { property: "value", event: "change" },
  }),
  selectRow: node({
    doc: "A setting with one value out of a list.",
    props: {
      title: required(string),
      subtitle: optional(string),
      icon: optional(icon),
      value: optional(string),
      placeholder: optional(string),
      options: required(list(option)),
      searchable: optional(boolean),
      disabled: optional(boolean),
      busy: optional(boolean),
    },
    events: { change: string },
    slots: [],
    edits: { property: "value", event: "change" },
  }),
  radioGroup: node({
    doc: "One value out of a few that deserve an explanation each.",
    props: {
      label: required(string),
      value: optional(string),
      options: required(list(option)),
      style: optional(
        oneOf("RadioStyle", "rows", "cards", "plain"),
        "Cards stand side by side where there is room, each with a large icon, for a choice that decides what comes next. Plain has no surface, for short choices inside something else.",
      ),
      disabled: optional(boolean),
    },
    events: { change: string },
    slots: [],
    edits: { property: "value", event: "change" },
  }),
  textRow: node({
    doc: "A text field with its label.",
    props: {
      label: required(string),
      value: required(string),
      placeholder: optional(string),
      help: optional(string),
      error: optional(string),
      input: optional(
        oneOf("TextInput", "text", "secret", "number", "email", "url", "date", "time", "multiline"),
      ),
      document: optional(
        boolean,
        "A multiline field that holds a whole text written in Markdown: monospaced, and tall enough to work in.",
      ),
      bare: optional(
        boolean,
        "The card around a multiline field is its frame: the label is only spoken, and the card shows the keyboard.",
      ),
      disabled: optional(boolean),
      busy: optional(boolean),
      focus: optional(boolean, "Take the keyboard focus when it appears."),
    },
    events: { change: string, submit: string, blur: null },
    slots: ["trailing"],
    edits: { property: "value", event: "change" },
  }),
  sliderRow: node({
    doc: "A number chosen by dragging.",
    props: {
      title: required(string),
      subtitle: optional(string),
      value: required(number),
      min: required(number),
      max: required(number),
      step: required(number),
      valueLabel: optional(string),
      disabled: optional(boolean),
    },
    events: { change: number, commit: number },
    slots: [],
    edits: { property: "value", event: "change" },
  }),

  text: node({
    doc: "Plain or lightly formatted text.",
    props: {
      text: optional(string),
      spans: optional(list(span), "Replaces text."),
      style: optional(
        oneOf("TextStyle", "display", "title", "heading", "body", "caption", "mono", "figure"),
      ),
      tone: optional(textTone),
      align: optional(alignment),
      maxLines: optional(integer),
      selectable: optional(boolean),
    },
    events: { link: string },
    slots: [],
  }),
  richText: node({
    doc: "A formatted document or answer.",
    props: { blocks: required(list(block)), compact: optional(boolean) },
    events: { link: string },
    slots: [],
  }),
  image: node({
    doc: "A picture.",
    props: {
      asset: optional(string, "Absent while the picture loads."),
      description: required(string),
      aspectRatio: optional(number),
      maxHeight: optional(number),
      rounded: optional(boolean),
    },
    events: { activate: null },
    slots: [],
  }),
  icon: node({
    doc: "A logo or symbol on its own.",
    props: { icon: required(icon), size: optional(number), description: optional(string) },
    events: {},
    slots: [],
  }),
  badge: node({
    doc: "A short label on an item.",
    props: {
      text: required(string),
      tone: optional(textTone),
      icon: optional(icon),
      status: optional(
        statusKind,
        "The text names this state: draw the capsule, sign and colours that a row has for it. Replaces tone and icon.",
      ),
    },
    events: {},
    slots: [],
  }),
  button: node({
    doc: "A command.",
    props: {
      title: required(string, "Also the accessible name when only the symbol shows."),
      symbol: optional(symbolName),
      icon: optional(icon),
      style: optional(buttonStyle),
      iconOnly: optional(boolean),
      selected: optional(boolean),
      disabled: optional(boolean),
      busy: optional(boolean),
      tooltip: optional(string),
      isDefault: optional(boolean, "Activated by the Enter key."),
    },
    events: { activate: null },
    slots: [],
  }),
  menuButton: node({
    doc: "A button that opens a menu.",
    props: {
      title: required(string),
      symbol: optional(symbolName),
      icon: optional(icon),
      style: optional(buttonStyle),
      iconOnly: optional(boolean),
      disabled: optional(boolean),
      busy: optional(boolean),
      items: required(list(menuItem)),
    },
    events: { choose: string },
    slots: [],
  }),
  searchField: node({
    doc: "A search box.",
    props: {
      value: required(string),
      placeholder: required(string),
      busy: optional(boolean),
      focus: optional(boolean),
      compact: optional(boolean, "No wider than a name or two, so that a command fits beside it."),
    },
    events: { change: string, submit: string },
    slots: ["trailing"],
    edits: { property: "value", event: "change" },
  }),
  chips: node({
    doc: "Filters or suggestions. A removable chip has a close button.",
    props: { items: required(list(chip)), label: required(string) },
    events: { select: string, remove: string },
    slots: ["trailing"],
  }),
  thumbnails: node({
    doc: "Small pictures of files side by side, each above its name, on as many lines as they need.",
    props: { items: required(list(thumbnail)), label: required(string) },
    events: { select: string },
    slots: [],
  }),

  statusCard: node({
    doc: "What is happening or went wrong, and what the owner can do about it.",
    props: {
      kind: required(statusKind),
      symbol: optional(
        symbolName,
        "Drawn in the accent colour in place of the sign of the kind, for a card that offers or asks something rather than warning.",
      ),
      icon: optional(
        icon,
        "What the card is about, such as a source, in place of the sign of the kind.",
      ),
      title: required(string),
      message: optional(string),
      detailsTitle: optional(string),
      expanded: optional(boolean, "Whether the details slot shows."),
      reveal: optional(
        boolean,
        "Whether the page scrolls to the card once it appears, because it answers what the owner just did further down.",
      ),
    },
    events: { toggle: boolean, close: null },
    slots: ["children", "details", "actions"],
    edits: { property: "expanded", event: "toggle" },
  }),
  progress: node({
    doc: "Work under way.",
    props: {
      label: optional(string),
      detail: optional(string),
      value: optional(number, "From 0 to 1; absent when the end is not known."),
    },
    events: {},
    slots: [],
  }),
  steps: node({
    doc: "The stages of a longer task.",
    props: {
      items: required(list(step)),
      title: optional(string, "Shown above them on the same surface."),
      plan: optional(
        boolean,
        "What the assistant means to do: small on a quiet surface, and struck out once done.",
      ),
    },
    events: {},
    slots: [],
  }),
  skeleton: node({
    doc: "The outline of content that is loading.",
    props: {
      shape: required(
        oneOf("SkeletonShape", "rows", "tiles", "text", "conversation", "chart", "image"),
      ),
      count: optional(integer),
    },
    events: {},
    slots: [],
  }),
  empty: node({
    doc: "Explains why there is nothing here and what to do next.",
    props: { title: required(string), message: optional(string), symbol: optional(symbolName) },
    events: {},
    slots: ["children"],
  }),
  code: node({
    doc: "Text to copy exactly.",
    props: {
      text: required(string),
      label: optional(string),
      copyable: optional(boolean),
      copyTitle: optional(
        string,
        "Words for the copy button, where copying is the step to take. Otherwise it is a small sign.",
      ),
      wrap: optional(boolean),
      compare: optional(
        boolean,
        "The owner reads it next to another screen: large monospaced characters with wide spacing, in the middle of the width. A copy button only when copyable is true.",
      ),
    },
    events: { copy: null },
    slots: [],
  }),
  qr: node({
    doc: "A QR code, drawn dark on light in either theme.",
    props: {
      modules: required(list(string), "One string of 0 and 1 for each line."),
      description: required(string),
    },
    events: {},
    slots: [],
  }),

  facts: node({
    doc: "Short facts about one thing: a name and a value on each line, without the weight of rows. It stands inside a card.",
    props: { items: required(list(fact)) },
    events: {},
    slots: [],
  }),
  table: node({
    doc: "Records with several comparable values.",
    props: {
      label: required(string),
      columns: required(list(column)),
      rows: required(list(dataRow)),
      sortColumn: optional(string),
      sortDescending: optional(boolean),
    },
    events: {
      activate: string,
      sort: string,
      menu: rowChoice,
      link: rowChoice,
      reachEnd: null,
    },
    slots: [],
  }),
  timeline: node({
    doc: "Events in order. Children are timelineItem nodes.",
    props: { label: required(string) },
    events: {},
    slots: ["children"],
  }),
  timelineItem: node({
    doc: "One event. Its actions follow the title directly.",
    props: {
      title: required(string),
      subtitle: optional(string),
      time: optional(string),
      group: optional(string, "Heading shown when it differs from the item before."),
      icon: optional(icon),
      status: optional(status),
      inside: optional(
        boolean,
        "It happened on the owner's own computers. Such items in a row share one shaded band, and the headings where it starts and ends are lines across the page.",
      ),
      expanded: optional(boolean, "Present when the children can be hidden."),
    },
    events: { activate: null, toggle: boolean },
    slots: ["children", "actions"],
    edits: { property: "expanded", event: "toggle" },
  }),
  trail: node({
    doc: "Items from the owner's sources in the order they happened. Each stands beside the icon of its source, on one line that runs through all of them: beside an item the line has the colour of that item's icon, and blends into the colour of the next one before reaching it. Children are trailItem nodes.",
    props: { label: required(string) },
    events: {},
    slots: ["children"],
  }),
  trailItem: node({
    doc: "One item of a trail. Its actions follow the title directly.",
    props: {
      title: required(string),
      kind: optional(symbolName, "What sort of item it is, before the title."),
      subtitle: optional(string),
      group: optional(string, "The day, shown on the line when it differs from the item before."),
      icon: required(icon, "The source. Its color is the colour of the line."),
    },
    events: { activate: null },
    slots: ["children", "actions"],
  }),
  remark: node({
    doc: "The assistant's own words about an item, marked with its star.",
    props: { text: required(string), spans: optional(list(span), "Replaces text.") },
    events: { link: string },
    slots: [],
  }),
  quotation: node({
    doc: "Words taken from an item, with who wrote them.",
    props: {
      text: required(string),
      spans: optional(list(span), "Replaces text."),
      author: optional(string),
      authorColor: optional(string, "Tells the authors of one trail apart, as #RRGGBB."),
      authorDarkColor: optional(string, "Replaces authorColor on a dark surface."),
      own: optional(boolean, "The owner wrote it."),
      spoken: optional(boolean, "Said in a conversation: drawn as a chat bubble."),
      note: optional(string, "Why the assistant quoted it, drawn as a remark."),
      noteSpans: optional(list(span), "Replaces note."),
    },
    events: { link: string },
    slots: [],
  }),
  diff: node({
    doc: "The difference between two texts.",
    props: { lines: required(list(diffLine)), label: required(string) },
    events: {},
    slots: [],
  }),
  meter: node({
    doc: "Parts of a whole.",
    props: {
      label: required(string),
      total: required(number),
      totalLabel: optional(string),
      segments: required(list(segment)),
      legend: optional(boolean),
    },
    events: { select: string },
    slots: [],
  }),
  histogram: node({
    doc: "Amounts along a scale.",
    props: { label: required(string), bars: required(list(bar)), height: optional(number) },
    events: {},
    slots: [],
  }),

  landing: node({
    doc: "The start of something: the product mark, a title and what comes next, in the middle of the page. Taller content scrolls.",
    props: {
      title: required(string),
      message: optional(string),
      align: optional(
        alignment,
        "Only start differs: the mark, title, message and caption then begin at the left edge of the column that holds the children, which itself stays in the middle of the page.",
      ),
      quiet: optional(
        boolean,
        "Draws a smaller mark in the colour of the text. The large blue one belongs to a new conversation.",
      ),
    },
    events: {},
    slots: ["caption", "children"],
  }),
  transcript: node({
    doc: "A conversation that stays at its end while it grows, unless the reader scrolled away.",
    props: {
      conversation: required(string, "A new value opens it again, at its end."),
      atAnswer: optional(
        boolean,
        "Opens with the start of its last answer at the top of the view, because that is still to be read.",
      ),
    },
    events: { reachStart: null },
    slots: ["children"],
  }),
  userMessage: node({
    doc: "What the owner wrote.",
    props: {
      text: required(string),
      attachments: optional(list(attachment)),
      time: optional(string),
      pending: optional(boolean),
      menu: optional(list(menuItem)),
    },
    events: { menu: string, attachment: string },
    slots: [],
  }),
  answer: node({
    doc: "One answer. While it is written its children grow at the end, a paragraph or list each.",
    props: {
      blocks: required(list(block)),
      streaming: optional(boolean),
      thinking: optional(
        boolean,
        "Show the waiting mark after the answer when no other activity is visible.",
      ),
    },
    events: { link: string },
    slots: ["activity", "children", "sources", "actions"],
  }),
  toolActivity: node({
    doc: "One thing the assistant did while answering.",
    props: {
      kind: optional(
        oneOf("ActivityKind", "look", "thought", "citing", "step", "researcher"),
        "look: passes by while it works, beside a line in the accent colour, with what it found sliding through below. thought: what it is thinking, its detail on lines of its own. citing: a small capsule with the moving mark. step: stays in the answer, on a quiet surface; a failed one is a warning in one line. researcher: one of several working at once, with the sources it reached. Absent: a line of a record.",
      ),
      title: required(string),
      detail: optional(string),
      icon: optional(icon),
      scope: optional(icon, "The one source it is limited to, before the detail."),
      current: optional(string, "One line of what it found. A new one slides over the last."),
      currentIcon: optional(icon),
      sources: optional(list(icon), "The sources it reached, overlapping."),
      state: required(oneOf("ActivityState", "running", "done", "failed")),
      fading: optional(boolean, "About to disappear."),
      expanded: optional(boolean, "Present when the children can be hidden."),
    },
    events: { toggle: boolean },
    slots: ["children"],
    edits: { property: "expanded", event: "toggle" },
  }),
  composer: node({
    doc: "Where a message is written.",
    props: {
      value: required(string),
      placeholder: required(string),
      attachments: optional(list(attachment)),
      canAttach: optional(boolean),
      canRecord: optional(boolean),
      recording: optional(boolean),
      transcribing: optional(boolean),
      sending: optional(boolean, "An answer is under way and can be stopped."),
      followUps: optional(
        boolean,
        "What is written while an answer is under way can be sent too, to wait for its end.",
      ),
      disabled: optional(boolean),
      focus: optional(
        number,
        "Take the keyboard focus when it appears, and again each time this number changes.",
      ),
    },
    events: {
      change: string,
      submit: string,
      stop: null,
      attach: null,
      files: list(string),
      removeAttachment: string,
      record: null,
    },
    slots: ["options"],
    edits: { property: "value", event: "change" },
  }),
} as const satisfies { readonly [kind: string]: NodeDefinition };

export type Nodes = typeof nodes;
export type NodeKind = keyof Nodes;
