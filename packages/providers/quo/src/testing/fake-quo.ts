// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * An in-memory Quo API (version `2026-03-30`) for tests and the synthetic
 * twin: the endpoints both sources read, with the `createdAt` range filters
 * (exclusive for messages, inclusive for calls), newest-first order, cursor
 * paging, the call list's optional sections and the error envelope they rely
 * on.
 * Every default value in it is invented, and every number is in the
 * fictional +1 (555) 010-0xxx range.
 */

import type { PublicFetch } from "../public-fetch.js";

export const FAKE_API_KEY = "quo-test-key-0123456789";
export const FAKE_ORG_ID = "ORnorthstar01";
export const FAKE_ORG_NAME = "Studio Northstar";

/** The workspace's own numbers. */
export const MAIN_LINE = { id: "PNmainline01", phoneNumber: "+15550100100", name: "Main line" };
export const SUPPORT_LINE = { id: "PNsupport02", phoneNumber: "+15550100200", name: "Support" };

/** Outside parties. */
export const MAYA = "+15550100111";
export const JAMIE = "+15550100122";
export const DAVID = "+15550100133";

/** One of the workspace's own numbers, as `/phone-numbers` lists it. */
export interface FakePhoneNumber {
  id: string;
  phoneNumber: string;
  name: string;
}

/** The workspace a fake serves; each field defaults to the invented one above. */
export interface FakeQuoOptions {
  apiKey?: string;
  orgId?: string;
  orgName?: string;
  phoneNumbers?: FakePhoneNumber[];
}

export interface FakeContact {
  id: string;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  phones: string[];
}

/** The files `FakeQuo.attach` adds are at this host. */
export const MEDIA_HOST = "media.example.com";

export interface FakeMessage {
  id: string;
  from: string;
  to: string[];
  text: string;
  phoneNumberId: string | null;
  conversationId: string;
  direction: "incoming" | "outgoing";
  userId: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
  media: Array<{ url: string; type: string | null }> | null;
}

/** A member of the workspace, as `/users` lists them. */
export interface FakeUser {
  id: string;
  firstName: string | null;
  lastName: string | null;
}

/** The workspace owner every default call is answered or placed by. */
export const OWNER: FakeUser = { id: "USowner001", firstName: "Robin", lastName: null };

export interface FakeCallSummary {
  status: "absent" | "in-progress" | "completed" | "failed";
  type: "human" | "agent" | null;
  summary: string[] | null;
  nextSteps: string[] | null;
  jobs: null;
  title: string | null;
}

export interface FakeVoicemail {
  id: string;
  status: "completed" | "in-progress";
  duration: number | null;
  recordingUrl: string | null;
  transcript: string | null;
}

export interface FakeCall {
  id: string;
  phoneNumberId: string | null;
  actorId: string;
  direction: "incoming" | "outgoing";
  status: string;
  participants: Array<{ phoneNumber: string; actorId: string | null }>;
  answeredAt: string | null;
  answeredBy: string | null;
  initiatedBy: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string | null;
  callRoute: string | null;
  duration: number;
  forwardedFrom: null;
  forwardedTo: null;
  aiHandled: string | null;
  summary: FakeCallSummary;
  /** Absent when no voicemail was left. */
  voicemail?: FakeVoicemail;
}

export interface FakeTranscript {
  recordingId: string;
  status: "absent" | "in-progress" | "completed" | "failed";
  startTime: string;
  createdAt: string;
  duration: number;
  dialogue: Array<{
    content: string;
    start: number;
    end: number;
    identifier: string | null;
    actorId: string | null;
  }>;
}

export class FakeQuo {
  readonly messages: Array<FakeMessage | Record<string, unknown>> = [];
  readonly phoneNumbers: FakePhoneNumber[];
  readonly contacts: FakeContact[] = [];
  /** Refuse contact searches, as Quo does a key without access to contacts. */
  refuseContacts = false;
  readonly calls: Array<FakeCall | Record<string, unknown>> = [];
  /** Each call's transcripts, oldest segment first; a call absent here lists none. */
  readonly transcripts = new Map<string, FakeTranscript[]>();
  readonly users: FakeUser[] = [OWNER];
  /** Optional call sections the workspace's plan does not include: asking for one is a 403. */
  readonly refusedSections = new Set<"summary" | "voicemail">();
  /** While true, every transcript request is a 403, as on a plan without transcripts. */
  refuseTranscripts = false;
  /** What each file address holds, by its address without the query; any other is a 404. */
  readonly files = new Map<string, string>();
  /** Every file request, in order. */
  readonly downloads: Array<{ url: string; headers: Record<string, string> }> = [];
  /** Answer the next file requests with these instead. */
  readonly mediaReplies: Response[] = [];
  readonly apiKey: string;
  orgId: string;
  readonly orgName: string;
  /** Every request path served, with its query, decoded. */
  readonly requests: string[] = [];
  /** Answer the next request whose path contains `match` with this response instead. */
  failNext: Array<{
    match: string;
    status: number;
    body?: string;
    headers?: Record<string, string>;
  }> = [];
  /** While set, every request fails with this status. */
  outage: number | undefined;
  private seq = 0;
  private callSeq = 0;

  constructor(opts: FakeQuoOptions = {}) {
    this.apiKey = opts.apiKey ?? FAKE_API_KEY;
    this.orgId = opts.orgId ?? FAKE_ORG_ID;
    this.orgName = opts.orgName ?? FAKE_ORG_NAME;
    this.phoneNumbers = [...(opts.phoneNumbers ?? [MAIN_LINE, SUPPORT_LINE])];
  }

  /** Add a message; `createdAt` defaults to one second after the previous one. */
  add(message: Partial<FakeMessage> & Pick<FakeMessage, "direction">): FakeMessage {
    this.seq += 1;
    const createdAt =
      message.createdAt ?? new Date(Date.UTC(2026, 9, 1, 9, 0, 0) + this.seq * 1000).toISOString();
    const outgoing = message.direction === "outgoing";
    const full: FakeMessage = {
      id: `ACmsg${String(this.seq).padStart(4, "0")}`,
      from: outgoing ? MAIN_LINE.phoneNumber : MAYA,
      to: outgoing ? [MAYA] : [MAIN_LINE.phoneNumber],
      text: `Message ${this.seq}`,
      phoneNumberId: MAIN_LINE.id,
      conversationId: "CNmaya0001",
      userId: outgoing ? "USowner001" : null,
      status: outgoing ? "delivered" : "received",
      updatedAt: createdAt,
      media: [],
      ...message,
      createdAt,
    };
    this.messages.push(full);
    return full;
  }

  /** Keep a file at the media host and return the entry a message's `media` names it by. */
  attach(name: string, content: string, type: string | null = "image/png") {
    const url = `https://${MEDIA_HOST}/${name}`;
    this.files.set(url, content);
    return { url: `${url}?sig=secret`, type };
  }

  /** The host the files are at, as a client's `mediaFetch`. */
  readonly mediaFetch: PublicFetch = (url, { headers, signal }) => {
    signal.throwIfAborted();
    this.downloads.push({ url: String(url), headers });
    const content = this.files.get(`${url.origin}${url.pathname}`);
    return Promise.resolve(
      this.mediaReplies.shift() ??
        (content === undefined ? new Response(null, { status: 404 }) : new Response(content)),
    );
  };

  /** Add a workspace contact carrying these numbers. */
  addContact(contact: Partial<FakeContact> & Pick<FakeContact, "phones">): FakeContact {
    const full: FakeContact = {
      id: `CT${String(this.contacts.length + 1).padStart(4, "0")}`,
      firstName: null,
      lastName: null,
      company: null,
      ...contact,
    };
    this.contacts.push(full);
    return full;
  }

  /** Put a record in the list as-is, whatever its shape. */
  addRaw(record: Record<string, unknown>): void {
    this.messages.push(record);
  }

  /**
   * Add a call: by default an incoming call from Maya to the main line,
   * answered by the owner, two minutes long, with a completed summary and no
   * voicemail. `createdAt` defaults to one minute after the previous call.
   */
  addCall(call: Partial<FakeCall> = {}): FakeCall {
    this.callSeq += 1;
    const createdAt =
      call.createdAt ??
      new Date(Date.UTC(2026, 9, 1, 9, 0, 0) + this.callSeq * 60_000).toISOString();
    const start = Date.parse(createdAt);
    const outgoing = call.direction === "outgoing";
    const full: FakeCall = {
      id: `ACcall${String(this.callSeq).padStart(4, "0")}`,
      phoneNumberId: MAIN_LINE.id,
      actorId: OWNER.id,
      direction: "incoming",
      status: "completed",
      participants: [
        { phoneNumber: MAYA, actorId: null },
        { phoneNumber: MAIN_LINE.phoneNumber, actorId: OWNER.id },
      ],
      answeredAt: new Date(start + 5_000).toISOString(),
      answeredBy: outgoing ? null : OWNER.id,
      initiatedBy: outgoing ? OWNER.id : null,
      completedAt: new Date(start + 125_000).toISOString(),
      updatedAt: new Date(start + 125_000).toISOString(),
      callRoute: outgoing ? null : "phone-number",
      duration: 120,
      forwardedFrom: null,
      forwardedTo: null,
      aiHandled: null,
      summary: {
        status: "completed",
        type: "human",
        summary: [`Call ${this.callSeq} covered the studio booking.`],
        nextSteps: ["Send the booking form."],
        jobs: null,
        title: null,
      },
      ...call,
      createdAt,
    };
    this.calls.push(full);
    return full;
  }

  /** Put a call in the list as-is, whatever its shape. */
  addRawCall(record: Record<string, unknown>): void {
    this.calls.push(record);
  }

  /** Give a call one completed transcript segment with these lines. */
  setTranscript(
    callId: string,
    dialogue: Array<{ speaker: string | null; actorId?: string | null; text: string }>,
    status: FakeTranscript["status"] = "completed",
  ): FakeTranscript {
    const transcript: FakeTranscript = {
      recordingId: `CR${callId.slice(2)}`,
      status,
      startTime: "2026-10-01T09:00:05.000Z",
      createdAt: "2026-10-01T09:05:00.000Z",
      duration: 120,
      dialogue:
        status === "completed"
          ? dialogue.map((d, i) => ({
              content: d.text,
              start: i * 10,
              end: i * 10 + 8,
              identifier: d.speaker,
              actorId: d.actorId ?? null,
            }))
          : [],
    };
    this.transcripts.set(callId, [transcript]);
    return transcript;
  }

  readonly fetch: typeof fetch = (input, init) => Promise.resolve(this.respond(input, init));

  private respond(input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]): Response {
    const url = new URL(String(input));
    this.requests.push(`${url.pathname}${decodeURIComponent(url.search)}`);
    const headers = new Headers(init?.headers);
    if (this.outage) return error(this.outage, "Unexpected");
    const failure = this.failNext.findIndex((f) => url.pathname.includes(f.match));
    if (failure >= 0) {
      const [f] = this.failNext.splice(failure, 1);
      return new Response(f!.body ?? JSON.stringify({ title: "Error", message: "failure" }), {
        status: f!.status,
        headers: f!.headers,
      });
    }
    if (headers.get("authorization") !== this.apiKey) return error(401, "Unauthorized");
    if (headers.get("quo-api-version") !== "2026-03-30") {
      return error(400, "The Quo-Api-Version header is required");
    }
    const q = url.searchParams;
    switch (url.pathname) {
      case "/organization":
        return json({
          data: {
            id: this.orgId,
            name: this.orgName,
            subscriptionStatus: "active",
            createdAt: "2025-01-01T00:00:00Z",
            updatedAt: "2025-01-01T00:00:00Z",
          },
        });
      case "/phone-numbers":
        return json(page(this.phoneNumbers, q));
      case "/messages":
        return json(page(this.listMessages(q), q));
      case "/contacts/search":
        if (this.refuseContacts) return error(403, "Forbidden");
        return this.searchContacts(q);
      case "/users":
        return json(
          page(
            this.users.map((u) => ({ ...u, email: null, role: "owner" })),
            q,
          ),
        );
      case "/calls":
        return this.listCalls(q);
      default:
        if (url.pathname.startsWith("/messages/")) return this.oneMessage(url.pathname);
        return this.callResource(url.pathname, q);
    }
  }

  private includes(q: URLSearchParams): Set<string> | Response {
    const include = new Set((q.get("include") ?? "").split(",").filter(Boolean));
    for (const part of include) {
      if (this.refusedSections.has(part as "summary" | "voicemail")) {
        return error(403, "Forbidden");
      }
    }
    return include;
  }

  /** A call as Quo serves it with these optional sections. */
  private present(call: FakeCall | Record<string, unknown>, include: Set<string>) {
    const { summary, voicemail, ...rest } = call as Record<string, unknown>;
    return {
      ...rest,
      ...(include.has("summary") && summary !== undefined ? { summary } : {}),
      ...(include.has("voicemail") && voicemail ? { voicemail } : {}),
    };
  }

  private listCalls(q: URLSearchParams): Response {
    const include = this.includes(q);
    if (include instanceof Response) return include;
    const gte = q.get("createdAt[gte]");
    const lte = q.get("createdAt[lte]");
    const listed = this.calls
      .filter((c) => {
        const at = Date.parse(String(c.createdAt));
        if (gte && !(at >= Date.parse(gte))) return false;
        if (lte && !(at <= Date.parse(lte))) return false;
        return true;
      })
      .sort(
        (a, b) =>
          Date.parse(String(b.createdAt)) - Date.parse(String(a.createdAt)) ||
          String(b.id).localeCompare(String(a.id)),
      )
      .map((c) => this.present(c, include));
    return json(page(listed, q));
  }

  private oneMessage(path: string): Response {
    const id = decodeURIComponent(path.slice("/messages/".length));
    const message = this.messages.find((m) => m.id === id);
    return message ? json({ data: message }) : error(404, "Not Found");
  }

  private callResource(path: string, q: URLSearchParams): Response {
    const match = /^\/calls\/([^/]+)(\/transcripts)?$/.exec(path);
    if (!match) return error(404, "Not Found");
    const call = this.calls.find((c) => c.id === decodeURIComponent(match[1]!));
    if (!call) return error(404, "Not Found");
    if (match[2]) {
      if (this.refuseTranscripts) return error(403, "Forbidden");
      return json(page(this.transcripts.get(String(call.id)) ?? [], q));
    }
    const include = this.includes(q);
    if (include instanceof Response) return include;
    return json({ data: this.present(call, include) });
  }

  private searchContacts(q: URLSearchParams): Response {
    if (q.get("limit") !== "50") return error(400, "limit must be 50");
    const wanted = (q.get("phoneNumber[in]") ?? q.get("phoneNumber") ?? "").split(",");
    if (wanted.length > 50) return error(400, "At most 50 phone numbers");
    const matches = this.contacts.filter((c) => c.phones.some((p) => wanted.includes(p)));
    const withProperties = q.get("include") === "properties";
    return json({
      data: matches.slice(0, 50).map((c) => ({
        id: c.id,
        firstName: c.firstName,
        lastName: c.lastName,
        company: c.company,
        role: null,
        source: "public-api",
        createdAt: "2025-01-01T00:00:00Z",
        updatedAt: "2025-01-01T00:00:00Z",
        ...(withProperties
          ? { properties: c.phones.map((value) => ({ type: "phone-number", value })) }
          : {}),
      })),
      nextCursor: matches.length > 50 ? "more" : null,
    });
  }

  private listMessages(q: URLSearchParams) {
    const gt = q.get("createdAt[gt]");
    const lt = q.get("createdAt[lt]");
    return this.messages
      .filter((m) => {
        const at = Date.parse(String(m.createdAt));
        if (gt && !(at > Date.parse(gt))) return false;
        if (lt && !(at < Date.parse(lt))) return false;
        return true;
      })
      .sort(
        (a, b) =>
          Date.parse(String(b.createdAt)) - Date.parse(String(a.createdAt)) ||
          String(b.id).localeCompare(String(a.id)),
      );
  }
}

function page<T>(all: T[], q: URLSearchParams) {
  const limit = Number(q.get("limit") ?? 10);
  const start = q.get("after") ? Number(Buffer.from(q.get("after")!, "base64url").toString()) : 0;
  const data = all.slice(start, start + limit);
  const next =
    start + limit < all.length ? Buffer.from(String(start + limit)).toString("base64url") : null;
  return { data, nextCursor: next };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function error(status: number, title: string): Response {
  return json({ title, message: title, docs: "https://quo.com/docs", trace: "1234567890" }, status);
}
