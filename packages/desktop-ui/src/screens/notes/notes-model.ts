// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import { z } from "zod";
import { failureText } from "../../app/failures.js";
import { isRefusal, plainFailure } from "../../app/plain-failure.js";
import { isAbort, pathPart } from "../../library/api.js";
import { Model } from "../../runtime/model.js";
import type { App } from "../../app/app.js";
import type { Library } from "../../library/library.js";

export const MAX_NOTE = 8192;
const PAGE = 30;
const UPLOAD_MS = 10 * 60_000;
/** A note may be told a moment before Omnesis takes it up. */
const FRESH_MS = 60_000;

const noteEntry = z.looseObject({
  id: z.string(),
  /** The day it was told where the owner was, as YYYY-MM-DD. */
  day: z.string(),
  capturedAt: z.string(),
  receivedAt: z.string().nullish(),
  text: z.string(),
  surface: z.string().nullish(),
  deviceId: z.string().nullish(),
  transcription: z.string().nullish(),
  transcribedAt: z.string().nullish(),
  agent: z
    .looseObject({
      state: z.string(),
      receipt: z.looseObject({ text: z.string() }).nullish(),
    })
    .nullish(),
});
export type NoteEntry = z.infer<typeof noteEntry>;

const history = z.object({
  entries: z.array(noteEntry),
  pageInfo: z.looseObject({ nextCursor: z.string().nullish() }),
});
type History = z.infer<typeof history>;

const accepted = z.looseObject({ id: z.string() });
const status = z.looseObject({
  dictation: z.looseObject({ active: z.boolean().nullish() }).nullish(),
});

/** A note on its way. Sending it again keeps its identity, so it can never be told twice. */
export type Submission = {
  readonly id: string;
  readonly capturedAt: Date;
} & (
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "voice"; readonly path: string }
);

/** How far a time zone is from UTC at a moment, in seconds. */
export function utcOffset(at: Date, timeZone: string): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
    .formatToParts(at)
    .find((part) => part.type === "timeZoneName")?.value;
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(name ?? "");
  if (!match) return 0;
  const seconds = Number(match[2]) * 3600 + Number(match[3]) * 60;
  return match[1] === "-" ? -seconds : seconds;
}

/** A recording and what is known about it, as one multipart body. */
export function voiceBody(note: object, audio: Uint8Array): { type: string; body: Uint8Array } {
  const boundary = `omnesis-${randomUUID()}`;
  const part = (headers: string): string =>
    `--${boundary}\r\nContent-Disposition: form-data; ${headers}\r\n\r\n`;
  return {
    type: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat([
      Buffer.from(`${part('name="note"')}${JSON.stringify(note)}\r\n`),
      Buffer.from(part('name="audio"; filename="note.wav"\r\nContent-Type: audio/wav')),
      audio,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  };
}

export const isUnderWay = (note: NoteEntry, now = Date.now()): boolean => {
  if (note.transcription === "pending") return true;
  if (note.agent) return note.agent.state === "pending" || note.agent.state === "running";
  return Math.abs(now - Date.parse(note.receivedAt ?? note.capturedAt)) < FRESH_MS;
};

const models = new WeakMap<Library, NotesModel>();

/** What the owner told Omnesis. It outlives the page, so a draft survives a look elsewhere. */
export class NotesModel extends Model {
  readonly #app: App;
  readonly #library: Library;
  #notes: readonly NoteEntry[] | undefined;
  #next: string | undefined;
  #failure: string | undefined;
  #changeFailure: string | undefined;
  #loadingMore = false;
  #moreFailed = false;
  #refreshing = false;
  /** Raised by every change made here, so an answer from before it is not taken for the state after. */
  #revision = 0;
  #pending: Submission | undefined;
  #saving = false;
  #saveFailure: string | undefined;
  #justSaved = false;
  #recording: "starting" | "running" | "stopping" | undefined;
  #recordingSince = new Date();
  #level = 0;
  #abandoned = false;
  #canTranscribe: boolean | undefined;
  readonly #changing = new Map<string, "editing" | "deleting">();
  #editing: { readonly id: string; readonly text: string } | undefined;

  static of(app: App): NotesModel {
    const known = models.get(app.library);
    if (known) return known;
    const model = new NotesModel(app);
    models.set(app.library, model);
    return model;
  }

  private constructor(app: App) {
    super();
    this.#app = app;
    this.#library = app.library;
  }

  /** Undefined until first read. */
  get notes(): readonly NoteEntry[] | undefined {
    return this.#notes;
  }
  get hasMore(): boolean {
    return this.#next !== undefined;
  }
  get failure(): string | undefined {
    return this.#failure;
  }
  /** Why the last edit or deletion was not made. */
  get changeFailure(): string | undefined {
    return this.#changeFailure;
  }
  get loadingMore(): boolean {
    return this.#loadingMore;
  }
  get moreFailed(): boolean {
    return this.#moreFailed;
  }
  get draft(): string {
    return this.#library.conversations.unsent.note;
  }
  get saving(): boolean {
    return this.#saving;
  }
  get saveFailure(): string | undefined {
    return this.#saveFailure;
  }
  get justSaved(): boolean {
    return this.#justSaved;
  }
  get recording(): "starting" | "running" | "stopping" | undefined {
    return this.#recording;
  }
  get recordingSince(): Date {
    return this.#recordingSince;
  }
  /** From 0 to 1. */
  get level(): number {
    return this.#level;
  }
  /** Whether the library can write down speech. Undefined until it said so. */
  get canTranscribe(): boolean | undefined {
    return this.#canTranscribe;
  }
  get editing(): { readonly id: string; readonly text: string } | undefined {
    return this.#editing;
  }

  /** The list is being read again. */
  get refreshing(): boolean {
    return this.#refreshing;
  }

  changing(id: string): "editing" | "deleting" | undefined {
    return this.#changing.get(id);
  }

  /** A note that may not have been saved while the owner has gone on to write another. */
  get previous(): Submission | undefined {
    const pending = this.#pending;
    if (!pending || this.#saving) return undefined;
    return pending.kind === "text" && pending.text === this.draft.trim() ? undefined : pending;
  }

  /** One note at a time: a recording would take the place of a note that is still to be saved. */
  get canRecord(): boolean {
    return !this.#recording && !this.#saving && !this.#pending;
  }

  get isUnderWay(): boolean {
    return (this.#notes ?? []).some((note) => isUnderWay(note));
  }

  #read(cursor?: string): Promise<History> {
    const query = new URLSearchParams({ limit: String(PAGE), ...(cursor ? { cursor } : {}) });
    return this.#library.api.json("GET", `/notes/history?${query}`, history);
  }

  async readStatus(): Promise<void> {
    try {
      const { dictation } = await this.#library.api.json("GET", "/status", status);
      this.#canTranscribe = dictation?.active === true;
      this.changed();
    } catch {
      // Recording is offered anyway, and says for itself when it cannot be written down.
    }
  }

  /** Reads the newest notes again, or everything that is showing when `all`. */
  async refresh(all = false): Promise<void> {
    if (this.#refreshing || this.#loadingMore) return;
    this.#refreshing = true;
    // Only a list that could not be shown waits visibly for the next one.
    if (this.#failure !== undefined) this.changed();
    const revision = this.#revision;
    const shown = this.#notes ?? [];
    try {
      let page = await this.#read();
      let entries = page.entries;
      while (all && page.pageInfo.nextCursor && entries.length < shown.length) {
        page = await this.#read(page.pageInfo.nextCursor);
        entries = [...entries, ...page.entries];
      }
      if (revision !== this.#revision) return;
      const known = new Set(entries.map((note) => note.id));
      const boundary = shown.findIndex((note) => note.id === entries.at(-1)?.id);
      const tail = boundary < 0 ? [] : shown.slice(boundary + 1);
      const hasTail = page.pageInfo.nextCursor && tail.length > 0;
      if (hasTail) entries = [...entries, ...tail.filter((note) => !known.has(note.id))];
      else this.#next = page.pageInfo.nextCursor ?? undefined;
      const edited = shown.find((note) => note.id === this.#editing?.id);
      // The text being edited stays within reach even when the note was deleted elsewhere.
      if (edited && !entries.some((note) => note.id === edited.id)) entries = [...entries, edited];
      this.#notes = entries;
      this.#failure = undefined;
    } catch (error) {
      if (isAbort(error) || revision !== this.#revision || this.#notes) return;
      this.#failure = plainFailure(error, "Your notes could not be loaded.");
    } finally {
      this.#refreshing = false;
    }
    this.changed();
  }

  async loadMore(): Promise<void> {
    if (this.#next === undefined || this.#loadingMore) return;
    this.#revision++;
    this.#loadingMore = true;
    this.#moreFailed = false;
    this.changed();
    try {
      const page = await this.#read(this.#next);
      const known = new Set((this.#notes ?? []).map((note) => note.id));
      this.#notes = [...(this.#notes ?? []), ...page.entries.filter((note) => !known.has(note.id))];
      this.#next = page.pageInfo.nextCursor ?? undefined;
    } catch (error) {
      this.#moreFailed = !isAbort(error);
    }
    this.#loadingMore = false;
    this.changed();
  }

  write(draft: string): void {
    this.#library.conversations.unsent.note = draft;
    if (draft) this.#justSaved = false;
    this.changed();
  }

  /** Saves the draft, or sends a note again that may not have arrived. */
  async save(again?: Submission): Promise<void> {
    const text = this.draft.trim();
    if (this.#saving || (!again && (!text || this.previous))) return;
    const note = again ??
      this.#pending ?? { kind: "text", id: randomUUID(), capturedAt: new Date(), text };
    this.#pending = note;
    this.#saving = true;
    this.#saveFailure = undefined;
    this.changed();
    try {
      const saved = await this.#send(note);
      this.#pending = undefined;
      this.#revision++;
      if (saved) {
        this.#notes = [saved, ...(this.#notes ?? []).filter((each) => each.id !== saved.id)];
      }
      if (note.kind === "text" && this.draft.trim() === note.text) this.write("");
      this.#justSaved = this.draft === "";
    } catch (error) {
      if (isAbort(error)) return;
      this.#saveFailure = saveFailure(note, error);
    } finally {
      this.#saving = false;
      this.changed();
    }
    if (!this.#pending) await this.refresh();
  }

  async #send(note: Submission): Promise<NoteEntry | undefined> {
    const { hello } = this.#app;
    const { api } = this.#library;
    const about = {
      id: note.id,
      capturedAt: note.capturedAt.toISOString(),
      capturedTimeZoneId: hello.timeZone,
      capturedUtcOffsetSeconds: utcOffset(note.capturedAt, hello.timeZone),
      surface: `${hello.platform}-app`,
      deviceId: api.connection.collectorDeviceId,
    };
    if (note.kind === "text") {
      return api.json("POST", "/notes", noteEntry, { body: { ...about, text: note.text } });
    }
    const { type, body } = voiceBody(
      { ...about, language: hello.locale.slice(0, 35) },
      await readFile(note.path),
    );
    await api.json("POST", "/notes/voice", accepted, {
      body,
      headers: { "content-type": type },
      timeoutMs: UPLOAD_MS,
    });
    void unlink(note.path).catch(() => {});
    return undefined;
  }

  /** Gives up on a note that may not have arrived. */
  discard(id: string): void {
    const previous = this.previous;
    if (previous?.id !== id) return;
    if (previous.kind === "voice") void unlink(previous.path).catch(() => {});
    this.#pending = undefined;
    this.#saveFailure = undefined;
    this.changed();
  }

  async record(): Promise<void> {
    if (!this.canRecord) return;
    this.#recording = "starting";
    this.#abandoned = false;
    this.#level = 0;
    this.#justSaved = false;
    this.#saveFailure = undefined;
    this.changed();
    try {
      await this.#app.call("startRecording", {});
    } catch (error) {
      this.#recording = undefined;
      this.recordingFailed(error);
      return;
    }
    this.#recordingSince = new Date();
    this.#recording = "running";
    this.changed();
    if (this.#abandoned) await this.stopRecording("discard");
  }

  setLevel(level: number): void {
    if (this.#recording !== "running" || Math.abs(level - this.#level) < 0.02) return;
    this.#level = level;
    this.changed();
  }

  /** The microphone went away. What it heard until then is kept for the owner to decide. */
  async recordingEnded(reason: string): Promise<void> {
    const cut = this.#recording === "running";
    this.recordingFailed(reason);
    if (!cut) return;
    const [path] = await this.#app.call("stopRecording", { discard: false }).catch(() => []);
    if (path === undefined || this.#recording !== undefined || this.#pending) return;
    this.#pending = {
      kind: "voice",
      id: randomUUID(),
      capturedAt: this.#recordingSince,
      path,
    };
    this.#saveFailure =
      "The microphone stopped before you finished. You can still save what it recorded.";
    this.changed();
  }

  recordingFailed(reason: unknown): void {
    this.#recording = undefined;
    this.#saveFailure = failureText(
      reason,
      `Omnesis could not record. Check that ${this.#app.words.thisComputer} has a microphone it may use.`,
    );
    this.changed();
  }

  /** Ends the recording and saves it, keeps it for the owner to decide, or throws it away. */
  async stopRecording(then: "save" | "keep" | "discard"): Promise<void> {
    if (this.#recording !== "running") {
      this.#abandoned = this.#recording === "starting";
      return;
    }
    this.#recording = "stopping";
    this.changed();
    let path: string | undefined;
    try {
      [path] = await this.#app.call("stopRecording", { discard: then === "discard" });
    } catch (error) {
      return this.recordingFailed(error);
    }
    this.#recording = undefined;
    if (then !== "discard" && path) {
      this.#pending = {
        kind: "voice",
        id: randomUUID(),
        capturedAt: this.#recordingSince,
        path,
      };
    }
    this.changed();
    if (then === "save" && this.#pending) await this.save(this.#pending);
  }

  startEditing(note: NoteEntry): void {
    this.#editing = { id: note.id, text: note.text };
    this.changed();
  }

  edit(text: string): void {
    if (this.#editing) this.#editing = { ...this.#editing, text };
    this.changed();
  }

  stopEditing(): void {
    this.#editing = undefined;
    this.changed();
  }

  async saveEdit(): Promise<void> {
    const editing = this.#editing;
    const text = editing?.text.trim();
    if (!editing || !text || this.#changing.has(editing.id)) return;
    await this.#change(editing.id, "editing", "Your change was not saved. Try again.", async () => {
      const path = `/notes/${pathPart(editing.id)}`;
      const saved = await this.#library.api.json("PATCH", path, noteEntry, { body: { text } });
      this.#notes = this.#notes?.map((note) => (note.id === saved.id ? saved : note));
      if (this.#editing?.id === editing.id && this.#editing.text.trim() === text) {
        this.#editing = undefined;
      }
    });
  }

  async delete(note: NoteEntry): Promise<void> {
    if (this.#changing.has(note.id)) return;
    await this.#change(
      note.id,
      "deleting",
      "This note could not be deleted. Try again.",
      async () => {
        try {
          await this.#library.api.send("DELETE", `/notes/${pathPart(note.id)}`);
        } catch (error) {
          // It was already deleted somewhere else.
          if (!isRefusal(error, 404)) throw error;
        }
        this.#notes = this.#notes?.filter((each) => each.id !== note.id);
      },
    );
  }

  async #change(
    id: string,
    what: "editing" | "deleting",
    otherwise: string,
    work: () => Promise<void>,
  ): Promise<void> {
    this.#changing.set(id, what);
    this.#changeFailure = undefined;
    this.changed();
    try {
      await work();
      this.#revision++;
    } catch (error) {
      if (!isAbort(error)) this.#changeFailure = plainFailure(error, otherwise);
    }
    this.#changing.delete(id);
    this.changed();
  }
}

function saveFailure(note: Submission, error: unknown): string {
  if (note.kind === "text") return plainFailure(error, "Your note was not saved. Try again.");
  if (isRefusal(error, 409) || isRefusal(error, 503)) {
    return "Your library can’t write down speech right now. The recording is kept until you close Omnesis.";
  }
  if (isRefusal(error, 413)) return "This recording is too long for one note.";
  return plainFailure(error, "Your recording was not saved. Try again.");
}
