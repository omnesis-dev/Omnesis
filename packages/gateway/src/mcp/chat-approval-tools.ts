// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Approvals an MCP connection's tools surface, offered for the owner to
 * decide inside the agent's client. The connection's access level picks where
 * (`AgentAppApprovals`); the client's declared support picks what it can
 * show:
 *
 * - with `cards`, a client that renders MCP Apps
 *   (`io.modelcontextprotocol/ui`) gets the Omnesis approval card through
 *   `show_approval`, and never an elicitation. A client on an older protocol,
 *   which cannot say what it renders, is offered it too;
 * - with `terminal`, a client on the 2026-07-28 protocol that declares
 *   elicitation and no MCP Apps gets one form (or, when the level shows only
 *   a link, the Omnesis approval page) the first time a tool result names the
 *   approval. The client then waits for that form: the protocol cannot
 *   withdraw it once the owner decided elsewhere, so an agent left alone
 *   stays stopped. That is why the option is off unless chosen;
 * - any other client gets the plain result, whose words send the owner to
 *   Omnesis and have the agent read the decision from there.
 *
 * Every surface falls back toward a stricter one: an approval that needs the
 * owner's passkey is approved only on the approval page, and so is every
 * approval of a level that shows only a link. A decision made anywhere else
 * first (the app, the hook, the portal) wins: a form's late answer is checked
 * against the approval as it stands and dropped once it is decided.
 */

import { createHash } from "node:crypto";
import * as z from "zod/v4";
import { assertNever } from "@omnesis/core";
import {
  ResourceTemplate,
  acceptedContent,
  inputRequired,
  inputResponse,
} from "@modelcontextprotocol/server";
import { chatApprovalMessage, chatApprovalTerminalMessage } from "../privacy/chat-approvals.js";
import { APPROVAL_APP_HTML } from "./approval-app.js";
import type { McpServer, InputRequiredResult } from "@modelcontextprotocol/server";
import type { AgentAppApprovals } from "../access/agent-app-approvals.js";
import type {
  ChatApproval,
  ChatApprovalOutcome,
  ChatApprovalService,
  ChatApprovalView,
} from "../privacy/chat-approvals.js";

/**
 * The card's address names its content: clients keep the document they read at
 * an address, so a card that changed needs a new one to be shown at all.
 */
export const APPROVAL_APP_URI = `ui://omnesis/approval-${createHash("sha256")
  .update(APPROVAL_APP_HTML)
  .digest("hex")
  .slice(0, 12)}.html`;
export const APPROVAL_APP_MIME_TYPE = "text/html;profile=mcp-app";
/** The `_meta` key a `show_approval` result carries the card's state in. */
export const APPROVAL_APP_META_KEY = "dev.omnesis/approval";
const UI_EXTENSION = "io.modelcontextprotocol/ui";
const CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const CLIENT_INFO = "io.modelcontextprotocol/clientInfo";
/**
 * Clients that ask the user about a form with no fields every time, as plain
 * Accept and Decline, and show only the first rows of its message. Any other
 * client gets a form with a required choice: some accept a form with no
 * fields on their own when the user lets them run unattended.
 */
const PLAIN_FORM_CLIENTS: ReadonlySet<string> = new Set(["claude-code"]);
const REQUEST_KEY = "omnesis_approval";
const STATE_PREFIX = "omnesis-approval.v1:";

/** What a connection's tools need to offer its approvals in the client. */
export interface ChatApprovalsBinding {
  service: ChatApprovalService;
  grantId: string;
  /** The access level's choice; a level with both ways off gets no binding at all. */
  asks: AgentAppApprovals;
  /** The approval page for a link id, or undefined when the gateway has no address to give. */
  linkUrl(linkId: string): string | undefined;
  /** Where Omnesis shows an approval in full, for an answer whose text stays there. */
  omnesisUrl(view: ChatApprovalView): string | undefined;
}

/** The parts of a tool call's context this module reads. */
export interface ChatApprovalCallContext {
  mcpReq: {
    envelope?: unknown;
    inputResponses?: Record<string, unknown>;
    requestState: () => unknown;
  };
}

interface ClientSupport {
  /** The call came on the 2026-07-28 protocol, so a tool may answer with input requests. */
  modern: boolean;
  form: boolean;
  url: boolean;
  /** The client declared it renders MCP Apps. */
  apps: boolean;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** What the calling client declared on this request. */
export function clientSupport(context: ChatApprovalCallContext): ClientSupport {
  const capabilities = record(record(context.mcpReq.envelope)?.[CLIENT_CAPABILITIES]);
  if (!capabilities) return { modern: false, form: false, url: false, apps: false };
  const elicitation = record(capabilities.elicitation);
  // An empty elicitation capability means form, as the protocol has it.
  const form =
    elicitation !== undefined && (elicitation.form !== undefined || elicitation.url === undefined);
  const url = elicitation?.url !== undefined;
  const ui = record(record(capabilities.extensions)?.[UI_EXTENSION]);
  const mimeTypes = ui?.mimeTypes;
  const apps =
    ui !== undefined && (!Array.isArray(mimeTypes) || mimeTypes.includes(APPROVAL_APP_MIME_TYPE));
  return { modern: true, form, url, apps };
}

function takesPlainForm(context: ChatApprovalCallContext): boolean {
  const name = record(record(context.mcpReq.envelope)?.[CLIENT_INFO])?.["name"];
  return typeof name === "string" && PLAIN_FORM_CLIENTS.has(name);
}

const decisionContent = z.object({ decision: z.enum(["approve", "deny"]) });

/** A call that answers an elicitation this module asked for. */
export interface ReceivedChatApproval {
  /** What the owner's form answer did; null when it carried no decision. */
  outcome: ChatApprovalOutcome | null;
  /**
   * The tool's own reference the elicitation was about (an Answer task, a
   * watch): the retried call reads it instead of repeating its action.
   */
  subject: string;
}

const stateSchema = z.object({
  t: z.string().max(64),
  r: z.string().max(128),
  s: z.string().min(1).max(160),
  /** The form had no fields: accepting it approves and declining it denies. */
  p: z.literal(true).optional(),
});

function chatApprovalState(context: ChatApprovalCallContext | undefined) {
  // A call that carries no request state (any call outside MRTR) answers nothing of ours.
  const raw = context?.mcpReq?.requestState?.();
  if (typeof raw !== "string" || !raw.startsWith(STATE_PREFIX)) return null;
  try {
    const parsed = stateSchema.safeParse(JSON.parse(raw.slice(STATE_PREFIX.length)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * On a call that answers an elicitation this module asked for: applies the
 * owner's form answer to the approval it was about. A link's answer carries
 * no decision (the page made it); a cancelled form, or a declined one that
 * had its own choice to deny, leaves the approval to Omnesis. Null when the call answers nothing of ours.
 *
 * The state is echoed by the client, so nothing in it is trusted: it names a
 * ticket, which decides only as the answer to a form offered on it to this
 * connection on that revision, and the tool's own reference, which the tool
 * reads under the connection's own scope. Without a binding (the level
 * stopped allowing in-chat approvals since) the call still reads its subject
 * rather than repeating its action.
 */
export async function receiveChatApproval(
  binding: ChatApprovalsBinding | undefined,
  context: ChatApprovalCallContext,
): Promise<ReceivedChatApproval | null> {
  const state = chatApprovalState(context);
  if (!state) return null;
  if (!binding) return { subject: state.s, outcome: null };
  const response = inputResponse(context.mcpReq.inputResponses, REQUEST_KEY);
  const action = response.kind === "elicit" ? response.action : undefined;
  const decision = state.p
    ? action === "accept"
      ? "approve"
      : action === "decline"
        ? "deny"
        : undefined
    : action === "accept"
      ? acceptedContent(context.mcpReq.inputResponses, REQUEST_KEY, decisionContent)?.decision
      : undefined;
  return {
    subject: state.s,
    outcome: decision
      ? await binding.service.decideByTicket(binding.grantId, state.t, state.r, decision)
      : null,
  };
}

/**
 * Asks in the client about the first of `approvals` not yet asked about, as
 * an input request the tool returns in place of its result. `subject` is
 * the tool's own reference, which its retried call reads. Null when the
 * client should see the result instead: it renders the card, cannot show a
 * form or page, or was already asked.
 */
export function offerChatApproval(
  binding: ChatApprovalsBinding,
  context: ChatApprovalCallContext,
  approvals: readonly ChatApproval[],
  subject: string,
): InputRequiredResult | null {
  const support = clientSupport(context);
  if (!binding.asks.terminal || !support.modern || support.apps) return null;
  for (const approval of approvals) {
    const link =
      binding.asks.show === "link" || approval.view.passkeyRequired || !support.form
        ? binding.linkUrl(approval.linkId)
        : undefined;
    const useForm = !link && !approval.view.passkeyRequired && support.form;
    if (!useForm && !(link && support.url)) continue;
    if (!binding.service.claimElicitation(binding.grantId, approval, useForm ? "form" : "url"))
      continue;
    const plain = useForm && takesPlainForm(context);
    const message = plain
      ? chatApprovalTerminalMessage(
          approval.view,
          approval.heldAnswer,
          approval.heldSources,
          // A watch is shown in full on the approval page itself.
          binding.omnesisUrl(approval.view) ?? binding.linkUrl(approval.linkId),
        )
      : useForm
        ? chatApprovalMessage(approval.view, approval.heldAnswer, approval.heldSources)
        : chatApprovalMessage(approval.view, null);
    return inputRequired({
      inputRequests: {
        [REQUEST_KEY]: useForm
          ? inputRequired.elicit({
              message,
              requestedSchema: plain
                ? { type: "object", properties: {} }
                : {
                    type: "object",
                    properties: {
                      decision: {
                        type: "string",
                        title: "Your decision",
                        oneOf: [
                          { const: "approve", title: approval.view.approveLabel },
                          { const: "deny", title: approval.view.denyLabel },
                        ],
                      },
                    },
                    required: ["decision"],
                  },
            })
          : inputRequired.elicitUrl({
              message: `${approval.view.title} Decide on the Omnesis approval page.`,
              url: link!,
            }),
      },
      requestState: `${STATE_PREFIX}${JSON.stringify({
        t: approval.ticket,
        r: approval.view.revision,
        s: subject,
        ...(plain ? { p: true } : {}),
      })}`,
    });
  }
  return null;
}

/** A sentence for a tool result's text on what a received form answer did. */
export function chatApprovalOutcomeText(outcome: ChatApprovalOutcome): string {
  switch (outcome.kind) {
    case "resolved":
      return `The user ${outcome.status === "approved" ? "approved" : "denied"} this in your client.`;
    case "already_resolved":
      return outcome.status === "expired"
        ? "This approval had already closed in Omnesis without a decision."
        : "The user had already decided this in Omnesis; their decision there stands.";
    case "gone":
      return "The user had already decided or withdrawn this in Omnesis.";
    case "changed":
      return "The request changed before the user's answer arrived, so it was not applied; the user decides the new request in Omnesis.";
    case "expired":
      return "The approval expired before the user's answer arrived.";
    case "passkey_required":
      return "Approving this needs the user's passkey, so the user decides it in Omnesis.";
    case "unavailable":
      return "The user's answer could not be applied; they can decide in Omnesis.";
    default:
      return assertNever(outcome);
  }
}

/**
 * A sentence for a tool result's text that offers the card. Empty when the
 * level has cards off, or the client says it renders none.
 */
export function chatApprovalCardText(
  binding: ChatApprovalsBinding,
  context: ChatApprovalCallContext,
  approvals: readonly ChatApproval[],
): string {
  if (!binding.asks.cards || approvals.length === 0) return "";
  const support = clientSupport(context);
  if (support.modern && !support.apps) return "";
  const tickets = approvals.map((approval) => `"${approval.ticket}"`).join(", ");
  return ` To let the user decide in this conversation, call show_approval with approvalTicket ${tickets}; they can also decide in Omnesis.`;
}

/**
 * Whether the card may decide in this call: only on a level that
 * shows the answer, and only for a client that renders MCP Apps (a 2026 client says so on every
 * request; an older one cannot, and is taken at its word that it shows the
 * card it was offered). Elsewhere the nonce is never handed out, since a
 * client that does not render the card may pass its result to the model.
 */
function cardDecides(binding: ChatApprovalsBinding, context: ChatApprovalCallContext): boolean {
  const support = clientSupport(context);
  return binding.asks.show === "answer" && (!support.modern || support.apps);
}

function cardState(
  binding: ChatApprovalsBinding,
  context: ChatApprovalCallContext,
  approval: ChatApproval,
  { withIcons = false } = {},
) {
  const decides = cardDecides(binding, context);
  return {
    ticket: approval.ticket,
    decisionNonce: decides ? approval.decisionNonce : null,
    // Only a card that decides shows what it approves; any other leaves it on the approval page.
    heldAnswer: decides ? approval.heldAnswer : null,
    heldSources: decides ? approval.heldSources : [],
    // Sent once, as the card opens: it keeps them across the states it polls.
    ...(withIcons && decides
      ? { sourceIcons: binding.service.sourceIcons(approval.heldSources) }
      : {}),
    view: approval.view,
    linkUrl: binding.linkUrl(approval.linkId) ?? null,
    omnesisUrl: binding.omnesisUrl(approval.view) ?? null,
  };
}

function modelSummary(view: ChatApprovalView): string {
  switch (view.status) {
    case "pending":
      return `Showing the user an Omnesis approval card: ${view.title} Wait for the user to decide on the card or in Omnesis, then call the tool that surfaced it again.`;
    case "approved":
      return "The user approved this. Call the tool that surfaced it again.";
    case "denied":
      return "The user denied this. Treat it as final.";
    case "expired":
      return "This approval expired.";
  }
}

const ticketInput = z
  .string()
  .min(22)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/)
  .describe("The approvalTicket an Omnesis tool result named.");

const unavailable = {
  content: [
    {
      type: "text" as const,
      text: "That approval is not available to this connection. The user can decide it in Omnesis.",
    },
  ],
  isError: true as const,
};

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

/**
 * Registers the approval card: its resource, `show_approval` for the model,
 * and the two tools only the card calls (`visibility: ["app"]`).
 */
export function registerChatApprovalTools(server: McpServer, binding: ChatApprovalsBinding): void {
  const config = {
    title: "Omnesis approval",
    description: "The card on which the user decides an Omnesis approval in this conversation.",
    mimeType: APPROVAL_APP_MIME_TYPE,
    // The card draws its own border; a host's would be a second one around it.
    _meta: { ui: { prefersBorder: false } },
  };
  const read = async (uri: URL) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: APPROVAL_APP_MIME_TYPE,
        text: APPROVAL_APP_HTML,
        _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } } },
      },
    ],
  });
  server.registerResource("omnesis-approval", APPROVAL_APP_URI, config, read);
  // A client that still holds an older tool list asks for that card's address; it gets this one.
  server.registerResource(
    "omnesis-approval-versions",
    new ResourceTemplate("ui://omnesis/approval-{version}.html", { list: undefined }),
    config,
    read,
  );
  server.registerTool(
    "show_approval",
    {
      title: "Show an Omnesis approval",
      description:
        "Show the user an Omnesis approval card in this conversation, so they can approve or deny a request Omnesis holds for them: an answer, a watch, a watch's task or a change of a watch's instructions. " +
        "Call it with the approvalTicket an Omnesis tool result named. The card shows the user who asks, why, and the answer they would share with its sources; those reach you only once the user approves it. " +
        "Never approve on the user's behalf: only the user decides, on the card or in Omnesis.",
      inputSchema: z.strictObject({ approvalTicket: ticketInput }),
      annotations: readOnly,
      _meta: {
        ui: { resourceUri: APPROVAL_APP_URI },
        "ui/resourceUri": APPROVAL_APP_URI,
        "openai/outputTemplate": APPROVAL_APP_URI,
        "openai/widgetAccessible": true,
      },
    },
    async ({ approvalTicket }, context) => {
      const approval = await binding.service.state(binding.grantId, approvalTicket);
      if (!approval) return unavailable;
      return {
        content: [{ type: "text" as const, text: modelSummary(approval.view) }],
        structuredContent: {
          kind: approval.view.kind,
          status: approval.view.status,
          title: approval.view.title,
        },
        _meta: {
          [APPROVAL_APP_META_KEY]: cardState(binding, context, approval, { withIcons: true }),
        },
      };
    },
  );
  // A level that shows only a link has a card that opens the page and decides nothing.
  if (binding.asks.show === "answer")
    server.registerTool(
      "decide_approval",
      {
        title: "Decide an Omnesis approval",
        description:
          "Used by the Omnesis approval card when the user presses approve or deny. Not for the model.",
        inputSchema: z.strictObject({
          approvalTicket: ticketInput,
          decisionNonce: z.string().min(22).max(64),
          revision: z.string().max(128),
          decision: z.enum(["approve", "deny"]),
        }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        _meta: { ui: { resourceUri: APPROVAL_APP_URI, visibility: ["app"] } },
      },
      async ({ approvalTicket, decisionNonce, revision, decision }, context) => {
        if (!cardDecides(binding, context)) return unavailable;
        const outcome = await binding.service.decideByNonce(
          binding.grantId,
          approvalTicket,
          decisionNonce,
          revision,
          decision,
        );
        const approval = await binding.service.state(binding.grantId, approvalTicket);
        return {
          content: [{ type: "text" as const, text: chatApprovalOutcomeText(outcome) }],
          structuredContent: {
            outcome: outcome.kind,
            ...("status" in outcome ? { status: outcome.status } : {}),
          },
          ...(approval
            ? { _meta: { [APPROVAL_APP_META_KEY]: cardState(binding, context, approval) } }
            : {}),
        };
      },
    );
  server.registerTool(
    "approval_state",
    {
      title: "Read an Omnesis approval",
      description:
        "Used by the Omnesis approval card to show a decision the user made elsewhere. Not for the model.",
      inputSchema: z.strictObject({ approvalTicket: ticketInput }),
      annotations: readOnly,
      _meta: { ui: { resourceUri: APPROVAL_APP_URI, visibility: ["app"] } },
    },
    async ({ approvalTicket }, context) => {
      const approval = await binding.service.state(binding.grantId, approvalTicket);
      if (!approval) return unavailable;
      return {
        content: [{ type: "text" as const, text: modelSummary(approval.view) }],
        structuredContent: { status: approval.view.status },
        _meta: { [APPROVAL_APP_META_KEY]: cardState(binding, context, approval) },
      };
    },
  );
}
