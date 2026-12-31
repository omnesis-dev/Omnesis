// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { calendarDate } from "../../app/friendly-date.js";
import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { showSettings } from "../links.js";
import { MAX_NOTE, NotesModel, type NoteEntry, type Submission } from "./notes-model.js";
import { hasAnnotation, SharedItems } from "./shared-items.js";
import type { App } from "../../app/app.js";
import type { Span, Status } from "../../protocol/shapes.js";

const TICK_MS = 1000;
const QUICK_MS = 4000;
const CALM_MS = 30_000;
/** How much of a note its row shows before the owner opens it. */
const TITLE = 160;
const EXCERPT = 240;
const EXCERPT_LINES = 2;
/** A red that reads on a light and on a dark surface. */
const FAILED_COLOR = "#d0525c";

const surfaces: Readonly<Record<string, string>> = {
  "ios-app": "iPhone app",
  "ios-siri": "Siri",
  "ios-action-button": "Action Button",
  "ios-control": "Control Center",
  "ios-widget": "iPhone widget",
  "ios-quick-action": "iPhone quick action",
  "ios-watch": "Apple Watch",
  "ios-share": "iPhone share sheet",
  "android-app": "Android app",
  "android-widget": "Android widget",
  "android-shortcut": "Android shortcut",
  "android-watch": "Wear OS watch",
  "android-share": "Android share sheet",
  "macos-app": "Mac app",
  "linux-app": "Linux app",
  "windows-app": "Windows app",
  portal: "Web portal",
  cli: "Command line",
  "browser-extension": "Browser extension",
};

/** Splits a note after its first line, or within it at a space when the line is long. */
export function noteTitle(text: string): { title: string; rest: string } {
  const whole = text.trim();
  const [line = ""] = whole.split("\n", 1);
  if (line.length <= TITLE) return { title: line, rest: whole.slice(line.length).trim() };
  const space = line.lastIndexOf(" ", TITLE);
  const end = space > TITLE / 2 ? space : TITLE;
  return { title: `${whole.slice(0, end)}…`, rest: `…${whole.slice(end).trim()}` };
}

/** The start of what follows the first line, or all of it when it is short. */
function excerpt(rest: string): string {
  const lines = rest.split("\n");
  const start = lines.slice(0, EXCERPT_LINES).join("\n");
  if (start.length <= EXCERPT) return lines.length > EXCERPT_LINES ? `${start.trim()}…` : rest;
  const space = start.lastIndexOf(" ", EXCERPT);
  return `${start.slice(0, space > EXCERPT / 2 ? space : EXCERPT)}…`;
}

const elapsed = (since: Date): string => {
  const seconds = Math.max(0, Math.floor((Date.now() - since.getTime()) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** Telling Omnesis something, written or spoken, and what it did with it. */
export class NotesScreen extends Screen {
  readonly #app: App;
  readonly #model: NotesModel;
  readonly #shared: SharedItems;
  readonly #open = new Set<string>();
  #lastRead = 0;

  constructor(app: App) {
    super();
    this.#app = app;
    this.#model = NotesModel.of(app);
    this.#shared = this.adopt(new SharedItems(app));
    this.#shared.follow(this.#model.notes ?? []);
    this.own(
      this.#model.subscribe(() => {
        this.#shared.follow(this.#model.notes ?? []);
        this.changed();
      }),
    );
    this.own(app.runtime.on("recordingLevel", (level) => this.#model.setLevel(level)));
    this.own(
      app.runtime.on("recordingFailed", (reason) => void this.#model.recordingEnded(reason)),
    );
    // A microphone never stays on behind the owner's back; what they said waits here for them.
    this.own(() => app.run(this.#model.stopRecording("keep")));
    this.every(TICK_MS, () => this.#tick());
    void this.#model.readStatus();
  }

  /** Notes being read are looked at often, a settled list calmly. */
  async #tick(): Promise<void> {
    if (this.#model.recording === "running") this.changed();
    const wait = this.#model.isUnderWay ? QUICK_MS : CALM_MS;
    const first = this.#lastRead === 0;
    if (Date.now() - this.#lastRead < wait) return;
    this.#lastRead = Date.now();
    await this.#model.refresh(first);
  }

  async #record(): Promise<void> {
    if (this.#model.canTranscribe !== false) return this.#model.record();
    const choice = await this.#app.nav.alert(
      "Speaking a note needs a transcription model",
      "Choose one in Settings, and Omnesis writes down what you say.",
      [
        { id: "cancel", title: "Not Now", style: "cancel" },
        { id: "settings", title: "Open Settings", style: "suggested" },
      ],
      "notes-no-transcription",
    );
    if (choice === "settings") showSettings(this.#app, "ai");
  }

  async #discard(previous: Submission): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: "notes-confirm-discard",
      title:
        previous.kind === "voice"
          ? "Discard this recording?"
          : `Discard the previous note from ${this.#app.words.thisComputer}?`,
      message: "You’ll keep your current draft. If it reached your library, it will stay there.",
      action: previous.kind === "voice" ? "Discard Recording" : "Discard Previous Note",
      destructive: true,
    });
    if (agreed) this.#model.discard(previous.id);
  }

  async #delete(note: NoteEntry): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: "notes-confirm-delete",
      title: "Delete this note?",
      message: "Omnesis forgets what this note told it.",
      action: "Delete",
      destructive: true,
    });
    if (agreed) await this.#model.delete(note);
  }

  render(): UiNode {
    const model = this.#model;
    return ui.page(
      {
        title: "Tell Omnesis",
        width: "wide",
        subtitle:
          "Write down anything you want Omnesis to remember. It becomes part of your library.",
        onReachEnd: () => void model.loadMore(),
      },
      this.#composer(),
      model.failure &&
        ui.statusCard({
          key: "failure",
          name: "notes-failed",
          kind: "failed",
          title: model.failure,
          actions: ui.button({
            name: "notes-retry",
            title: "Try Again",
            busy: model.refreshing,
            onActivate: () => void model.refresh(true),
          }),
        }),
      model.changeFailure &&
        !model.editing &&
        ui.statusCard({
          key: "change-failure",
          name: "notes-change-failed",
          kind: "failed",
          title: model.changeFailure,
        }),
      this.#history(),
    );
  }

  #composer(): Children {
    const app = this.#app;
    const model = this.#model;
    const { recording, saving, previous } = model;
    if (recording) return this.#recorder(recording);
    const text = model.draft.trim();
    return ui.card(
      { key: "composer", padded: true },
      ui.stack(
        { gap: "normal" },
        ui.textRow({
          name: "notes-composer",
          label: "What should Omnesis remember?",
          input: "multiline",
          bare: true,
          value: model.draft,
          focus: true,
          error: this.#tooLong(text),
          onChange: (value) => model.write(value),
          onSubmit: () => app.run(model.save()),
        }),
        previous && this.#previous(previous),
        ui.stack(
          { direction: "horizontal", gap: "normal", align: "center", justify: "fill" },
          ui.button({
            name: "notes-dictate",
            title: "Dictate",
            symbol: "microphone",
            tooltip: "Speak your note",
            disabled: !model.canRecord,
            onActivate: () => app.run(this.#record()),
          }),
          this.#outcome(text),
          ui.button({
            name: "notes-save",
            title: model.saveFailure && !previous && text ? "Try Again" : "Save Note",
            style: "suggested",
            busy: saving,
            disabled: text === "" || text.length > MAX_NOTE || previous !== undefined,
            onActivate: () => app.run(model.save()),
          }),
        ),
      ),
    );
  }

  #tooLong({ length }: string): string | undefined {
    const { formats } = this.#app;
    return length > MAX_NOTE
      ? `A note can have ${formats.number(MAX_NOTE)} characters. This one has ${formats.number(length)}.`
      : undefined;
  }

  /** How the last save went, beside the button that made it. */
  #outcome(text: string): Children {
    const model = this.#model;
    if (model.justSaved && text === "") {
      return ui.text({ name: "notes-saved", tone: "success", text: "Saved" });
    }
    return !model.previous && this.#failed("notes-save-failed", model.saveFailure);
  }

  #failed(name: string, text: string | undefined): Children {
    return (
      text &&
      ui.stack(
        { key: name, direction: "horizontal", gap: "tight", align: "center" },
        ui.icon({ icon: { symbol: "error", color: FAILED_COLOR }, size: 16 }),
        ui.text({ name, tone: "danger", style: "caption", text }),
      )
    );
  }

  #recorder(state: "starting" | "running" | "stopping"): UiNode {
    const app = this.#app;
    const model = this.#model;
    const running = state === "running";
    return ui.statusCard(
      {
        key: "recorder",
        name: "notes-recording",
        kind: "working",
        title: running
          ? `Recording ${elapsed(model.recordingSince)}`
          : state === "starting"
            ? "Turning on the microphone…"
            : "Saving…",
        message: "Say what Omnesis should remember.",
        actions: [
          ui.button({
            name: "notes-recording-discard",
            title: "Discard",
            disabled: !running,
            onActivate: () => app.run(model.stopRecording("discard")),
          }),
          ui.button({
            name: "notes-recording-save",
            title: "Save Note",
            style: "suggested",
            disabled: !running,
            onActivate: () => app.run(model.stopRecording("save")),
          }),
        ],
      },
      running && ui.progress({ label: "Microphone", value: model.level }),
    );
  }

  #previous(previous: Submission): Children {
    const voice = previous.kind === "voice";
    return [
      ui.row({
        name: "notes-previous",
        title: voice ? "Your recording is not saved yet" : "The previous note may not have saved",
        subtitle: voice
          ? `Recorded at ${this.#app.formats.time(previous.capturedAt)}.`
          : noteTitle(previous.text).title,
        maxLines: 1,
        trailing: [
          ui.button({
            name: "notes-discard-previous",
            title: "Discard…",
            onActivate: () => this.#app.run(this.#discard(previous)),
          }),
          ui.button({
            name: "notes-retry-previous",
            title: voice ? "Save Recording" : "Retry Previous Note",
            onActivate: () => this.#app.run(this.#model.save(previous)),
          }),
        ],
      }),
      this.#failed("notes-save-failed", this.#model.saveFailure),
    ];
  }

  #history(): Children {
    const model = this.#model;
    const { notes } = model;
    if (!notes) return !model.failure && ui.skeleton({ key: "loading", shape: "rows", count: 5 });
    if (notes.length === 0) {
      return ui.empty({
        key: "none",
        name: "notes-none",
        title: "No notes yet",
        message:
          "Try “The spare key is in the blue drawer” or “I prefer the window seat on trains”.",
        symbol: "chat",
      });
    }
    const days = [...new Set(notes.map((note) => note.day))];
    return [
      days.map((day) =>
        ui.group(
          { key: day, title: this.#dayTitle(day) },
          notes
            .filter((note) => note.day === day)
            .map((note) => [this.#note(note), this.#shared.render(note)]),
        ),
      ),
      model.loadingMore && ui.skeleton({ key: "more", shape: "rows", count: 2 }),
      model.moreFailed &&
        ui.statusCard({
          key: "more-failed",
          name: "notes-more-failed",
          kind: "failed",
          title: "Older notes couldn’t be loaded. Try again.",
        }),
      model.hasMore &&
        !model.loadingMore &&
        ui.button({
          name: "notes-load-more",
          title: "Show Older Notes",
          onActivate: () => void model.loadMore(),
        }),
    ];
  }

  #dayTitle(day: string): string {
    const { timeZone } = this.#app.hello;
    const dayAt = (time: number): string =>
      new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short" }).format(time);
    if (day === dayAt(Date.now())) return "Today";
    if (day === dayAt(Date.now() - 86_400_000)) return "Yesterday";
    return calendarDate(this.#app.formats, day);
  }

  #origin({ surface, deviceId }: NoteEntry): string | undefined {
    const { hello, library, words } = this.#app;
    if (!surface) return undefined;
    // Told from here while this computer collected, or while it only used the library.
    const { connection } = library.api;
    const here =
      surface === `${hello.platform}-app` &&
      deviceId != null &&
      [connection.collectorDeviceId, connection.deviceId].includes(deviceId);
    return here ? words.ThisComputer : (surfaces[surface] ?? "Another app");
  }

  #note(note: NoteEntry): Children {
    const model = this.#model;
    const change = model.changing(note.id);
    if (model.editing?.id === note.id) return this.#editor(note, model.editing.text);
    const transcribing = note.transcription === "pending";
    const { title, rest } = transcribing ? { title: "Voice note", rest: "" } : noteTitle(note.text);
    const receipt = note.agent?.receipt?.text;
    const told = [this.#app.formats.time(note.capturedAt), this.#origin(note)].filter(Boolean);
    const short = excerpt(rest);
    const long = short !== rest;
    const open = this.#open.has(note.id);
    const shown = open ? rest : short;
    const spans: Span[] = [
      ...(shown ? [{ text: `${shown}\n` }] : []),
      ...(receipt ? [{ text: `${receipt}\n`, tone: "secondary" as const }] : []),
      { text: told.join(" · "), tone: "tertiary" },
    ];
    return ui.row({
      name: `notes-note-${note.id}`,
      title,
      subtitleSpans: spans,
      expanded: long ? open : undefined,
      status: progressOf(note),
      busy: change === "deleting",
      onActivate: long
        ? () => {
            if (open) this.#open.delete(note.id);
            else this.#open.add(note.id);
            this.changed();
          }
        : undefined,
      menu: change
        ? undefined
        : [
            {
              id: "edit",
              title: "Edit…",
              symbol: "edit",
              disabled: transcribing || model.editing !== undefined,
            },
            {
              id: "copy",
              title: "Copy",
              symbol: "copy",
              disabled: !note.text.trim() || !hasAnnotation(note),
            },
            { id: "delete", title: "Delete…", symbol: "delete", destructive: true },
          ],
      onMenu: (choice) => {
        if (choice === "edit") model.startEditing(note);
        else if (choice === "copy")
          this.#app.run(this.#app.call("copyText", { text: note.text ?? "" }));
        else this.#app.run(this.#delete(note));
      },
    });
  }

  #editor(note: NoteEntry, text: string): UiNode {
    const model = this.#model;
    const saving = model.changing(note.id) === "editing";
    return ui.card(
      { key: `edit-${note.id}`, padded: true },
      ui.textRow({
        name: "notes-edit",
        label: "Edit note",
        input: "multiline",
        bare: true,
        value: text,
        focus: true,
        disabled: saving,
        error: this.#tooLong(text.trim()),
        onChange: (value) => model.edit(value),
      }),
      this.#failed("notes-change-failed", model.changeFailure),
      ui.stack(
        { direction: "horizontal", gap: "normal", justify: "end" },
        ui.button({
          name: "notes-edit-cancel",
          title: "Cancel",
          disabled: saving,
          onActivate: () => model.stopEditing(),
        }),
        ui.button({
          name: "notes-edit-save",
          title: "Save",
          style: "suggested",
          busy: saving,
          disabled: text.trim() === "" || text.trim().length > MAX_NOTE,
          onActivate: () => this.#app.run(model.saveEdit()),
        }),
      ),
    );
  }
}

/** How far Omnesis is with a note. One it has not taken up says nothing. */
function progressOf({ transcription, agent }: NoteEntry): Status | undefined {
  if (transcription === "pending") return { kind: "working", label: "Transcribing" };
  switch (agent?.state) {
    case "pending":
      return { kind: "working", label: "Waiting" };
    case "running":
      return { kind: "working", label: "Reading" };
    case "done":
      return { kind: "ready", label: "Read" };
    case "failed":
      return { kind: "failed", label: "Not read" };
    default:
      return undefined;
  }
}
