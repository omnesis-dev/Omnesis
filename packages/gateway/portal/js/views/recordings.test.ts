// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Recordings, the experimental portal page: the list of recorded conversations, and
// one recording with its speakers to name, its chunks, kept audio to play, and
// deletion behind a confirmation.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  addRecordingParticipant: vi.fn(),
  deleteKnownVoice: vi.fn(),
  deleteRecording: vi.fn(),
  deleteSelfVoice: vi.fn(),
  dismissRecordingSuggestion: vi.fn(),
  enrollKnownVoice: vi.fn(),
  enrollSelfVoice: vi.fn(),
  getKnownVoices: vi.fn(),
  getPeople: vi.fn(),
  getRecordingChunkAudio: vi.fn(),
  getRecordingChunks: vi.fn(),
  getRecordingSpeakers: vi.fn(),
  getRecordingSuggestions: vi.fn(),
  getSelfVoice: vi.fn(),
  listRecordings: vi.fn(),
  removeRecordingParticipant: vi.fn(),
  setRecordingConversationTitle: vi.fn(),
  setRecordingSpeaker: vi.fn(),
  setRecordingTitle: vi.fn(),
}));
const router = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock("../api.js", () => api);
vi.mock("../lib/router.js", () => router);

// @ts-expect-error — portal modules are plain JS.
import { RecordingsView, chunkSummary, formatOffset, formatRecordedTime, speakerSummary } from "./recordings.js";

const ID = "8f14e45f-ceea-467a-9575-7d5b2b2a5e11";
const START = "2026-03-02T09:00:00.000Z";

function recording(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    title: "Planning the move",
    startedAt: START,
    state: "done",
    chunkCount: 3,
    chunks: { received: 3, pending: 0, transcribed: 2, failed: 1, silent: 0 },
    durationMs: 180_000,
    speakers: 2,
    namedSpeakers: 0,
    documentId: "doc-1",
    ...overrides,
  };
}

function speaker(n: number, overrides: Record<string, unknown> = {}) {
  return {
    speaker: n,
    isSelf: false,
    personId: null,
    name: null,
    talkMs: 65_000,
    samples: [`Line ${n}`],
    ...overrides,
  };
}

const CHUNKS = [
  { seq: 0, startedAt: START, durationMs: 60_000, status: "transcribed", interrupted: false, audio: true, audioDeletedAt: "2026-03-05T09:01:00.000Z" },
  { seq: 1, startedAt: "2026-03-02T09:01:00.000Z", durationMs: 60_000, status: "failed", interrupted: true, audio: false, audioDeletedAt: null },
  { seq: 2, startedAt: "2026-03-02T09:02:00.000Z", durationMs: 60_000, status: "transcribed", interrupted: false, audio: false, audioDeletedAt: null },
];

describe("recording vocabulary", () => {
  test("recorded time reads in seconds, minutes, then hours", () => {
    expect(formatRecordedTime(0)).toBe("0 s");
    expect(formatRecordedTime(40_000)).toBe("40 s");
    expect(formatRecordedTime(12 * 60_000)).toBe("12 min");
    expect(formatRecordedTime(65 * 60_000)).toBe("1 h 05 min");
  });

  test("a chunk's place in the recording reads as the transcript stamps it", () => {
    expect(formatOffset(0)).toBe("00:00:00");
    expect(formatOffset(125_400)).toBe("00:02:05");
    expect(formatOffset(3_725_000)).toBe("01:02:05");
    expect(formatOffset(-5)).toBe("00:00:00");
  });

  test("the chunk line names only what is worth a look", () => {
    expect(chunkSummary(recording({ chunks: { received: 1, pending: 0, failed: 0 }, chunkCount: null }))).toBe("1 chunk");
    expect(chunkSummary(recording())).toBe("3 chunks · 1 not transcribed");
    expect(chunkSummary(recording({ chunkCount: 5, chunks: { received: 3, pending: 2, failed: 0 } }))).toBe(
      "3 of 5 chunks · 2 waiting",
    );
  });

  test("speakers are counted only once some were told apart", () => {
    expect(speakerSummary(recording({ speakers: 0 }))).toBeNull();
    expect(speakerSummary(recording({ speakers: 3, namedSpeakers: 2 }))).toBe("2 of 3 speakers named");
  });
});

describe("Recordings page", () => {
  let host: HTMLElement;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
    api.getRecordingChunks.mockResolvedValue({ recording: recording(), chunks: CHUNKS });
    api.getRecordingSpeakers.mockResolvedValue({ speakers: [speaker(1), speaker(2)] });
    api.getRecordingSuggestions.mockResolvedValue({ suggestions: [] });
    api.getSelfVoice.mockResolvedValue({ setting: "off", ready: true, minSpeechMs: 20_000, profile: null });
    api.getKnownVoices.mockResolvedValue({ setting: "off", ready: true, minSpeechMs: 20_000, voices: [] });
  });

  afterEach(async () => {
    await act(() => render(null, host));
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
  });

  async function settle() {
    for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); });
  }

  async function mount(props: Record<string, unknown> = {}) {
    await act(async () => { render(h(RecordingsView, props), host); await Promise.resolve(); });
    await settle();
  }

  const text = () => host.textContent ?? "";
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
  const speakerRow = (n: number) => host.querySelector(`.recording-speaker[data-speaker="${n}"]`) as HTMLElement;
  const within = (root: HTMLElement, label: string) =>
    [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement;

  async function click(target: HTMLElement | undefined) {
    expect(target).toBeDefined();
    await act(async () => { target!.click(); });
    await settle();
  }

  async function type(input: HTMLInputElement, value: string) {
    await act(async () => {
      input.value = value;
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  }

  test("lists each recording with where it stands", async () => {
    api.listRecordings.mockResolvedValue({
      recordings: [recording(), recording({ id: "other", title: "Standup", state: "transcribing", speakers: 0 })],
    });
    await mount();
    const rows = [...host.querySelectorAll(".recordings-list li")];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("Planning the move");
    expect(rows[0]!.textContent).toContain("3 min · 3 chunks · 1 not transcribed");
    expect(rows[0]!.textContent).toContain("0 of 2 speakers named");
    expect(rows[0]!.textContent).toContain("Done");
    expect(rows[1]!.textContent).toContain("Transcribing");
    expect(rows[1]!.textContent).not.toContain("speakers named");
    expect(rows[0]!.querySelector("a")?.getAttribute("href")).toBe(`/portal/recordings/${ID}`);
  });

  test("restore pause is separate from saved recording history", async () => {
    api.listRecordings.mockResolvedValue({ recordings: [recording({ reviewRequired: true })] });
    await mount();
    expect(host.querySelector(".privacy-item-status")?.textContent).toContain("Done");
    expect(host.textContent).toContain("Automatic work paused after restore");
    api.getRecordingChunks.mockResolvedValue({ recording: recording({ reviewRequired: true }), chunks: CHUNKS });
    await mount({ recordingId: ID });
    expect(host.querySelector(".privacy-item-status")?.textContent).toContain("Done");
    expect(host.textContent).toContain("Automatic work paused after restore");
  });

  test("says how to record one when there is none", async () => {
    api.listRecordings.mockResolvedValue({ recordings: [] });
    await mount();
    expect(text()).toContain("No recorded conversations yet");
  });

  test("a gateway outside experimental mode has no recordings to list", async () => {
    api.listRecordings.mockRejectedValue(Object.assign(new Error("404"), { status: 404 }));
    await mount();
    expect(text()).toContain("Recordings are off");
    expect(host.querySelector(".privacy-banner.error")).toBeNull();
  });

  test("one recording shows its speakers, its chunks and a link to its transcript", async () => {
    await mount({ recordingId: ID });
    expect(api.getRecordingChunks).toHaveBeenCalledWith(ID);
    expect(host.querySelector("h1")?.textContent).toBe("Planning the move");
    expect(host.querySelectorAll(".recording-speaker")).toHaveLength(2);
    expect(speakerRow(1).textContent).toContain("Not named yet");
    expect(speakerRow(1).textContent).toContain("Spoke for 1 min");
    expect(speakerRow(1).textContent).toContain("“Line 1”");
    const chunks = [...host.querySelectorAll(".recording-chunk")];
    expect(chunks.map((c) => c.querySelector(".recording-chunk-at")?.textContent)).toEqual([
      "00:00:00",
      "00:01:00",
      "00:02:00",
    ]);
    expect(chunks.map((c) => c.querySelector(".recording-chunk-status")?.textContent?.trim())).toEqual([
      "Transcribed",
      "Not transcribed · interrupted",
      "Transcribed",
    ]);
    // Only a chunk whose audio is kept can be played.
    expect(chunks[0]!.querySelector(".recording-chunk-play button")).not.toBeNull();
    expect(chunks[0]!.textContent).toContain("Audio kept until");
    expect(chunks[2]!.querySelector(".recording-chunk-play")).toBeNull();
    await click([...host.querySelectorAll("a")].find((a) => a.textContent === "Open the transcript"));
    expect(router.navigate).toHaveBeenCalledWith("/portal/doc/doc-1");
  });

  test("a recording that is gone says so", async () => {
    api.getRecordingChunks.mockRejectedValue(Object.assign(new Error("404"), { status: 404 }));
    await mount({ recordingId: ID });
    expect(text()).toContain("No recording here");
  });

  test("the owner says a speaker is them", async () => {
    api.setRecordingSpeaker.mockResolvedValue({ speakers: [speaker(1, { isSelf: true }), speaker(2)] });
    await mount({ recordingId: ID });
    await click(within(speakerRow(1), "This is me"));
    expect(api.setRecordingSpeaker).toHaveBeenCalledWith(ID, 1, { self: true });
    expect(speakerRow(1).querySelector(".recording-speaker-who")?.textContent).toBe("You");
    // A named speaker can be cleared; being them already, "This is me" is gone.
    expect(within(speakerRow(1), "Clear")).toBeDefined();
    expect(within(speakerRow(1), "This is me")).toBeUndefined();
  });

  test("a speaker recognised by the owner's voice says so and can be cleared", async () => {
    api.getRecordingSpeakers.mockResolvedValue({
      speakers: [speaker(1), speaker(2, { isSelf: true, selfMatched: true })],
    });
    api.setRecordingSpeaker.mockResolvedValue({ speakers: [speaker(1), speaker(2)] });
    await mount({ recordingId: ID });
    expect(speakerRow(2).querySelector(".recording-speaker-who")?.textContent).toBe(
      "You · recognised by your voice",
    );
    await click(within(speakerRow(2), "Clear"));
    expect(api.setRecordingSpeaker).toHaveBeenCalledWith(ID, 2, { clear: true });
    expect(speakerRow(2).querySelector(".recording-speaker-who")?.textContent).toBe("Not named yet");
  });

  describe("your voice", () => {
    const enrolled = {
      setting: "match",
      ready: true,
      minSpeechMs: 20_000,
      profile: { enrolledAt: "2026-03-01T10:00:00.000Z", speechMs: 34_000, current: true },
    };
    const panel = () => host.querySelector(".recording-self-voice") as HTMLElement | null;

    beforeEach(() => {
      api.listRecordings.mockResolvedValue({ recordings: [recording()] });
    });

    test("is not offered while the operator has not turned it on", async () => {
      await mount();
      expect(panel()).toBeNull();
      api.getSelfVoice.mockRejectedValue(Object.assign(new Error("404"), { status: 404 }));
      await mount();
      expect(panel()).toBeNull();
    });

    test("offers a passage to read and a clip to send, and enrols what is sent", async () => {
      api.getSelfVoice.mockResolvedValue({ ...enrolled, profile: null });
      api.enrollSelfVoice.mockResolvedValue(enrolled);
      await mount();
      expect(panel()!.textContent).toContain("never the audio");
      expect(panel()!.textContent).toContain("at least 20 seconds");
      expect(panel()!.querySelector(".recording-self-voice-passage")?.textContent).toContain("market");
      const input = panel()!.querySelector("input[type=file]") as HTMLInputElement;
      const clip = new Blob(["clip"], { type: "audio/mp4" });
      Object.defineProperty(input, "files", { value: [Object.assign(clip, { name: "me.m4a" })] });
      await act(async () => {
        input.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
      await settle();
      expect(api.enrollSelfVoice).toHaveBeenCalledWith(clip, "me.m4a");
      expect(panel()!.textContent).toContain("34 s of speech");
      expect(within(panel()!, "Delete my voice")).toBeDefined();
    });

    test("a refused clip says why", async () => {
      api.getSelfVoice.mockResolvedValue({ ...enrolled, profile: null });
      api.enrollSelfVoice.mockRejectedValue(
        Object.assign(new Error("422"), {
          status: 422,
          code: "SELF_VOICE_TOO_SHORT",
          serverMessage: "The recording holds 9 seconds of speech; read aloud for at least 20.",
        }),
      );
      await mount();
      const input = panel()!.querySelector("input[type=file]") as HTMLInputElement;
      Object.defineProperty(input, "files", { value: [new Blob(["x"])] });
      await act(async () => {
        input.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
      await settle();
      expect(panel()!.querySelector("[role=alert]")?.textContent).toContain("holds 9 seconds");
    });

    test("an enrolled voice can be deleted, after asking", async () => {
      api.getSelfVoice.mockResolvedValue(enrolled);
      api.deleteSelfVoice.mockResolvedValue(null);
      await mount();
      await click(within(panel()!, "Delete my voice"));
      await click(button("Delete"));
      expect(api.deleteSelfVoice).toHaveBeenCalledWith(undefined);
      expect(panel()!.textContent).toContain("Enrol your voice");
    });

    test("lists the voices enrolled on devices, each deleted on its own after asking", async () => {
      const onDevice = (deviceId: string, deviceName: string | null, current = true) => ({
        deviceId,
        deviceName,
        enrolledAt: "2026-03-01T10:00:00.000Z",
        speechMs: 28_000,
        current,
      });
      api.getSelfVoice.mockResolvedValue({
        ...enrolled,
        profiles: [
          { ...enrolled.profile, deviceId: null, deviceName: null },
          onDevice("phone-1", "Pixel"),
          onDevice("gone-2", null, false),
        ],
      });
      api.deleteSelfVoice.mockResolvedValue(null);
      await mount();
      const list = () => panel()!.querySelector(".recording-self-voice-devices") as HTMLElement;
      const rows = () => [...list().querySelectorAll("li")].map((li) => li.textContent);
      expect(rows()).toHaveLength(2);
      expect(rows()[0]).toContain("Pixel");
      expect(rows()[0]).toContain("28 s of speech");
      expect(rows()[1]).toContain("A removed device");
      expect(rows()[1]).toContain("Enrolled with another voice model");
      expect(rows()[1]).not.toContain("on that device");

      await click(list().querySelector("button[aria-label*='Pixel']") as HTMLElement);
      await click(within(host.querySelector("[role=dialog]") as HTMLElement, "Delete"));
      expect(api.deleteSelfVoice).toHaveBeenCalledWith("phone-1");
      expect(rows()).toHaveLength(1);
      // The voice enrolled here is untouched.
      expect(panel()!.textContent).toContain("34 s of speech");
    });

    test("a voice from another model asks to be enrolled again", async () => {
      api.getSelfVoice.mockResolvedValue({ ...enrolled, profile: { ...enrolled.profile, current: false } });
      await mount();
      expect(panel()!.textContent).toContain("Enrol again: your voice was enrolled with another voice model");
      await click(within(panel()!, "Enrol again"));
      expect(panel()!.querySelector(".recording-self-voice-passage")).not.toBeNull();
    });
  });

  describe("other voices", () => {
    const status = (voices: unknown[] = []) => ({
      setting: "match",
      ready: true,
      minSpeechMs: 20_000,
      voices,
    });
    const aunt = {
      id: "6f1c2a8e-0b1d-4f5e-9a37-2c4d6e8f0a1b",
      personId: null,
      name: "aunt",
      enrolledAt: "2026-03-01T10:00:00.000Z",
      speechMs: 24_000,
      current: true,
    };
    const panel = () => host.querySelector(".recording-known-voices") as HTMLElement | null;
    async function sendClip(name = "aunt.m4a") {
      const input = panel()!.querySelector("input[type=file]") as HTMLInputElement;
      const clip = Object.assign(new Blob(["clip"], { type: "audio/mp4" }), { name });
      Object.defineProperty(input, "files", { value: [clip] });
      await act(async () => {
        input.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
      await settle();
      return clip;
    }

    beforeEach(() => {
      api.listRecordings.mockResolvedValue({ recordings: [recording()] });
    });

    test("is not offered while the operator has not turned it on", async () => {
      await mount();
      expect(panel()).toBeNull();
      api.getKnownVoices.mockRejectedValue(Object.assign(new Error("404"), { status: 404 }));
      await mount();
      expect(panel()).toBeNull();
    });

    test("enrols a voice by name from a clip that person reads", async () => {
      api.getKnownVoices.mockResolvedValue(status());
      api.enrollKnownVoice.mockResolvedValue(aunt);
      await mount();
      await click(within(panel()!, "Add a voice…"));
      await click(within(panel()!, "Type a name…"));
      await type(panel()!.querySelector("input") as HTMLInputElement, "aunt");
      await act(async () => {
        panel()!.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      });
      await settle();
      expect(panel()!.textContent).toContain("Ask aunt to read this aloud");
      expect(panel()!.querySelector(".recording-self-voice-passage")?.textContent).toContain("market");
      const clip = await sendClip();
      expect(api.enrollKnownVoice).toHaveBeenCalledWith(clip, "aunt.m4a", { name: "aunt" }, undefined);
      const rows = [...panel()!.querySelectorAll(".recording-known-voice")];
      expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining("aunt")]);
    });

    test("enrols a voice linked to a person from People", async () => {
      api.getKnownVoices.mockResolvedValue(status());
      api.getPeople.mockResolvedValue({ people: [{ id: "person-7", canonicalName: "Maya" }] });
      api.enrollKnownVoice.mockResolvedValue({ ...aunt, personId: "person-7", name: "Maya" });
      await mount();
      await click(within(panel()!, "Add a voice…"));
      await click(within(panel()!, "Choose a person…"));
      await type(panel()!.querySelector("input") as HTMLInputElement, "Ma");
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
      });
      await settle();
      await click(within(panel()!, "Maya"));
      const clip = await sendClip();
      expect(api.enrollKnownVoice).toHaveBeenCalledWith(
        clip,
        "aunt.m4a",
        { personId: "person-7", name: "Maya" },
        undefined,
      );
      expect(panel()!.querySelector(".recording-known-voice")?.textContent).toContain("Maya, from People");
    });

    test("a refused clip says why", async () => {
      api.getKnownVoices.mockResolvedValue(status([aunt]));
      api.enrollKnownVoice.mockRejectedValue(
        Object.assign(new Error("422"), {
          status: 422,
          code: "VOICE_TOO_SHORT",
          serverMessage: "The recording holds 9 seconds of speech; read aloud for at least 20.",
        }),
      );
      await mount();
      await click(within(panel()!, "Enrol again"));
      await sendClip();
      expect(api.enrollKnownVoice).toHaveBeenCalledWith(
        expect.anything(),
        "aunt.m4a",
        { name: "aunt" },
        aunt.id,
      );
      expect(panel()!.querySelector("[role=alert]")?.textContent).toContain("holds 9 seconds");
    });

    test("a voice can be deleted, after asking, and one from another model asks to be enrolled again", async () => {
      api.getKnownVoices.mockResolvedValue(status([{ ...aunt, current: false }]));
      api.deleteKnownVoice.mockResolvedValue(null);
      await mount();
      expect(panel()!.textContent).toContain("enrol again: enrolled with another voice model");
      await click(within(panel()!, "Delete"));
      // The row's own button comes first; the confirmation's is the last one.
      const deletes = [...host.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Delete");
      await click(deletes.at(-1) as HTMLElement);
      expect(api.deleteKnownVoice).toHaveBeenCalledWith(aunt.id);
      expect(panel()!.querySelector(".recording-known-voice")).toBeNull();
    });
  });

  test("a speaker recognised by someone else's voice says so", async () => {
    api.getRecordingSpeakers.mockResolvedValue({
      speakers: [speaker(1, { name: "aunt", voiceMatched: true }), speaker(2)],
    });
    await mount({ recordingId: ID });
    expect(speakerRow(1).querySelector(".recording-speaker-who")?.textContent).toBe(
      "aunt · recognised by voice",
    );
  });

  test("the owner gives a speaker a plain name", async () => {
    api.setRecordingSpeaker.mockResolvedValue({ speakers: [speaker(1), speaker(2, { name: "Maya" })] });
    await mount({ recordingId: ID });
    await click(within(speakerRow(2), "Type a name…"));
    await type(speakerRow(2).querySelector("input") as HTMLInputElement, "  Maya ");
    await act(async () => {
      speakerRow(2).querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();
    expect(api.setRecordingSpeaker).toHaveBeenCalledWith(ID, 2, { name: "Maya" });
    expect(speakerRow(2).querySelector(".recording-speaker-who")?.textContent).toBe("Maya");
  });

  test("the owner picks a person for a speaker", async () => {
    api.getPeople.mockResolvedValue({ people: [{ id: "person-7", canonicalName: "Maya" }] });
    api.setRecordingSpeaker.mockResolvedValue({
      speakers: [speaker(1, { personId: "person-7", name: "Maya" }), speaker(2)],
    });
    await mount({ recordingId: ID });
    await click(within(speakerRow(1), "Choose a person…"));
    await type(speakerRow(1).querySelector("input") as HTMLInputElement, "May");
    await vi.waitFor(() => expect(api.getPeople).toHaveBeenCalledWith("May", 8));
    await settle();
    await click(within(speakerRow(1), "Maya"));
    expect(api.setRecordingSpeaker).toHaveBeenCalledWith(ID, 1, { personId: "person-7" });
    expect(speakerRow(1).textContent).toContain("Maya, from People");
  });

  test("a refused mapping is shown on the speaker's row", async () => {
    api.setRecordingSpeaker.mockRejectedValue(Object.assign(new Error("400"), { serverMessage: "no such person" }));
    await mount({ recordingId: ID });
    await click(within(speakerRow(1), "This is me"));
    expect(speakerRow(1).querySelector("[role=alert]")?.textContent).toBe("no such person");
  });

  test("kept audio is fetched and played on demand", async () => {
    api.getRecordingChunkAudio.mockResolvedValue(new Blob(["audio"], { type: "audio/aac" }));
    await mount({ recordingId: ID });
    await click(host.querySelector(".recording-chunk-play button") as HTMLButtonElement);
    expect(api.getRecordingChunkAudio).toHaveBeenCalledWith(ID, 0);
    expect(host.querySelector("audio.recording-chunk-audio")?.getAttribute("src")).toMatch(/^blob:/);
  });

  test("audio deleted meanwhile says it is gone", async () => {
    api.getRecordingChunkAudio.mockRejectedValue(Object.assign(new Error("404"), { status: 404 }));
    await mount({ recordingId: ID });
    await click(host.querySelector(".recording-chunk-play button") as HTMLButtonElement);
    expect(host.querySelector(".recording-chunk-error")?.textContent).toBe("The audio is gone.");
  });

  test("deleting asks first, then returns to the list", async () => {
    api.deleteRecording.mockResolvedValue(null);
    await mount({ recordingId: ID });
    await click(button("Delete recording"));
    expect(api.deleteRecording).not.toHaveBeenCalled();
    expect(text()).toContain("Delete this recording?");
    await click(button("Delete"));
    expect(api.deleteRecording).toHaveBeenCalledWith(ID);
    expect(router.navigate).toHaveBeenCalledWith("/portal/recordings");
  });
  describe("also present", () => {
    const present = () => host.querySelector(".recording-present") as HTMLElement;
    const chips = () =>
      [...present().querySelectorAll(".recording-participant")].map((li) => li.textContent?.replace("×", "").trim());
    const DAVID = { key: "person:p-david", personId: "p-david", name: "David Lin" };
    const SARAH = { key: "name:sarah mendez", personId: null, name: "Sarah Mendez" };

    test("lists who was there without a turn, and says how to add someone when nobody is", async () => {
      await mount({ recordingId: ID });
      expect(present().textContent).toContain("No one added.");
      api.getRecordingSpeakers.mockResolvedValue({ speakers: [speaker(1)], participants: [DAVID, SARAH] });
      await mount({ recordingId: "other" });
      expect(chips()).toEqual(["David Lin, from People", "Sarah Mendez"]);
    });

    test("the owner adds a person from People", async () => {
      api.getPeople.mockResolvedValue({ people: [{ id: "p-david", canonicalName: "David Lin" }] });
      api.addRecordingParticipant.mockResolvedValue({ participants: [DAVID] });
      await mount({ recordingId: ID });
      await click(within(present(), "Add a person…"));
      await type(present().querySelector("input") as HTMLInputElement, "Dav");
      await vi.waitFor(() => expect(api.getPeople).toHaveBeenCalledWith("Dav", 8));
      await settle();
      await click(within(present(), "David Lin"));
      expect(api.addRecordingParticipant).toHaveBeenCalledWith(ID, { personId: "p-david" });
      expect(chips()).toEqual(["David Lin, from People"]);
      // Adding someone can settle a calendar suggestion, so they are read again.
      expect(api.getRecordingSuggestions).toHaveBeenCalledTimes(2);
    });

    test("the owner adds a plain name and removes someone", async () => {
      api.getRecordingSpeakers.mockResolvedValue({ speakers: [speaker(1)], participants: [DAVID] });
      api.addRecordingParticipant.mockResolvedValue({ participants: [DAVID, SARAH] });
      api.removeRecordingParticipant.mockResolvedValue({ participants: [SARAH] });
      await mount({ recordingId: ID });
      await click(within(present(), "Type a name…"));
      await type(present().querySelector("input") as HTMLInputElement, " Sarah Mendez ");
      await act(async () => {
        present().querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      });
      await settle();
      expect(api.addRecordingParticipant).toHaveBeenCalledWith(ID, { name: "Sarah Mendez" });
      expect(chips()).toEqual(["David Lin, from People", "Sarah Mendez"]);

      await click(present().querySelector('[data-key="person:p-david"] .recording-participant-remove') as HTMLButtonElement);
      expect(api.removeRecordingParticipant).toHaveBeenCalledWith(ID, "person:p-david");
      expect(chips()).toEqual(["Sarah Mendez"]);
    });

    test("a calendar attendee is offered as present, and a refusal is shown", async () => {
      const PRIYA = {
        key: "person:p-priya",
        kind: "person",
        source: "calendar",
        speaker: null,
        personId: "p-priya",
        name: "Priya",
        evidence: "Weekly sync",
      };
      api.getRecordingSuggestions.mockResolvedValue({ suggestions: [PRIYA] });
      api.addRecordingParticipant.mockRejectedValue(Object.assign(new Error("400"), { serverMessage: "no such person" }));
      await mount({ recordingId: ID });
      const offer = present().querySelector(".recording-suggestion-accept") as HTMLButtonElement;
      expect(offer.textContent).toBe("Priya");
      await click(offer);
      expect(api.addRecordingParticipant).toHaveBeenCalledWith(ID, { personId: "p-priya" });
      expect(present().querySelector("[role=alert]")?.textContent).toBe("no such person");
    });
  });

  describe("suggestions", () => {
    const TITLE = { key: "title:doc-sync", kind: "title", source: "calendar", title: "Weekly sync", documentId: "doc-sync" };
    const PRIYA = {
      key: "person:p-priya",
      kind: "person",
      source: "calendar",
      speaker: null,
      personId: "p-priya",
      name: "Priya",
      evidence: "Weekly sync",
    };
    const JAMIE = { ...PRIYA, key: "person:p-jamie", personId: "p-jamie", name: "Jamie" };
    const offered = (n: number) =>
      [...speakerRow(n).querySelectorAll(".recording-suggestion-accept")].map((b) => b.textContent);

    test("each unnamed speaker is offered the meeting's attendees", async () => {
      api.getRecordingSuggestions.mockResolvedValue({ suggestions: [JAMIE, PRIYA] });
      await mount({ recordingId: ID });
      expect(offered(1)).toEqual(["Jamie", "Priya"]);
      expect(offered(2)).toEqual(["Jamie", "Priya"]);
      expect(speakerRow(1).querySelector(".recording-suggestion-why")?.textContent).toBe("On your calendar: Weekly sync");
    });

    test("a named speaker is offered nothing", async () => {
      api.getRecordingSpeakers.mockResolvedValue({ speakers: [speaker(1, { isSelf: true }), speaker(2)] });
      api.getRecordingSuggestions.mockResolvedValue({ suggestions: [PRIYA] });
      await mount({ recordingId: ID });
      expect(offered(1)).toEqual([]);
      expect(offered(2)).toEqual(["Priya"]);
    });

    test("accepting a person names the speaker, then the suggestions are read again", async () => {
      api.getRecordingSuggestions.mockResolvedValueOnce({ suggestions: [JAMIE, PRIYA] }).mockResolvedValue({ suggestions: [PRIYA] });
      api.setRecordingSpeaker.mockResolvedValue({
        speakers: [speaker(1), speaker(2, { personId: "p-jamie", name: "Jamie" })],
      });
      await mount({ recordingId: ID });
      await click(within(speakerRow(2), "Jamie"));
      expect(api.setRecordingSpeaker).toHaveBeenCalledWith(ID, 2, { personId: "p-jamie" });
      expect(api.getRecordingSuggestions).toHaveBeenCalledTimes(2);
      expect(speakerRow(2).textContent).toContain("Jamie, from People");
      expect(offered(2)).toEqual([]);
      expect(offered(1)).toEqual(["Priya"]);
    });

    test("dismissing a suggestion stops it being offered", async () => {
      api.getRecordingSuggestions.mockResolvedValueOnce({ suggestions: [JAMIE, PRIYA] }).mockResolvedValue({ suggestions: [JAMIE] });
      api.dismissRecordingSuggestion.mockResolvedValue(null);
      await mount({ recordingId: ID });
      await click(speakerRow(1).querySelector('[data-key="person:p-priya"] .recording-suggestion-dismiss') as HTMLButtonElement);
      expect(api.dismissRecordingSuggestion).toHaveBeenCalledWith(ID, "person:p-priya");
      expect(offered(1)).toEqual(["Jamie"]);
      expect(offered(2)).toEqual(["Jamie"]);
    });

    test("the calendar's title is offered under the recording's own, and accepted", async () => {
      api.getRecordingSuggestions.mockResolvedValueOnce({ suggestions: [TITLE] }).mockResolvedValue({ suggestions: [] });
      api.setRecordingTitle.mockResolvedValue(recording({ title: "Weekly sync" }));
      await mount({ recordingId: ID });
      expect(host.querySelector(".recording-title-suggestion")?.textContent).toContain("Your calendar had Weekly sync at this time.");
      await click(button("Use this title"));
      expect(api.setRecordingTitle).toHaveBeenCalledWith(ID, "Weekly sync");
      expect(host.querySelector("h1")?.textContent).toBe("Weekly sync");
      expect(host.querySelector(".recording-title-suggestion")).toBeNull();
    });

    test("suggestions that cannot be read leave the page as it is", async () => {
      api.getRecordingSuggestions.mockRejectedValue(new Error("503"));
      await mount({ recordingId: ID });
      expect(host.querySelector("h1")?.textContent).toBe("Planning the move");
      expect(host.querySelector(".recording-suggestions")).toBeNull();
      expect(host.querySelector(".privacy-banner.error")).toBeNull();
    });
  });

  describe("an all-day recording split into conversations", () => {
    const conversation = (n: number, overrides: Record<string, unknown> = {}) => ({
      n,
      title: `Conversation ${n}`,
      titled: false,
      startedAt: n === 1 ? START : "2026-03-02T09:03:00.000Z",
      endedAt: n === 1 ? "2026-03-02T09:00:07.000Z" : "2026-03-02T09:03:14.000Z",
      documentId: `doc-${n}`,
      ...overrides,
    });
    const split = (overrides: Record<string, unknown> = {}) =>
      recording({
        state: "recording",
        documentId: "doc-1",
        conversations: [conversation(1), conversation(2)],
        ...overrides,
      });
    const section = (n: number) =>
      host.querySelector(`.recording-conversation[data-conversation="${n}"]`) as HTMLElement;

    beforeEach(() => {
      api.getRecordingChunks.mockResolvedValue({ recording: split(), chunks: CHUNKS });
      api.getRecordingSpeakers.mockResolvedValue({
        speakers: [
          speaker(1, { conversation: 1 }),
          speaker(2, { conversation: 1 }),
          speaker(3, { conversation: 2 }),
        ],
      });
    });

    test("each conversation has its own section, transcript and speakers", async () => {
      await mount({ recordingId: ID });
      expect([...host.querySelectorAll(".recording-conversation h2")].map((h) => h.textContent)).toEqual([
        "Conversation 1",
        "Conversation 2",
      ]);
      expect([...section(1).querySelectorAll(".recording-speaker")].map((r) => r.getAttribute("data-speaker"))).toEqual(["1", "2"]);
      expect([...section(2).querySelectorAll(".recording-speaker")].map((r) => r.getAttribute("data-speaker"))).toEqual(["3"]);
      expect(section(2).querySelector("a")?.getAttribute("href")).toBe("/portal/doc/doc-2");
      expect(section(1).querySelector(".recording-conversation-span")?.textContent).toContain("· 7 s");
      // No transcript for the whole recording: each conversation has its own.
      expect(host.querySelector(".recording-detail > .recording-actions a")).toBeNull();
      expect(text()).toContain("The conversation going on now is written once it has been quiet for a while.");
      expect(api.getRecordingSuggestions).toHaveBeenCalledWith(ID, 1);
      expect(api.getRecordingSuggestions).toHaveBeenCalledWith(ID, 2);
    });

    test("a conversation takes the calendar's title for its own time", async () => {
      const title = { key: "c2:title:doc-9", kind: "title", source: "calendar", title: "Facilities sync", documentId: "doc-9" };
      api.getRecordingSuggestions.mockImplementation(async (_id: string, n?: number) => ({
        suggestions: n === 2 ? [title] : [],
      }));
      api.setRecordingConversationTitle.mockResolvedValue(
        split({ conversations: [conversation(1), conversation(2, { title: "Facilities sync", titled: true })] }),
      );
      await mount({ recordingId: ID });
      expect(section(1).querySelector(".recording-title-suggestion")).toBeNull();
      await click(within(section(2), "Use this title"));
      expect(api.setRecordingConversationTitle).toHaveBeenCalledWith(ID, 2, "Facilities sync");
      expect(section(2).querySelector("h2")?.textContent).toBe("Facilities sync");
      expect(section(2).querySelector(".recording-title-suggestion")).toBeNull();
    });

    test("the list says how many conversations a recording became", async () => {
      api.listRecordings.mockResolvedValue({ recordings: [split()] });
      await mount();
      expect(text()).toContain("2 conversations");
    });
  });
});
