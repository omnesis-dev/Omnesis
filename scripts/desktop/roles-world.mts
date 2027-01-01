// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Everything around the computer that a journey's application runs on, for the journeys about what
 * that computer can be to its owner's library (`packages/desktop-ui/journeys/journeys/roles.ts`):
 * the real relay with its accounts, a certificate authority, the owner's browser with a passkey, and
 * the owner's other computers. `roles-computer.mts` says what it needs of the computer.
 */
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import { hostedGatewayHostname } from "@omnesis/cloud-relay";
import {
  AccountId,
  createWindowsPrivateFile,
  ensureInstallRootKey,
  markSecretFileEncryptionRequired,
  markStorageEncryptionRequired,
  readSecretTextFile,
  SourceType,
} from "@omnesis/core";
import { localAcmeAuthority } from "../../packages/cloud-relay/test/acme-authority.js";
import {
  clickFirst,
  confirmPasskeyHere,
  connectGatewayBySignIn,
  connectThisGateway,
  createAccountWithPasskey,
  EnrollmentGateway,
  EnrollmentWorld,
  expectText,
  PasskeyBrowser,
  pressContinue,
  RELAY_HOST,
  requireLinked,
  SCT_EXTENSION_LINE,
  signInOnThisMachine,
  waitFor,
} from "../../packages/collector/src/e2e/account-enrollment-harness.js";
import { installDesktopAccountBridge } from "../../packages/collector/src/e2e/desktop-account-bridge.js";
import { startDesktopAccountDns } from "../../packages/collector/src/e2e/desktop-account-dns.js";
import {
  DesktopRuntimeFixture,
  followAccountPages,
} from "../../packages/collector/src/e2e/desktop-runtime-fixture.js";
import { e2eGatewayEnv } from "../../packages/collector/src/e2e/gateway-env.js";
import { mockDoc } from "../../packages/collector/src/e2e/mock-source.js";
import {
  answer,
  laterNote,
  note,
  record,
  type Elsewhere,
  type Newcomer,
} from "../../packages/desktop-ui/journeys/elsewhere.js";
import { thisComputer } from "./roles-computer.mjs";
import type { AddressInfo } from "node:net";
import type { RolesSettings } from "./roles-interface.mjs";

const MODEL = "scripted-assistant";
const APPEARS_MS = 60_000;

type Behaviour = Parameters<Elsewhere["assistant"]>[0];

/** An assistant that gives the same answer to everything, over the API every local model serves. */
async function scriptedModel(
  behaviour: () => Behaviour,
): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer((request, response) => {
    void (async () => {
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(part as Buffer);
      const chat = request.url === "/v1/chat/completions";
      if (chat && behaviour() === "refuses its key") {
        response.writeHead(401, { "content-type": "application/json" });
        response.end(
          JSON.stringify({ error: { message: "Incorrect API key", code: "invalid_api_key" } }),
        );
        return;
      }
      const { stream } = (chat ? JSON.parse(Buffer.concat(parts).toString()) : {}) as {
        stream?: boolean;
      };
      const chunk = (delta: object, finish: string | null): string =>
        `data: ${JSON.stringify({
          id: "turn",
          object: "chat.completion.chunk",
          model: MODEL,
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`;
      if (stream) {
        response.writeHead(200, { "content-type": "text/event-stream" });
        if (behaviour() === "breaks off") {
          const start = answer.slice(0, answer.length / 2);
          response.write(chunk({ role: "assistant", content: start }, null), () =>
            response.destroy(),
          );
          return;
        }
        response.end(
          `${chunk({ role: "assistant", content: answer }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
        );
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify(
          chat
            ? {
                id: "turn",
                object: "chat.completion",
                model: MODEL,
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: answer },
                    finish_reason: "stop",
                  },
                ],
                usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
              }
            : { object: "list", data: [{ id: MODEL, object: "model", owned_by: "journeys" }] },
        ),
      );
    })().catch(() => response.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

/** A library on a computer without a login keyring, encrypted as every joined library must be. */
function encryptedLibrary(modelUrl: string) {
  return {
    prepareGateway: async (harness: EnrollmentGateway["harness"]): Promise<void> => {
      const configDir = harness.getGatewayConfigDirectory();
      await writeFile(
        join(configDir, "omnesis.json"),
        JSON.stringify({
          inference: {
            backends: { scripted: { type: "http", url: modelUrl } },
            assignments: {
              agent: `scripted/${MODEL}`,
              embedder: null,
              transcriber: null,
              "background-agent": null,
            },
            recordings: { speakers: "off" },
          },
        }),
        { mode: 0o600 },
      );
      const root = await ensureInstallRootKey({ configDir });
      if (!root.valid) throw new Error("The other computer's library has no key.");
      await markSecretFileEncryptionRequired(configDir, { configDir });
      await markStorageEncryptionRequired(configDir, { configDir });
      harness
        .registerMockSource({ sourceType: "club-notes", providerType: "club", accountId: "club" })
        .setDocuments([
          mockDoc("minutes", {
            title: record.title,
            content: `Maya Reeves offered to steer at the ${record.word} in June.`,
          }),
        ]);
    },
    readGatewayToken: (configDir: string) =>
      readSecretTextFile(join(configDir, "token"), { configDir }),
  };
}

export async function openElsewhere(directory: string): Promise<Elsewhere> {
  const closing: (() => Promise<unknown>)[] = [];
  const productionQueries = new Set<string>();
  const close = async (): Promise<void> => {
    const failures: unknown[] = [];
    for (const step of closing.splice(0).reverse()) {
      await step().catch((error: unknown) => failures.push(error));
    }
    if (productionQueries.size > 0)
      failures.push(new Error(`Something asked for ${[...productionQueries].join(", ")}.`));
    if (failures.length > 0) throw new AggregateError(failures, failures.map(String).join("\n"));
  };
  try {
    const computer = thisComputer(directory);
    closing.push(() => computer.close());
    // The library on the other computer opens its key with a passphrase; the application's own
    // processes never see these.
    const passphrase = join(directory, "passphrase");
    const words = randomBytes(16).toString("hex");
    if (process.platform === "win32")
      await createWindowsPrivateFile(passphrase, Buffer.from(words));
    else await writeFile(passphrase, words, { mode: 0o600 });
    process.env.OMNESIS_SECRET_STORE = "passphrase";
    process.env.OMNESIS_KEYRING_PASSPHRASE_FILE = passphrase;

    const world = await EnrollmentWorld.create(join(directory, "relay"), { signupPolicy: "open" });
    closing.push(() => world.close());
    const gatewayIdFile = join(directory, "gateway-id");
    await mkdir(join(directory, "authority"));
    const authority = await localAcmeAuthority(
      join(directory, "authority"),
      // Read when the application's library asks for its certificate, which is after it has a name.
      () => hostedGatewayHostname(readFileSync(gatewayIdFile, "utf8"), RELAY_HOST),
      world.dnsRecords,
      { leafExtensions: [SCT_EXTENSION_LINE] },
    );
    closing.push(() => authority.close());
    const dns = await startDesktopAccountDns(
      world.dnsApiUrl().replace(/\/client\/v4$/u, ""),
      computer.dnsPort,
    );
    closing.push(async () => {
      for (const name of dns.productionQueries) productionQueries.add(name);
      await dns.close();
    });
    // The application's own processes ask the computer's resolver, as nothing else here does.
    const answered = await computer.addresses(RELAY_HOST);
    if (answered.join() !== "127.0.0.1")
      throw new Error("This computer does not ask for names where the journey answers.");
    await computer.trust(world.pki.caCert);
    await computer.trust(authority.root);
    const authorityFile = join(directory, "authority.pem");
    await writeFile(authorityFile, authority.root, { mode: 0o600 });

    const settingsFile = join(directory, "settings.json");
    const settings: RolesSettings = {
      relayUrl: world.relayOrigin,
      gatewayIdFile,
      environment: {
        ...(e2eGatewayEnv({}) as Record<string, string>),
        OMNESIS_CLOUD_RELAY_URL: world.relayOrigin,
        OMNESIS_ACME_DIRECTORY_URL: authority.directoryUrl,
        OMNESIS_ACME_CA_FILE: authorityFile,
        OMNESIS_ACME_TERMS_ACCEPTED: "1",
      },
    };
    await writeFile(settingsFile, JSON.stringify(settings), { mode: 0o600 });

    const browser = await PasskeyBrowser.launch(world);
    closing.push(() => browser.close());
    const owner = await browser.session();
    // The program that runs this names the functions it hands to a page with a helper of its own.
    await owner.context.addInitScript("globalThis.__name = (value) => value;");
    const pagesFile = join(directory, "pages");
    await writeFile(pagesFile, "");
    await computer.writePages(pagesFile);
    let visited = 0;
    /** The page of this site that the application opened last, once it opens one not visited yet. */
    const page = async (site = world.relayOrigin): Promise<string> => {
      const pages = await waitFor(
        async () => {
          const opened = (await readFile(pagesFile, "utf8")).split("\n").filter(Boolean);
          return opened.length > visited ? opened : undefined;
        },
        "the application to open a page",
        APPEARS_MS,
      );
      visited = pages.length;
      const url = pages.at(-1)!;
      if (new URL(url).origin !== site)
        throw new Error(`The application opened ${new URL(url).origin}.`);
      return url;
    };

    let behaviour: Behaviour = "answers";
    let library: EnrollmentGateway | undefined;
    const kept = (): EnrollmentGateway => {
      if (!library) throw new Error("No other computer keeps a library.");
      return library;
    };
    const documents = join(directory, "Documents");
    const vault = join(documents, "Garden");
    return {
      environment: { JOURNEYS_WORLD: settingsFile, JOURNEYS_PAGES: pagesFile },
      async keepLibrary() {
        const model = await scriptedModel(() => behaviour);
        closing.push(() => model.close());
        library = await EnrollmentGateway.start(world, "library", encryptedLibrary(model.url));
        // As the collector on that computer does when it starts, so the source is in the list.
        const { errors } = await library.harness.getGatewayClient().bulkUpsertSources([
          {
            type: SourceType("club-notes"),
            accountId: AccountId("club"),
            config: { enabled: true },
            enabled: true,
          },
        ]);
        if (errors.length > 0) throw new Error(errors.map(({ error }) => error).join("\n"));
        await library.harness.triggerSyncAndWait("club-notes:club");
        requireLinked(library, await connectGatewayBySignIn(library, owner, "create"));
      },
      async createAccount() {
        await owner.page.goto(await page());
        await pressContinue(owner.page);
        await createAccountWithPasskey(owner.page);
        await connectThisGateway(owner.page);
      },
      async signIn() {
        await signInOnThisMachine(owner, await page());
      },
      async approve(code) {
        const { requestId, companion } = await waitFor(
          async () =>
            (await kept().pendingRequests()).find(
              (request) => request.status === "pending" && request.verificationCode === code,
            ),
          `a request that shows ${code}`,
        );
        await kept().decide(requestId, true, undefined, companion !== undefined);
      },
      async holds(word) {
        const { results } = await kept().json<{ results: unknown[] }>(
          `/documents/search?q=${encodeURIComponent(word)}`,
        );
        return results.length > 0;
      },
      async policyVersion(name) {
        const { policies } = await kept().json<{
          policies: { name: string; currentVersion: number }[];
        }>("/admin/privacy/policies");
        return policies.find((policy) => policy.name === name)?.currentVersion;
      },
      async interrupt(meanwhile) {
        await kept().harness.restartGateway(meanwhile);
        await waitFor(
          async () => (await kept().status()).tunnel.state === "online",
          "the other computer's library to come back",
          APPEARS_MS,
        );
      },
      async remove(what) {
        let seen = "none";
        const mine = await waitFor(async () => {
          const { items } = await kept().json<{
            items: { id: string; kind: string; name: string; revokedAt: number | null }[];
          }>("/admin/devices");
          seen = items.map(({ kind, name }) => `${kind} ${name}`).join(", ");
          const found = items.filter(
            ({ kind, name, revokedAt }) =>
              !revokedAt &&
              // The library's own programs.
              name !== "bootstrap" &&
              !name.startsWith("Synthetic") &&
              (kind === "collector" || (what === "access" && kind === "cli")),
          );
          return found.length > 0 && found;
        }, `the library to list the ${what} of this computer`).catch((error: unknown) => {
          throw new Error(`Its devices are: ${seen}.`, { cause: error });
        });
        for (const { id } of mine) await kept().json(`/admin/devices/${id}`, { method: "DELETE" });
      },
      assistant(how) {
        behaviour = how;
        return Promise.resolve();
      },
      async protect() {
        await confirmPasskeyHere(kept(), owner);
      },
      async ignoreConfirmation() {
        // Taken here, so that confirming the next change never finds this page.
        await page(kept().publicOrigin);
      },
      async confirm() {
        await owner.page.goto(await page(kept().publicOrigin));
        await clickFirst(owner.page, ["Confirm with passkey"]);
        await expectText(owner.page, "Confirmed. Return to the app to finish.");
      },
      async manageAccount() {
        await owner.page.goto(await page());
        await expectText(owner.page, kept().hostname);
      },
      async arrive(): Promise<Newcomer> {
        const newcomer = await DesktopRuntimeFixture.create({
          prepareInstall: false,
          systemTrustRuntime: true,
          relayUrl: world.relayOrigin,
        });
        closing.push(() => newcomer.close());
        await installDesktopAccountBridge(newcomer, {});
        const codes: string[] = [];
        let asked = 0;
        const done = newcomer.interactiveCommand(
          "connect",
          undefined,
          (interaction) => {
            if (interaction.kind === "chooseGateway") {
              const [choice] = interaction.choices as { id: string }[];
              return Promise.resolve(choice!.id);
            }
            if (interaction.kind !== "compareCode")
              return Promise.reject(new Error(`The other computer was asked ${interaction.kind}.`));
            codes.push(String(interaction.code));
            return Promise.resolve("approve");
          },
          followAccountPages((url) => signInOnThisMachine(owner, url)),
        );
        const failed = done.then(
          () => new Promise<never>(() => {}),
          (error: unknown) => Promise.reject(error as Error),
        );
        failed.catch(() => {});
        return {
          name: hostname(),
          code: () =>
            Promise.race([
              failed,
              waitFor(() => codes[asked], "the other computer to show a code", APPEARS_MS),
            ]).then((code) => {
              asked++;
              return code;
            }),
          async joined() {
            const { phase, mode } = await done;
            if (phase !== "ready" || mode !== "joined")
              throw new Error(`The other computer is ${String(mode)}, ${String(phase)}.`);
          },
        };
      },
      async notes() {
        await mkdir(join(vault, ".obsidian"), { recursive: true });
        await writeFile(
          join(vault, `${note.title}.md`),
          `# ${note.title}\n\nSow the ${note.word} under glass in March.\n`,
        );
        return vault;
      },
      async writeNote() {
        await writeFile(
          join(vault, `${laterNote.title}.md`),
          `# ${laterNote.title}\n\nDig up the ${laterNote.word} before the frost.\n`,
        );
      },
      async allowNotes(allowed) {
        await computer.allowReading(documents, allowed);
      },
      async saveLogs(folder) {
        await mkdir(folder, { recursive: true });
        await writeFile(join(folder, "relay.log"), world.relayLog());
        if (library)
          await copyFile(
            library.harness.gatewayLogPath,
            join(folder, "other-computer-gateway.log"),
          ).catch(() => {});
      },
      close,
    };
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}
