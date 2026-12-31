// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * The shapes the Beeper Client API hands back, validated where they enter the
 * package. The authority is the OpenAPI document the running app serves at
 * `/v1/spec`; these schemas require only what a document needs and tolerate
 * every optional field being absent, as the spec says it may be.
 *
 * Every row of a list is parsed on its own, so one malformed chat or message
 * is skipped and counted rather than failing the page it arrived on.
 */

import { z } from "zod";
import type { TranscriptionPlaceholderState } from "@omnesis/core";

const timestamp = z
  .string()
  .refine((value) => Number.isFinite(Date.parse(value)), "not a timestamp");

/** A person as Beeper describes one: an account's own user, a participant, a sender. */
const userSchema = z.object({
  id: z.string().min(1),
  username: z.string().nullish(),
  phoneNumber: z.string().nullish(),
  email: z.string().nullish(),
  fullName: z.string().nullish(),
  isSelf: z.boolean().nullish(),
  isNetworkBot: z.boolean().nullish(),
});
export type BeeperUser = z.infer<typeof userSchema>;

/**
 * The states an account connected in Beeper can be in. Kept open: a state this
 * build has not seen is treated as one that needs a look, never as a failure
 * to parse the account.
 */
export const HEALTHY_ACCOUNT_STATES: ReadonlySet<string> = new Set([
  "connected",
  "connecting",
  "backfilling",
]);

export const accountSchema = z.object({
  accountID: z.string().min(1),
  network: z.string().nullish(),
  bridge: z
    .object({
      id: z.string().nullish(),
      type: z.string().nullish(),
      provider: z.string().nullish(),
    })
    .nullish(),
  user: userSchema.nullish(),
  status: z.string().nullish(),
  statusText: z.string().nullish(),
});
export type BeeperAccount = z.infer<typeof accountSchema>;

const transcriptionSchema = z.object({ transcription: z.string() });

const attachmentSchema = z.object({
  /** Usually the `mxc://` address Beeper serves the file at. */
  id: z.string().nullish(),
  srcURL: z.string().nullish(),
  type: z.string().nullish(),
  mimeType: z.string().nullish(),
  fileName: z.string().nullish(),
  fileSize: z.number().nullish(),
  isGif: z.boolean().nullish(),
  isSticker: z.boolean().nullish(),
  isVoiceNote: z.boolean().nullish(),
  duration: z.number().nullish(),
  transcription: transcriptionSchema.nullish(),
});
export type BeeperAttachment = z.infer<typeof attachmentSchema> & {
  /** Why a recording Omnesis transcribes shows no words. Never on the wire. */
  placeholder?: TranscriptionPlaceholderState;
};

const reactionSchema = z.object({
  reactionKey: z.string().min(1),
  participantID: z.string().nullish(),
});

export const messageSchema = z.object({
  id: z.string().min(1),
  chatID: z.string().nullish(),
  senderID: z.string().nullish(),
  senderName: z.string().nullish(),
  timestamp,
  sortKey: z.string().nullish(),
  type: z.string().nullish(),
  text: z.string().nullish(),
  fullTitle: z.string().nullish(),
  editedTimestamp: z.string().nullish(),
  isSender: z.boolean().nullish(),
  isHidden: z.boolean().nullish(),
  isDeleted: z.boolean().nullish(),
  linkedMessageID: z.string().nullish(),
  // Parsed leniently below: one odd attachment or reaction costs itself only.
  attachments: z.array(z.unknown()).nullish(),
  reactions: z.array(z.unknown()).nullish(),
});

export interface BeeperMessage {
  id: string;
  senderID?: string;
  senderName?: string;
  /** Epoch milliseconds. */
  time: number;
  sortKey?: string;
  type?: string;
  text?: string;
  fullTitle?: string;
  edited: boolean;
  isSender: boolean;
  isHidden: boolean;
  isDeleted: boolean;
  linkedMessageID?: string;
  attachments: BeeperAttachment[];
  /** Reaction keys in the order Beeper listed them, one per reacting participant. */
  reactions: string[];
}

export function parseMessage(value: unknown): BeeperMessage | null {
  const parsed = messageSchema.safeParse(value);
  if (!parsed.success) return null;
  const raw = parsed.data;
  const attachments: BeeperAttachment[] = [];
  for (const item of raw.attachments ?? []) {
    const attachment = attachmentSchema.safeParse(item);
    if (attachment.success) attachments.push(attachment.data);
  }
  const reactions: string[] = [];
  for (const item of raw.reactions ?? []) {
    const reaction = reactionSchema.safeParse(item);
    if (reaction.success) reactions.push(reaction.data.reactionKey);
  }
  return {
    id: raw.id,
    senderID: raw.senderID ?? undefined,
    senderName: raw.senderName ?? undefined,
    time: Date.parse(raw.timestamp),
    sortKey: raw.sortKey ?? undefined,
    type: raw.type ?? undefined,
    text: raw.text ?? undefined,
    fullTitle: raw.fullTitle ?? undefined,
    edited: !!raw.editedTimestamp,
    isSender: raw.isSender === true,
    isHidden: raw.isHidden === true,
    isDeleted: raw.isDeleted === true,
    linkedMessageID: raw.linkedMessageID ?? undefined,
    attachments,
    reactions,
  };
}

const labelSchema = z.object({ id: z.string().nullish(), name: z.string() });

export const chatSchema = z.object({
  id: z.string().min(1),
  accountID: z.string().min(1),
  network: z.string().nullish(),
  title: z.string().nullish(),
  type: z.string().nullish(),
  participants: z
    .object({
      items: z.array(z.unknown()).nullish(),
      hasMore: z.boolean().nullish(),
      total: z.number().nullish(),
    })
    .nullish(),
  lastActivity: z.string().nullish(),
  isArchived: z.boolean().nullish(),
  isMuted: z.boolean().nullish(),
  isPinned: z.boolean().nullish(),
  isLowPriority: z.boolean().nullish(),
  labels: z.array(z.unknown()).nullish(),
  merge: z.object({ chatIDs: z.array(z.string()).nullish() }).nullish(),
  mergedIntoChatID: z.string().nullish(),
});

export interface BeeperChat {
  id: string;
  accountID: string;
  network?: string;
  title?: string;
  isGroup: boolean;
  participants: BeeperUser[];
  /** Whether Beeper holds more participants than it returned. */
  participantsTruncated: boolean;
  /** Epoch milliseconds of the last activity, when Beeper reported one. */
  lastActivity?: number;
  isArchived: boolean;
  isMuted: boolean;
  isPinned: boolean;
  isLowPriority: boolean;
  labels: string[];
  /**
   * The member chats of a merged chat. A merged chat groups one person's
   * conversations across networks and holds no messages of its own.
   */
  memberChatIDs?: string[];
}

export function parseChat(value: unknown): BeeperChat | null {
  const parsed = chatSchema.safeParse(value);
  if (!parsed.success) return null;
  const raw = parsed.data;
  const participants: BeeperUser[] = [];
  for (const item of raw.participants?.items ?? []) {
    const user = userSchema.safeParse(item);
    if (user.success) participants.push(user.data);
  }
  const labels: string[] = [];
  for (const item of raw.labels ?? []) {
    const label = labelSchema.safeParse(item);
    if (label.success && label.data.name.trim()) labels.push(label.data.name.trim());
  }
  const activity = raw.lastActivity ? Date.parse(raw.lastActivity) : NaN;
  const members = raw.merge?.chatIDs?.filter((id) => id.length > 0);
  return {
    id: raw.id,
    accountID: raw.accountID,
    network: raw.network?.trim() || undefined,
    title: raw.title?.trim() || undefined,
    isGroup: raw.type === "group",
    participants,
    participantsTruncated: raw.participants?.hasMore === true,
    lastActivity: Number.isFinite(activity) ? activity : undefined,
    isArchived: raw.isArchived === true,
    isMuted: raw.isMuted === true,
    isPinned: raw.isPinned === true,
    isLowPriority: raw.isLowPriority === true,
    labels,
    ...(raw.merge ? { memberChatIDs: members ?? [] } : {}),
  };
}

/** The envelope every list endpoint answers with. */
export const listEnvelopeSchema = z.object({
  items: z.array(z.unknown()),
  hasMore: z.boolean().nullish(),
  oldestCursor: z.string().nullish(),
  newestCursor: z.string().nullish(),
});

/**
 * Where a message found by `GET /v1/messages/search` is: the chat and account
 * it belongs to and when it was sent. The search finds messages a chat's
 * activity does not show, such as a reply posted only in a thread.
 */
export interface BeeperMessageHit {
  chatId: string;
  accountId?: string;
  /** Epoch milliseconds. */
  time: number;
}

const messageHitSchema = z.object({
  chatID: z.string().min(1),
  accountID: z.string().nullish(),
  timestamp,
});

export function parseMessageHit(value: unknown): BeeperMessageHit | null {
  const parsed = messageHitSchema.safeParse(value);
  if (!parsed.success) return null;
  const time = Date.parse(parsed.data.timestamp);
  if (!Number.isFinite(time)) return null;
  return {
    chatId: parsed.data.chatID,
    ...(parsed.data.accountID ? { accountId: parsed.data.accountID } : {}),
    time,
  };
}

export interface ListPage<T> {
  items: T[];
  /** Rows present but unreadable, skipped. */
  skipped: number;
  hasMore: boolean;
  /** The cursor that continues toward older rows. */
  oldestCursor?: string;
}

/** What `GET /v1/info` says of the server, as far as a sign-in needs it. */
export const serverInfoSchema = z.object({
  app: z.object({ name: z.string().nullish(), version: z.string().nullish() }).nullish(),
  endpoints: z.object({
    oauth: z.object({
      authorization_endpoint: z.string().url(),
      token_endpoint: z.string().url(),
      registration_endpoint: z.string().url(),
    }),
  }),
});
export type BeeperServerInfo = z.infer<typeof serverInfoSchema>;

/**
 * The pacing and paging the source applies, in one place. The API is a local
 * server reading a local store, so these bound the work of one `sync()` call
 * rather than protect a remote quota; tests override them.
 */
export interface BeeperTuning {
  /** Chats asked of one `GET /v1/chats` call (the API allows 1 to 200). */
  listPageSize: number;
  /** Chats read in one `sync()` call before the cursor is handed back. */
  chatsPerCall: number;
  /** Most message pages read for one chat in one cycle; older history past it is left out. */
  maxMessagePagesPerChat: number;
  /** Longest run of empty "still loading" pages waited out for one chat's older history. */
  maxHistoryWaits: number;
  /** Pause before asking again for history Beeper is still loading. */
  historyWaitMs: number;
  /** Participants asked for when a chat is read (the API allows up to 500). */
  maxParticipants: number;
  /**
   * Most pages of recent messages searched in one cycle (the API returns at
   * most 20 messages a page). Past it, a chat whose only new messages are
   * older than what was searched waits for its next activity.
   */
  maxSearchPages: number;
  /** Most replied-to messages fetched for one chat when they fall before the days read. */
  maxParentsPerChat: number;
  /** Longest one request may take. */
  requestTimeoutMs: number;
  /** Longest one file may take: Beeper may have to fetch it from the network first. */
  downloadTimeoutMs: number;
  /** Voice notes, and as many other files, read in one `sync()` call. */
  filesPerCall: number;
  /**
   * Files read in one cycle once its chats are read. The rest wait for the
   * next cycle, so a long backlog never holds back new messages.
   */
  filesPerCycle: number;
}

export const DEFAULT_TUNING: BeeperTuning = {
  listPageSize: 50,
  chatsPerCall: 5,
  maxMessagePagesPerChat: 2_000,
  maxHistoryWaits: 15,
  historyWaitMs: 500,
  maxParticipants: 200,
  maxSearchPages: 50,
  maxParentsPerChat: 20,
  requestTimeoutMs: 30_000,
  downloadTimeoutMs: 120_000,
  filesPerCall: 10,
  filesPerCycle: 200,
};

/** First-sync history window, in days, when the operator sets none. */
export const DEFAULT_HISTORY_DAYS = 365;

/**
 * How far below the last cycle's newest activity the next cycle still looks.
 * A bridge can deliver a message late under its original timestamp, which
 * lands a chat's activity behind a watermark that has already passed it.
 */
export const LATE_ARRIVAL_WINDOW_MS = 24 * 60 * 60 * 1000;

export const DAY_MS = 86_400_000;

/** UTC calendar day (`YYYY-MM-DD`) of an instant. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Epoch milliseconds at which a UTC day begins. */
export function utcDayStart(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}

export function chatDayExternalId(chatId: string, day: string): string {
  return `${chatId}:${day}`;
}
