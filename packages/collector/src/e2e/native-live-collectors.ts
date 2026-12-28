// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Two computers the native live-gateway lanes add sources on. They pair, hold
 * the command socket and answer as a collector does, for invented source
 * types: every sign-in and import is scripted here, so nothing leaves the
 * machine.
 *
 *  - `example-mail` and `example-calendar` share one provider account whose
 *    sign-in has lapsed on the study computer. The mail sign-in opens a page
 *    that comes back to the computer itself; the calendar asks for a code. The
 *    calendar was added before its type could be shared by several devices.
 *  - `example-files` signs in at a provider that really checks: its page has
 *    Approve and Decline, and the code it ends with is exchanged. Its saved
 *    credentials list `localhost` and a sign-in page, and each sign-in ends on
 *    the one a collector would choose.
 *  - `example-ledger` signs in with a hosted widget and needs credentials.
 *  - `example-folder` needs no sign-in, takes a folder of its own on each
 *    device, can be shared by both computers, and imports history.
 */

import { GatewayWsClient } from "@omnesis/gateway-client";
import {
  chooseReturn,
  readPackageVersion,
  serializeCredentialsSpec,
  type DeviceCapability,
  type ReturnOptions,
} from "@omnesis/core";
import {
  FakeOAuthProvider,
  serveProvider,
  serveSignInPage,
  type ServerTls,
} from "./fake-oauth-provider.js";

const ACCOUNT = "maya.reeves@example.com";
/** Another computer than the one a client runs on, which the command line tells apart by name. */
const HOSTNAME = "study.example.com";
const HOSTABLE = [
  "example-mail",
  "example-calendar",
  "example-files",
  "example-ledger",
  "example-folder",
];
const CAPABILITIES = {
  platform: "linux",
  version: readPackageVersion(import.meta.url),
  hostableSourceTypes: HOSTABLE,
  multiDeviceModes: { "example-calendar": "replicated", "example-folder": "replicated" },
  memberScopedParams: { "example-calendar": [], "example-files": [], "example-folder": ["folder"] },
  syncLease: true,
  deviceDoctor: true,
  sourcePermissions: true,
} as unknown as DeviceCapability;

function descriptor(id: string, name: string, fields: Record<string, unknown>) {
  return {
    id,
    name,
    description: `Invented ${name.toLowerCase()} for the native lanes.`,
    provider: { id: "example", name: "Example" },
    authType: "local",
    params: [],
    hasAuthFlow: false,
    hasDiscover: false,
    singleInstance: false,
    ...fields,
  };
}

const FILES_REDIRECT = "http://localhost:3103/oauth2callback";
const FILES_CREDENTIALS = serializeCredentialsSpec({
  fileKey: "files",
  required: true,
  fields: [{ name: "clientId", label: "Client ID" }],
  returnAddresses: { localhost: FILES_REDIRECT, takes: "list" },
  wizard: {
    intro: "Register an application with Files.",
    why: "Files only answers registered applications.",
    estMinutes: 5,
    steps: [
      {
        kind: "instruction",
        title: "Allow the return addresses",
        body: `Add ${FILES_REDIRECT} as a return address.`,
        template: "{returnAddresses}",
      },
    ],
  },
});

const DESCRIPTORS = [
  descriptor("example-mail", "Example Mail", {
    authType: "oauth",
    hasAuthFlow: true,
    acceptsAuthCode: true,
  }),
  descriptor("example-calendar", "Example Calendar", {
    authType: "oauth",
    hasAuthFlow: true,
    multiDeviceMode: "replicated",
  }),
  descriptor("example-files", "Example Files", {
    provider: { id: "files", name: "Files" },
    authType: "oauth",
    hasAuthFlow: true,
    acceptsAuthCode: true,
    credentials: FILES_CREDENTIALS,
  }),
  descriptor("example-ledger", "Example Ledger", {
    provider: { id: "ledger", name: "Ledger" },
    authType: "oauth",
    hasAuthFlow: true,
  }),
  descriptor("example-folder", "Example Folder", {
    provider: { id: "folder", name: "Folder" },
    hasDiscover: true,
    hasResolveAccountId: true,
    multiDeviceMode: "replicated",
    memberScopedParamNames: ["folder"],
    params: [
      {
        name: "folder",
        label: "Folder",
        type: "path",
        scope: "member",
        required: true,
        placeholder: "/home/maya/notes",
        help: "Where the notes are on this computer.",
      },
    ],
    historyImport: {
      label: "Import older notes",
      description: "Read an archive once.",
      fields: [{ key: "archive", label: "Archive", type: "path", required: true }],
    },
  }),
];

const CREDENTIALS = {
  fileKey: "ledger",
  providerType: "ledger",
  providerName: "Ledger",
  spec: {
    fileKey: "ledger",
    required: true,
    fields: [
      { name: "clientId", label: "Client ID" },
      { name: "clientSecret", label: "Client secret", secret: true },
    ],
    wizard: {
      intro: "Register an application with Ledger.",
      why: "Ledger only answers registered applications.",
      estMinutes: 5,
      steps: [
        {
          title: "Allow the return address",
          body: "Add {gatewayOrigin}/oauth/callback.",
          url: "https://example.com/ledger/apps",
        },
      ],
    },
  },
};

const CHALLENGES: Record<string, unknown> = {
  "example-mail": {
    kind: "redirect",
    title: "Sign in to Example",
    instructions: "Approve access on the page that opens.",
    url: "https://example.com/authorize?client_id=fictional&redirect_uri=http%3A%2F%2Flocalhost%3A3003%2Fcallback",
    via: "loopback",
  },
  "example-calendar": {
    kind: "code",
    title: "Enter the code Example sent you",
    pattern: "^[0-9]{6}$",
    patternHint: "Six digits",
  },
  "example-ledger": {
    kind: "widget",
    title: "Choose your ledger",
    renderer: "fictional-widget",
    payload: { linkToken: "fictional-link-token" },
  },
};

const FILES_ACCOUNT = "maya.files@example.com";

/** The provider behind `example-files`, and where its sign-ins are waiting. */
interface FilesSignIn {
  provider: FakeOAuthProvider;
  client: { id: string; secret: string; redirectUris: string[] };
  providerOrigin: string;
  page: string;
  /** The redirect address each open sign-in was started with. */
  redirects: Map<string, string>;
  close(): Promise<unknown>;
}

async function startFilesSignIn(tls?: ServerTls): Promise<FilesSignIn> {
  const client = {
    id: "fictional-files",
    secret: "fictional-secret",
    redirectUris: [FILES_REDIRECT],
  };
  const provider = new FakeOAuthProvider([client]);
  const providerServer = await serveProvider(provider, tls);
  const pageServer = await serveSignInPage([providerServer.origin]);
  const page = `${pageServer.origin}/return`;
  client.redirectUris.push(page);
  return {
    provider,
    client,
    providerOrigin: providerServer.origin,
    page,
    redirects: new Map(),
    close: () => Promise.all([providerServer.close(), pageServer.close()]),
  };
}

function filesChallenge(files: FilesSignIn, flowId: string, options: ReturnOptions | undefined) {
  const { returnTo, otherWay, ways } = chooseReturn(
    `${FILES_REDIRECT} ${files.page}`,
    "",
    options ?? { localhost: "paste", page: false, gateways: [], skip: [] },
    FILES_REDIRECT,
  );
  const redirectUri = returnTo.via === "page" ? returnTo.page : FILES_REDIRECT;
  files.redirects.set(flowId, redirectUri);
  const url = new URL("/authorize", files.providerOrigin);
  url.search = new URLSearchParams({
    client_id: files.client.id,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "files.read",
    state: flowId,
  }).toString();
  return {
    kind: "redirect",
    title: "Sign in to Example Files",
    instructions: "Approve access on the page that opens.",
    url: url.toString(),
    ...returnTo,
    ...(otherWay ? { otherWay } : {}),
    ...(ways ? { ways } : {}),
  };
}

function finishFiles(computer: Computer, flowId: string, code: string): void {
  const { provider, client, redirects } = computer.files;
  const ok = provider.spend(code, client, redirects.get(flowId) ?? "");
  redirects.delete(flowId);
  computer.ws.emitEvent("auth.complete", {
    flowId,
    ...(ok
      ? { ok, accountId: FILES_ACCOUNT, accountIds: [FILES_ACCOUNT] }
      : { ok, error: "Example refused the code.", code: "challenge-expired" }),
  });
}

interface Computer {
  files: FilesSignIn;
  deviceId: string;
  token: string;
  gatewayUrl: string;
  ws: GatewayWsClient;
  configured: Set<string>;
  credentialsSaved: boolean;
  imports: Map<string, NodeJS.Timeout>;
}

async function post<T>(url: string, token: string | undefined, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`POST ${url}: ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

async function host(
  computer: Computer,
  sources: Array<{ type: string; accountId: string; memberConfig?: unknown }>,
): Promise<string[]> {
  const result = await post<{ sources: Array<{ id: string }>; errors: Array<{ error: string }> }>(
    `${computer.gatewayUrl}/devices/sources/bulk-upsert-member-config`,
    computer.token,
    { sources: sources.map((source) => ({ ...source, config: {}, enabled: true })) },
  );
  if (result.errors.length > 0) throw new Error(result.errors.map((e) => e.error).join("; "));
  for (const { id } of result.sources) computer.configured.add(id);
  return result.sources.map(({ id }) => id);
}

function accountSources(computer: Computer, account: string): string[] {
  return [...computer.configured].filter((id) => id.endsWith(`:${account}`));
}

function report(computer: Computer, sourceId: string, state: "needs-auth" | "completed"): void {
  computer.ws.emitEvent("sync.status", {
    sourceId,
    providerId: sourceId.startsWith("example-files:")
      ? `files:${FILES_ACCOUNT}`
      : `example:${ACCOUNT}`,
    state,
    ...(state === "needs-auth" ? { errorMessage: "Example asks you to sign in again." } : {}),
  });
}

function finishSignIn(computer: Computer, flowId: string): void {
  computer.ws.emitEvent("auth.complete", {
    flowId,
    ok: true,
    accountId: ACCOUNT,
    accountIds: [ACCOUNT],
    accountStates: { [ACCOUNT]: { status: "valid", expiresAt: "2027-06-01T00:00:00.000Z" } },
    notices: [{ title: "Older items arrive later", detail: "Example sends them overnight." }],
  });
}

/** Answers one command. The payloads were validated by the gateway that sent them. */
async function answer(computer: Computer, type: string, payload: Record<string, unknown>) {
  const later = (action: () => void) => setImmediate(action);
  const flowId = String(payload.flowId ?? "");
  switch (type) {
    case "source.descriptors":
      return { descriptors: DESCRIPTORS, hostname: HOSTNAME };
    case "sources.snapshot": {
      const sources = payload.sources as Array<{ id: string }>;
      computer.configured = new Set(sources.map(({ id }) => id));
      return { ok: true };
    }
    case "source.added":
      computer.configured.add((payload.source as { id: string }).id);
      return { ok: true };
    case "source.updated":
      return { ok: true };
    case "source.removed":
      computer.configured.delete(String(payload.sourceId));
      return { ok: true, applied: true };
    case "sources.snapshot.request":
      return {
        configured: Object.fromEntries(
          [...computer.configured].map((id) => [id, { enabled: true }]),
        ),
      };
    case "source.permissions":
      // Nothing here reads files another program guards.
      return {
        descriptorId: payload.descriptorId,
        ...(payload.sourceId ? { sourceId: payload.sourceId } : {}),
        checkedAt: new Date().toISOString(),
        scopeDigest: payload.expectedScopeDigest,
        status: "not-required",
        requirements: [],
        target: "unverified",
      };
    case "source.discover":
      return { accounts: ["notes"] };
    case "source.validate-param":
      return String(payload.value ?? "").startsWith("/")
        ? { valid: true }
        : { valid: false, error: "Give the folder's full path." };
    case "source.resolve-account":
      return { accountId: "notes" };
    case "source.add": {
      const sourceIds = await host(
        computer,
        (payload.accountIds as string[]).map((accountId) => ({
          type: String(payload.descriptorId),
          accountId,
          memberConfig: { params: payload.params ?? {} },
        })),
      );
      // The first sync names the provider account a client signs in to again.
      if (payload.descriptorId === "example-files") {
        later(() => sourceIds.forEach((id) => report(computer, id, "completed")));
      }
      return { sourceIds };
    }
    case "source.sync":
      return { ok: true, triggered: 1 };
    case "source.reauth-finalize": {
      const sourceIds = accountSources(computer, String(payload.accountId));
      later(() => sourceIds.forEach((id) => report(computer, id, "completed")));
      return { sourceIds };
    }
    case "credentials.status":
      return {
        hostname: HOSTNAME,
        entries: [
          { ...CREDENTIALS, configured: computer.credentialsSaved },
          {
            fileKey: "files",
            providerType: "files",
            providerName: "Files",
            spec: FILES_CREDENTIALS,
            configured: true,
          },
        ],
      };
    case "credentials.set":
      computer.credentialsSaved = true;
      return { ok: true, fileKey: String(payload.fileKey) };
    case "auth.begin":
      later(() =>
        computer.ws.emitEvent("auth.update", {
          flowId,
          type: "challenge",
          id: "first",
          challenge:
            CHALLENGES[String(payload.sourceType)] ??
            filesChallenge(computer.files, flowId, payload.returns as ReturnOptions | undefined),
          expectsAnswer: true,
        }),
      );
      return { started: true };
    case "auth.code":
      later(() =>
        computer.files.redirects.has(flowId)
          ? finishFiles(computer, flowId, String(payload.code))
          : finishSignIn(computer, flowId),
      );
      return { ok: true };
    case "auth.answer":
    case "auth.widget-result":
      later(() => finishSignIn(computer, flowId));
      return { ok: true };
    case "auth.cancel":
      return { cancelled: true };
    case "import.begin":
      // Reports where it is until it is cancelled, or finishes shortly.
      later(() =>
        computer.ws.emitEvent("import.progress", {
          flowId,
          phase: "Reading notes",
          processed: 1,
          total: 2,
        }),
      );
      computer.imports.set(
        flowId,
        setTimeout(
          () => {
            computer.imports.delete(flowId);
            computer.ws.emitEvent("import.complete", {
              flowId,
              ok: true,
              imported: 2,
              merged: 1,
              skipped: 0,
            });
          },
          (payload.values as { archive?: string }).archive === "/slow" ? 60_000 : 1_500,
        ).unref(),
      );
      return { started: true };
    case "import.cancel":
      clearTimeout(computer.imports.get(flowId));
      computer.ws.emitEvent("import.complete", { flowId, ok: false, error: "Cancelled" });
      return { ok: true };
    case "device.doctor":
      later(() =>
        computer.ws.emitEvent("device.doctor.result", {
          runId: String(payload.runId),
          report: {
            ok: true,
            summary: { errors: 0, warnings: 1 },
            checks: [
              {
                id: "process.disk",
                section: "Process",
                status: "warn",
                message: "Disk space is getting low",
                hint: "Free some space.",
              },
            ],
          },
        }),
      );
      return { accepted: true };
    default:
      throw new Error(`Unknown command: ${type}`);
  }
}

async function pair(
  gatewayUrl: string,
  adminToken: string,
  name: string,
  files: FilesSignIn,
): Promise<Computer> {
  const paired = await post<{ device: { id: string }; token: string }>(
    `${gatewayUrl}/admin/devices`,
    adminToken,
    {
      name,
      kind: "collector",
      scopes: ["read", "write:*", "admin"],
      capabilities: { ...CAPABILITIES, multiDeviceModes: {} },
    },
  );
  const ws = new GatewayWsClient(gatewayUrl, paired.token, { capabilities: CAPABILITIES });
  const computer: Computer = {
    files,
    deviceId: paired.device.id,
    token: paired.token,
    gatewayUrl,
    ws,
    configured: new Set(),
    credentialsSaved: false,
    imports: new Map(),
  };
  ws.onCommand((command) =>
    answer(computer, command.type, command.payload as Record<string, unknown>),
  );
  return computer;
}

async function connect({ ws, deviceId }: Computer): Promise<void> {
  ws.connect();
  const deadline = Date.now() + 60_000;
  while (!ws.isAuthenticated()) {
    if (Date.now() > deadline) throw new Error(`${deviceId} never connected`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export interface FixtureCollectors {
  studyDeviceId: string;
  hallDeviceId: string;
  /** The return address of the sign-in page `example-files` can end on. */
  signInPage: string;
  close(): Promise<void>;
}

/**
 * Pairs both computers and leaves the study's sign-in to Example lapsed. With
 * `tls`, the provider of `example-files` is on HTTPS.
 */
export async function startFixtureCollectors(
  gatewayUrl: string,
  adminToken: string,
  tls?: ServerTls,
): Promise<FixtureCollectors> {
  const files = await startFilesSignIn(tls);
  const study = await pair(gatewayUrl, adminToken, "study computer", files);
  const hall = await pair(gatewayUrl, adminToken, "hall computer", files);
  const lapsed = await host(
    study,
    ["example-mail", "example-calendar"].map((type) => ({ type, accountId: ACCOUNT })),
  );
  await connect(study);
  await connect(hall);
  for (const id of lapsed) report(study, id, "needs-auth");
  return {
    studyDeviceId: study.deviceId,
    hallDeviceId: hall.deviceId,
    signInPage: files.page,
    close: async () => {
      study.ws.disconnect();
      hall.ws.disconnect();
      await files.close();
    },
  };
}
