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
  shape,
  string,
  type ShapeOf,
  type ValueOf,
} from "./schema.js";

/**
 * Symbol names describe what a symbol means. Each application maps every name to its own system
 * icon set, so a new meaning fails to compile until each platform has a glyph for it.
 */
export const symbolName = oneOf(
  "SymbolName",
  "add",
  "alert",
  "answer",
  "ask",
  "assistants",
  "attach",
  "audit",
  "back",
  "backup",
  "browser",
  "calendar",
  "camera",
  "chat",
  "check",
  "checklist",
  "chevronDown",
  "chevronRight",
  "clock",
  "close",
  "cloud",
  "code",
  "collection",
  "compose",
  "computer",
  "connection",
  "copy",
  "database",
  "delete",
  "devices",
  "disconnect",
  "document",
  "download",
  "edit",
  "error",
  "external",
  "eye",
  "eyeOff",
  "filter",
  "folder",
  "globe",
  "history",
  "home",
  "hourglass",
  "image",
  "inbox",
  "info",
  "key",
  "laptop",
  "library",
  "link",
  "location",
  "lock",
  "mail",
  "memory",
  "message",
  "microphone",
  "model",
  "more",
  "move",
  "network",
  "note",
  "notification",
  "off",
  "offline",
  "pause",
  "people",
  "performance",
  "person",
  "phone",
  "pin",
  "play",
  "power",
  "privacy",
  "puzzle",
  "qr",
  "quote",
  "refresh",
  "reset",
  "restore",
  "save",
  "search",
  "send",
  "server",
  "settings",
  "shield",
  "source",
  "sparkle",
  "star",
  "stop",
  "storage",
  "tag",
  "terminal",
  "thumbsDown",
  "thumbsUp",
  "tools",
  "undo",
  "unlock",
  "unpin",
  "update",
  "upload",
  "video",
  "warning",
  "watch",
  "work",
);
export type SymbolName = ValueOf<typeof symbolName>;

export const statusKind = oneOf(
  "StatusKind",
  "ready",
  "working",
  "attention",
  "failed",
  "paused",
  "off",
  "info",
);
export type StatusKind = ValueOf<typeof statusKind>;

export const iconTint = oneOf("IconTint", "accent", "violet", "mint", "rose");
export type IconTint = ValueOf<typeof iconTint>;

export const icon = shape("Icon", {
  symbol: optional(symbolName, "Drawn from the system icon set, and the fallback for an image."),
  asset: optional(string, "Identifier of an image sent as an asset."),
  darkAsset: optional(string, "Replaces asset on a dark surface."),
  color: optional(string, "Foreground, as #RRGGBB."),
  background: optional(string, "Badge surface behind the image, as #RRGGBB."),
  darkBackground: optional(string, "Replaces background on a dark surface."),
  template: optional(boolean, "Draw the image in the surrounding text colour."),
  badge: optional(boolean, "Place the icon on a rounded square."),
  tile: optional(
    boolean,
    "The image is a filled square of its own: draw it at the full size of a badge, with the badge's rounded corners, and nothing behind it.",
  ),
  tint: optional(iconTint, "Draw the symbol alone in this colour of the palette."),
  monogram: optional(
    string,
    "Initials of a person, in white on a disc of the background colour. With a tint, the number of a step, in that colour on a pale disc of it.",
  ),
});
export type Icon = ShapeOf<(typeof icon)["fields"]>;

export const status = shape("Status", {
  kind: required(statusKind),
  label: optional(string),
});
export type Status = ShapeOf<(typeof status)["fields"]>;

export const menuItem = shape("MenuItem", {
  id: required(string),
  title: required(string),
  symbol: optional(symbolName),
  checked: optional(boolean),
  destructive: optional(boolean),
  disabled: optional(boolean),
  sectionStart: optional(boolean, "Separate this item from the one before it."),
});
export type MenuItem = ShapeOf<(typeof menuItem)["fields"]>;

export const option = shape("Option", {
  value: required(string),
  title: required(string),
  detail: optional(string),
  icon: optional(icon),
  group: optional(string),
  disabled: optional(boolean),
  badge: optional(string),
  destructive: optional(
    boolean,
    "Choosing it leads to a loss: its title is in the danger colour while it is chosen.",
  ),
});
export type Option = ShapeOf<(typeof option)["fields"]>;

export const textTone = oneOf(
  "TextTone",
  "normal",
  "secondary",
  "tertiary",
  "accent",
  "success",
  "warning",
  "danger",
);
export type TextTone = ValueOf<typeof textTone>;

export const span = shape("Span", {
  text: required(string),
  bold: optional(boolean),
  italic: optional(boolean),
  strike: optional(boolean),
  code: optional(boolean),
  highlight: optional(boolean),
  tone: optional(textTone),
  link: optional(string, "Sent back with the link event."),
  citation: optional(boolean, "Draw as a numbered source marker."),
  tooltip: optional(string),
});
export type Span = ShapeOf<(typeof span)["fields"]>;

export const blockKind = oneOf(
  "BlockKind",
  "paragraph",
  "heading",
  "bullet",
  "numbered",
  "task",
  "quote",
  "code",
  "rule",
  "table",
);
export const tableRow = shape("RichTableRow", { cells: required(list(list(span))) });
export const block = shape("Block", {
  kind: required(blockKind),
  spans: optional(list(span)),
  level: optional(integer, "Heading level or list depth, from 1."),
  number: optional(integer),
  checked: optional(boolean),
  language: optional(string),
  rows: optional(list(tableRow), "The first row is the header."),
});
export type Block = ShapeOf<(typeof block)["fields"]>;

export const tabItem = shape("TabItem", {
  id: required(string),
  title: required(string),
  icon: optional(icon),
  count: optional(integer),
});
export type TabItem = ShapeOf<(typeof tabItem)["fields"]>;

export const chip = shape("Chip", {
  id: required(string),
  title: required(string),
  icon: optional(icon),
  selected: optional(boolean),
  removable: optional(boolean),
  count: optional(integer),
  tooltip: optional(string),
});
export type Chip = ShapeOf<(typeof chip)["fields"]>;

export const thumbnail = shape("Thumbnail", {
  id: required(string),
  title: required(string, "Under the picture on one line, and whole as the tooltip."),
  asset: optional(string, "The picture, cropped to the shape all of them share."),
  symbol: optional(symbolName, "What the file is, while there is no picture or none is coming."),
  more: optional(
    string,
    "In place of the picture, for the one that leads to the rest, such as “+3”. The title is then only its tooltip.",
  ),
});
export type Thumbnail = ShapeOf<(typeof thumbnail)["fields"]>;

export const stepState = oneOf("StepState", "pending", "active", "done", "failed", "skipped");
export const step = shape("Step", {
  id: required(string),
  title: required(string),
  detail: optional(string),
  state: required(stepState),
  progress: optional(number, "From 0 to 1."),
});
export type Step = ShapeOf<(typeof step)["fields"]>;

export const fact = shape("Fact", {
  label: required(string),
  value: required(string),
  status: optional(statusKind, "Draw the sign of this state before the value."),
});
export type Fact = ShapeOf<(typeof fact)["fields"]>;

export const alignment = oneOf("Alignment", "start", "center", "end", "fill");
export const column = shape("Column", {
  id: required(string),
  title: required(string),
  align: optional(alignment),
  weight: optional(number, "Share of the free width; 0 fits the content."),
  priority: optional(integer, "Lower numbers stay longest when the window narrows."),
  sortable: optional(boolean),
});
export type Column = ShapeOf<(typeof column)["fields"]>;
export const cell = shape("Cell", {
  text: optional(string),
  strong: optional(boolean, "The text names the record."),
  detail: optional(string),
  icon: optional(icon),
  status: optional(status),
  tone: optional(textTone),
  link: optional(string),
  tooltip: optional(string),
});
export type Cell = ShapeOf<(typeof cell)["fields"]>;
export const dataRow = shape("DataRow", {
  id: required(string),
  cells: required(list(cell)),
  menu: optional(list(menuItem)),
  busy: optional(boolean),
  selected: optional(boolean),
});
export type DataRow = ShapeOf<(typeof dataRow)["fields"]>;
export const rowChoice = shape("RowChoice", {
  row: required(string),
  choice: required(string, "The chosen menu item, or the link of the cell."),
});
export type RowChoice = ShapeOf<(typeof rowChoice)["fields"]>;

export const segment = shape("Segment", {
  id: required(string),
  label: required(string),
  value: required(number),
  valueLabel: optional(string),
  color: optional(string, "As #RRGGBB; otherwise the application picks from its palette."),
  tone: optional(textTone),
});
export type Segment = ShapeOf<(typeof segment)["fields"]>;

export const bar = shape("Bar", {
  label: optional(string, "Axis label; omitted for most bars."),
  value: required(number),
  removed: optional(number, "The part of value a proposed change would remove."),
  tooltip: optional(string),
});
export type Bar = ShapeOf<(typeof bar)["fields"]>;

export const diffKind = oneOf("DiffKind", "same", "added", "removed", "gap");
export const diffLine = shape("DiffLine", {
  kind: required(diffKind),
  spans: required(list(span)),
  before: optional(integer, "The number of the line in the first text."),
  after: optional(integer, "The number of the line in the second text."),
});
export type DiffLine = ShapeOf<(typeof diffLine)["fields"]>;

export const attachment = shape("Attachment", {
  id: required(string),
  title: required(string),
  icon: optional(icon),
  asset: optional(string, "Preview image."),
  busy: optional(boolean),
  error: optional(string),
});
export type Attachment = ShapeOf<(typeof attachment)["fields"]>;

export const alertAction = shape("AlertAction", {
  id: required(string),
  title: required(string),
  style: optional(oneOf("AlertActionStyle", "default", "cancel", "suggested", "destructive")),
  disabled: optional(boolean),
});
export type AlertAction = ShapeOf<(typeof alertAction)["fields"]>;
