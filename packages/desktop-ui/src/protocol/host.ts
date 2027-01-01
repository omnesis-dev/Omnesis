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
  type FieldType,
  type Fields,
  type ShapeOf,
  type ValueOf,
} from "./schema.js";

export interface HostCallDefinition {
  readonly doc: string;
  readonly params: Fields;
  readonly result: FieldType | null;
}

const call = <const D extends HostCallDefinition>(definition: D): D => definition;

const theme = oneOf("Theme", "system", "light", "dark");

export const notification = shape("Notification", {
  id: required(string, "A later notification with the same id replaces this one."),
  title: required(string),
  body: optional(string),
  urgent: optional(boolean),
});

/** What decides whether this computer can be relied on while its owner is away. */
export const computerState = shape("ComputerState", {
  openAtLogin: optional(
    boolean,
    "Whether the application starts when the owner signs in. Absent when the system does not say.",
  ),
  backgroundAtLogin: optional(
    boolean,
    "Whether the system lets what runs in the background start when the owner signs in. Absent when it does not say or always does.",
  ),
  portable: optional(boolean, "Runs from a battery, so closing it is expected."),
  onBattery: optional(
    boolean,
    "Draws from its battery right now. Absent when the system does not say.",
  ),
  sleeps: optional(
    boolean,
    "Goes to sleep by itself while plugged in. Absent when the system does not say.",
  ),
  notifications: optional(
    boolean,
    "Whether the system shows this application's notifications. Absent when it does not say.",
  ),
});
export type ComputerState = ShapeOf<(typeof computerState)["fields"]>;

/** What the shared code asks the application to do with the operating system. */
export const hostCalls = {
  openUrl: call({
    doc: "Open an address in the default browser.",
    params: { url: required(string) },
    result: null,
  }),
  openPath: call({
    doc: "Show a file or folder in the file manager.",
    params: { path: required(string) },
    result: null,
  }),
  openInstaller: call({
    doc: "Open a downloaded, verified installer of a new version for the owner to run.",
    params: { path: required(string) },
    result: null,
  }),
  copyText: call({
    doc: "Put text on the clipboard. Sensitive text stays out of clipboard history where possible.",
    params: { text: required(string), sensitive: optional(boolean) },
    result: null,
  }),
  pickFolder: call({
    doc: "Ask for a folder. The result is empty when the owner cancels.",
    params: { title: required(string), startAt: optional(string) },
    result: list(string),
  }),
  pickFiles: call({
    doc: "Ask for files. The result is empty when the owner cancels.",
    params: {
      title: required(string),
      multiple: optional(boolean),
      extensions: optional(list(string), "Without the leading dot."),
    },
    result: list(string),
  }),
  saveFile: call({
    doc: "Ask where to save. The result is empty when the owner cancels.",
    params: { title: required(string), suggestedName: required(string) },
    result: list(string),
  }),
  notify: call({
    doc: "Show a system notification.",
    params: { notification: required(notification) },
    result: null,
  }),
  withdrawNotification: call({
    doc: "Remove a notification that no longer applies.",
    params: { id: required(string) },
    result: null,
  }),
  toast: call({
    doc: "Confirm something briefly inside the window.",
    params: { text: required(string) },
    result: null,
  }),
  announce: call({
    doc: "Tell a screen reader about a change it would otherwise miss.",
    params: { text: required(string) },
    result: null,
  }),
  presentWindow: call({ doc: "Show the window and focus it.", params: {}, result: null }),
  setTheme: call({
    doc: "Override the appearance.",
    params: { theme: required(theme) },
    result: null,
  }),
  setOpenAtLogin: call({
    doc: "Start the application in the background when the owner signs in.",
    params: { enabled: required(boolean) },
    result: null,
  }),
  readComputer: call({
    doc: "Read the settings of the system that decide whether Omnesis keeps running and can reach its owner.",
    params: {},
    result: computerState,
  }),
  openSystemSettings: call({
    doc: "Open the system's own settings at the page for power and sleep, for apps at sign-in, or for notifications.",
    params: { page: required(oneOf("SystemSettingsPage", "power", "startup", "notifications")) },
    result: null,
  }),
  startRecording: call({ doc: "Record from the microphone.", params: {}, result: null }),
  stopRecording: call({
    doc: "Stop recording. The result is the path of a WAV file, empty when discarded.",
    params: { discard: optional(boolean) },
    result: list(string),
  }),
  relaunch: call({ doc: "Start the application again.", params: {}, result: null }),
  quit: call({ doc: "Close the application.", params: {}, result: null }),
} as const satisfies { readonly [name: string]: HostCallDefinition };

export type HostCalls = typeof hostCalls;
export type HostCallName = keyof HostCalls;
export type HostParams<N extends HostCallName> = ShapeOf<HostCalls[N]["params"]>;
export type HostResult<N extends HostCallName> = HostCalls[N]["result"] extends FieldType
  ? ValueOf<HostCalls[N]["result"]>
  : void;

/** What the application tells the shared code outside any node. */
export const appEvents = {
  visibility: { doc: "The window was shown or hidden.", value: boolean },
  focus: { doc: "The window gained or lost the focus.", value: boolean },
  resume: { doc: "The computer woke up.", value: null },
  network: { doc: "The network became available or unavailable.", value: boolean },
  tray: { doc: "The desktop started or stopped showing tray icons.", value: boolean },
  ask: { doc: "The owner asked a question from the desktop shell.", value: string },
  command: {
    doc: "A menu item or keyboard shortcut.",
    value: oneOf(
      "AppCommand",
      "newConversation",
      "find",
      "settings",
      "back",
      "refresh",
      "tellOmnesis",
      "quit",
    ),
  },
  notification: { doc: "The owner activated a notification.", value: string },
  recordingLevel: { doc: "Loudness of the recording, from 0 to 1.", value: number },
  recordingFailed: { doc: "Recording stopped by itself, with the reason.", value: string },
} as const satisfies {
  readonly [name: string]: { readonly doc: string; readonly value: FieldType | null };
};
export type AppEvents = typeof appEvents;
export type AppEventName = keyof AppEvents;
export type AppEventValue<N extends AppEventName> = AppEvents[N]["value"] extends FieldType
  ? ValueOf<AppEvents[N]["value"]>
  : undefined;

export const platform = oneOf("Platform", "linux", "windows");
export type Platform = ValueOf<typeof platform>;

/** The first message from the application. */
export const hello = shape("Hello", {
  protocol: required(integer),
  platform: required(platform),
  appVersion: required(string),
  locale: required(string, "A BCP 47 tag."),
  timeZone: required(string, "An IANA name."),
  clock24: optional(
    boolean,
    "Whether the system's clock counts to 24. The locale decides if absent.",
  ),
  hidden: optional(boolean, "Started in the background, without a window."),
  hasTray: optional(boolean, "The desktop shows tray icons."),
});
export type Hello = ShapeOf<(typeof hello)["fields"]>;
