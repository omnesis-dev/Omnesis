// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { friendlyDay } from "../../app/friendly-date.js";
import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { agentIcon } from "./agents.js";
import {
  deleteDirectSession,
  MOST_CALLS,
  readDirectCalls,
  readDirectPayload,
  type DirectCall,
  type DirectSession,
} from "./audit.js";
import { Openings, recordFields } from "./audit-transcript.js";
import { sessionCaller, sessionLabel } from "./audit-wording.js";
import { callWording } from "./direct-wording.js";
import { Loaded, plural, Trouble } from "./shared.js";
import type { App } from "../../app/app.js";
import type { Status } from "../../protocol/shapes.js";

/** So many calls say what they did before they are opened. A record can be megabytes. */
const DESCRIBED_CALLS = 20;

/** So many records that cannot be read mean that the library is out of reach. */
const MOST_FAILURES = 3;

function callStatus(outcome: string): Status {
  switch (outcome) {
    case "ok":
      return { kind: "ready", label: "Answered" };
    case "refused":
      return { kind: "off", label: "Refused" };
    case "cancelled":
      return { kind: "off", label: "Canceled" };
    case "timed_out":
      return { kind: "failed", label: "Timed out" };
    case "failed":
      return { kind: "failed", label: "Failed" };
    default:
      return { kind: "off", label: "Outcome unknown" };
  }
}

/** What an assistant read by itself, call by call. */
export class DirectSessionScreen extends Screen {
  readonly #calls: Loaded<DirectCall[]>;
  readonly #openings = this.adopt(new Openings());
  readonly #records = new Map<string, Loaded<{ readonly payload: unknown }>>();
  readonly #trouble = this.adopt(new Trouble("direct-delete-failure"));
  #deleting = false;

  constructor(
    private readonly app: App,
    private readonly session: DirectSession,
  ) {
    super();
    this.#calls = this.adopt(
      new Loaded("direct-failure", "These calls could not be loaded.", () =>
        readDirectCalls(app.library, session.id),
      ),
    );
    void this.#describe();
  }

  /** The list names only the tool of a call. What it looked for and found is in its record. */
  async #describe(): Promise<void> {
    await this.#calls.load();
    let failures = 0;
    // One after another, because a record holds everything that the call returned.
    for (const { id } of (this.#calls.value ?? []).slice(0, DESCRIBED_CALLS)) {
      if (this.disposed || failures === MOST_FAILURES) return;
      const record = this.#recordOf(id);
      if (!record.value && !record.busy && !(await record.load())) failures++;
    }
  }

  #recordOf(id: string): Loaded<{ readonly payload: unknown }> {
    const known = this.#records.get(id);
    if (known) return known;
    const { library } = this.app;
    const record = this.adopt(
      new Loaded(`direct-record-failure-${id}`, "This record could not be loaded.", async () => ({
        payload: await readDirectPayload(library, id),
      })),
    );
    this.#records.set(id, record);
    return record;
  }

  #toggle(id: string, open: boolean): void {
    this.#openings.set(id, open);
    const record = this.#recordOf(id);
    if (open && !record.value && !record.busy) void record.load();
  }

  async #delete(): Promise<void> {
    const { app } = this;
    const agreed = await app.nav.confirm({
      name: "direct-delete-confirm",
      title: "Delete this transcript?",
      message:
        "It removes the record of every call in this session. What the assistant already read stays with it. This can’t be undone.",
      action: "Delete",
      destructive: true,
    });
    if (!agreed || this.#deleting) return;
    this.#deleting = true;
    this.#trouble.clear();
    this.changed();
    try {
      await deleteDirectSession(app.library, this.session.id);
      app.nav.leave(this);
    } catch (error) {
      this.#trouble.show(error, "This transcript could not be deleted. Try again.");
    } finally {
      this.#deleting = false;
      if (!this.disposed) this.changed();
    }
  }

  render(): UiNode {
    const { app, session } = this;
    const calls = this.#calls.value;
    return ui.page(
      {
        name: "audit-direct-session",
        title: `${sessionCaller(session)} read your library`,
        subtitle: `${sessionLabel(session)} · ${plural(app, session.eventCount, "call")}`,
        icon: agentIcon(app, session.clientName),
        width: "reading",
        actions: ui.button({
          name: "direct-delete",
          title: "Delete Transcript…",
          symbol: "delete",
          style: "destructive",
          busy: this.#deleting,
          onActivate: () => void this.#delete(),
        }),
      },
      this.#trouble.render(),
      ui.text({
        tone: "secondary",
        text: [
          "Direct reads return your data as it is, without a privacy check.",
          session.explicitKey
            ? undefined
            : "The assistant didn’t name this session, so Omnesis grouped its calls by time.",
        ]
          .filter(Boolean)
          .join(" "),
      }),
      this.#calls.problem(),
      this.#calls.waiting && ui.skeleton({ name: "audit-detail-loading", shape: "rows", count: 4 }),
      calls &&
        (calls.length === 0
          ? ui.empty({ name: "direct-none", title: "No calls in this session", symbol: "search" })
          : ui.timeline(
              { name: "direct-calls", label: "Calls in this session" },
              calls.map(this.#call),
            )),
      calls &&
        calls.length >= MOST_CALLS &&
        ui.text({
          style: "caption",
          tone: "secondary",
          text: `Only ${MOST_CALLS} calls show here.`,
        }),
    );
  }

  readonly #call = (call: DirectCall): UiNode => {
    const { formats } = this.app;
    const expanded = this.#openings.isOpen(call.id);
    const { title, detail } = callWording(
      this.app,
      call,
      this.#records.get(call.id)?.value?.payload,
    );
    return ui.timelineItem(
      {
        name: `direct-call-${call.id}`,
        title,
        subtitle: detail,
        time: formats.time(call.createdAt),
        group: friendlyDay(formats, new Date(call.createdAt).toISOString()),
        icon: { symbol: "tools" },
        status: callStatus(call.outcome),
      },
      ui.button({
        name: `direct-raw-${call.id}`,
        title: expanded ? "Hide Record" : "Show Record",
        symbol: "code",
        style: "link",
        onActivate: () => this.#toggle(call.id, !expanded),
      }),
      expanded && this.#record(call.id),
    );
  };

  #record(id: string): Children {
    const record = this.#records.get(id);
    if (!record?.value) return record?.problem() ?? ui.skeleton({ shape: "text", count: 2 });
    const { payload } = record.value;
    const fields = (typeof payload === "object" && payload !== null ? payload : {}) as {
      readonly args?: unknown;
      readonly result?: unknown;
      readonly truncated?: unknown;
      readonly originalBytes?: unknown;
    };
    if (fields.truncated === true) {
      const size =
        typeof fields.originalBytes === "number"
          ? ` (${this.app.formats.bytes(fields.originalBytes)})`
          : "";
      return ui.text({ tone: "secondary", text: `This call was too large to keep${size}.` });
    }
    return fields.args === undefined && fields.result === undefined
      ? ui.text({ tone: "secondary", text: "No record was kept of this call." })
      : recordFields(this.app, fields.args, fields.result);
  }
}
