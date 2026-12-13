// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The voices of people other than the owner — family members, say — that the
 * owner enrolled (`inference.recordings.knownVoices`), each from a clip that
 * person read aloud and linked to a person in Omnesis or to a name. Only one
 * mean vector per voice is kept, never the clip.
 *
 * Writes run one at a time in their own queue, and an enrolment is admitted
 * again at its write: one whose voice was deleted, switched off or enrolled
 * again while its clip was being read stores nothing, so an older clip never
 * brings back a voice the owner removed.
 *
 * `profiles` hands the recording service the voices to look for in a
 * session's new speakers; the service matches them together with the owner's.
 */

import { randomUUID } from "node:crypto";
import { createLogger } from "@omnesis/core";
import { getPersonNames } from "../data/repositories/PersonRepository.js";
import {
  MIN_ENROLMENT_SPEECH_MS,
  readEnrolmentClip,
  type ClipRefusal,
  type VoiceSetting,
} from "./enrolment.js";
import {
  getRecordingKnownVoice,
  listRecordingKnownVoices,
  rejectedRecordingVoices,
  type RecordingKnownVoice,
} from "./storage.js";
import type { EnrolledVoice, VoiceSeparator } from "./voices/voices.js";
import type { WriteGate } from "../write-gate.js";
import type Database from "better-sqlite3";

const log = createLogger("gateway:recordings");

/** Who an enrolled voice of someone other than the owner belongs to. */
export type KnownVoiceIdentity = { personId: string } | { name: string };

/** What the owner sees of one enrolled voice of someone else. */
export interface KnownVoiceView {
  id: string;
  personId: string | null;
  /** The person's name, or the name given; null for a person no longer in Omnesis. */
  name: string | null;
  enrolledAt: string;
  speechMs: number;
  /** False when it came from another voice model than the one in use: enrol again. */
  current: boolean;
}

/** What the owner sees of the voices of others they enrolled. */
export interface KnownVoicesStatus {
  setting: VoiceSetting;
  /** Whether voices can be separated now: speakers are told apart and the models are ready. */
  ready: boolean;
  /** The least speech an enrolment clip must hold, ms. */
  minSpeechMs: number;
  voices: KnownVoiceView[];
}

export type EnrollKnownVoiceOutcome =
  | { kind: "enrolled"; voice: KnownVoiceView }
  /** The setting is off. */
  | { kind: "off" }
  | ClipRefusal
  /** The person named is not in Omnesis. */
  | { kind: "no-such-person" }
  /** The voice to enrol again does not exist. */
  | { kind: "missing" }
  /**
   * The voice was deleted, the setting switched off, or a later enrolment of
   * the same voice stored while this clip was being read: nothing was stored.
   */
  | { kind: "superseded" };

export interface KnownVoicesDeps {
  writeGate: Pick<WriteGate, "setRecordingKnownVoice" | "deleteRecordingKnownVoices">;
  readDb: Database.Database;
  /** The voice separator, or null while speakers are not told apart. */
  voices: () => VoiceSeparator | null;
  /** `inference.recordings.knownVoices`, read on every use. */
  setting: () => VoiceSetting;
  /**
   * False while voices must not be written, such as while a restored library
   * waits for its review. Deleting a voice on request still goes ahead.
   */
  writable?: () => boolean;
  now: () => Date;
}

export class KnownVoices {
  /** Times every voice was deleted by the setting going off. */
  private revocations = 0;
  /** Enrolments started so far, numbered in order. */
  private enrolments = 0;
  /** For each voice, the number of the enrolment stored last. */
  private readonly stored = new Map<string, number>();
  /** The tail of the writes, which run one at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: KnownVoicesDeps) {}

  status(): KnownVoicesStatus {
    const separator = this.deps.voices();
    return {
      setting: this.setting(),
      ready: separator !== null,
      minSpeechMs: MIN_ENROLMENT_SPEECH_MS,
      voices: this.views(listRecordingKnownVoices(this.deps.readDb), separator),
    };
  }

  /**
   * Enrol someone's voice from a clip of them reading aloud, as `who`: a new
   * voice, or the voice `voiceId` enrolled again (its clip and its person or
   * name replaced).
   */
  async enroll(
    audio: Uint8Array,
    mimeType: string,
    who: KnownVoiceIdentity,
    voiceId?: string,
  ): Promise<EnrollKnownVoiceOutcome> {
    if (this.setting() !== "match") return { kind: "off" };
    if ("personId" in who && !this.personExists(who.personId)) return { kind: "no-such-person" };
    if (voiceId !== undefined && !getRecordingKnownVoice(this.deps.readDb, voiceId)) {
      return { kind: "missing" };
    }
    const separator = this.deps.voices();
    if (!separator || !this.writable()) return { kind: "unavailable" };
    const admitted = { revocations: this.revocations, enrolment: ++this.enrolments };
    const clip = await readEnrolmentClip(separator, audio, mimeType, () => this.writable());
    if (!this.writable()) return { kind: "unavailable" };
    if (clip.kind !== "voice") return clip;
    const id = voiceId ?? randomUUID();
    return this.inQueue(async (): Promise<EnrollKnownVoiceOutcome> => {
      if (this.setting() !== "match") return { kind: "off" };
      if (!this.writable()) return { kind: "unavailable" };
      if (
        this.revocations !== admitted.revocations ||
        (voiceId !== undefined && !getRecordingKnownVoice(this.deps.readDb, voiceId)) ||
        (this.stored.get(id) ?? 0) > admitted.enrolment
      ) {
        log.info("Voice enrolment not stored: the voice was deleted or enrolled again meanwhile");
        return { kind: "superseded" };
      }
      const voice: RecordingKnownVoice = {
        id,
        personId: "personId" in who ? who.personId : null,
        name: "name" in who ? who.name : null,
        model: separator.model,
        vector: clip.vector,
        speechMs: clip.speechMs,
        enrolledAt: this.deps.now().toISOString(),
      };
      await this.deps.writeGate.setRecordingKnownVoice(voice);
      this.stored.set(id, admitted.enrolment);
      log.info(
        `Enrolled a known voice: ${Math.round(clip.speechMs / 1000)}s of speech (${separator.model})`,
      );
      return { kind: "enrolled", voice: this.views([voice], separator)[0]! };
    });
  }

  /** Delete one voice; false when there was no such voice. */
  delete(id: string): Promise<boolean> {
    return this.inQueue(async () => {
      const deleted = (await this.deps.writeGate.deleteRecordingKnownVoices(id)) > 0;
      if (deleted) log.info("Deleted a known voice");
      return deleted;
    });
  }

  /**
   * The operator changed the setting to `setting`. Switched off, every voice
   * is deleted and every enrolment under way is refused, even one that
   * finishes after it is switched on again; the caller reports each change as
   * it takes effect, as for the owner's voice.
   */
  async settingChanged(setting: VoiceSetting): Promise<void> {
    if (setting !== "match") await this.deleteAll();
  }

  /** Delete every voice while the setting is off: a pass's catch-up for a change it missed. */
  async sweep(): Promise<void> {
    if (!this.writable()) return;
    if (this.setting() === "off" && listRecordingKnownVoices(this.deps.readDb).length > 0) {
      await this.deleteAll();
    }
  }

  /**
   * The voices to look for among a session's new speakers: those of the
   * separator's model, not undone by the owner in this session, and not
   * linked to a person no longer in Omnesis. Empty while the setting is off.
   */
  profiles(sessionId: string, separator: VoiceSeparator): EnrolledVoice<{ voiceId: string }>[] {
    if (this.setting() !== "match") return [];
    const rejected = rejectedRecordingVoices(this.deps.readDb, sessionId);
    const voices = listRecordingKnownVoices(this.deps.readDb).filter(
      (v) => v.model === separator.model && !rejected.has(v.id),
    );
    const people = getPersonNames(
      this.deps.readDb,
      voices.flatMap((v) => (v.personId ? [v.personId] : [])),
    );
    return voices
      .filter((v) => !v.personId || people.has(v.personId))
      .map((v) => ({ key: { voiceId: v.id }, vector: v.vector }));
  }

  private deleteAll(): Promise<number> {
    // Counted at once, so an enrolment not yet at its write sees it.
    this.revocations++;
    return this.inQueue(async () => {
      const deleted = await this.deps.writeGate.deleteRecordingKnownVoices();
      if (deleted > 0) log.info(`Deleted ${deleted} known voices`);
      return deleted;
    });
  }

  private inQueue<T>(op: () => Promise<T>): Promise<T> {
    const run = this.queue.then(op);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private setting(): VoiceSetting {
    return this.deps.setting() === "match" ? "match" : "off";
  }

  private writable(): boolean {
    return this.deps.writable?.() ?? true;
  }

  private personExists(personId: string): boolean {
    return getPersonNames(this.deps.readDb, [personId]).has(personId);
  }

  private views(
    voices: readonly RecordingKnownVoice[],
    separator: VoiceSeparator | null,
  ): KnownVoiceView[] {
    const names = getPersonNames(
      this.deps.readDb,
      voices.flatMap((v) => (v.personId ? [v.personId] : [])),
    );
    return voices.map((v) => ({
      id: v.id,
      personId: v.personId,
      name: v.personId ? (names.get(v.personId) ?? null) : v.name,
      enrolledAt: v.enrolledAt,
      speechMs: v.speechMs,
      // Without a separator nothing is compared, so nothing says it is stale.
      current: separator === null || separator.model === v.model,
    }));
  }
}
