// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// Baileys runs libsignal inside the collector process, so anything libsignal
// writes to the console lands in the collector's service log. libsignal-node
// 6.x printed whole session records (ratchet private keys, root keys, chain
// keys) whenever a session was opened, closed or pruned. libsignal 7 runs the
// protocol in the Baileys WebAssembly core and reports only through the
// pino logger Baileys hands it, which the provider keeps silent. These tests
// load libsignal the way Baileys resolves it and fail if a console write is
// reachable again, including after a version bump.

interface KeyPair {
  public: Uint8Array;
  private: Uint8Array;
}

interface SignalAddress {
  readonly name: string;
  readonly deviceId: number;
}

interface EncryptedMessage {
  type: "pkmsg" | "msg";
  ciphertext: Uint8Array;
}

interface SignalWrites {
  sessions?: Record<string, unknown>;
  identities?: Record<string, Uint8Array>;
  preKeys?: Record<string, null>;
}

interface SessionStore {
  getLocalIdentity(): { identityKeyPair: KeyPair; registrationId: number };
  loadSession(address: string): unknown;
  loadIdentity(address: string): Uint8Array | undefined;
  loadPreKey(id: number): KeyPair | undefined;
  loadSignedPreKey(id: number): { keyPair: KeyPair; signature: Uint8Array } | undefined;
  commit(writes: SignalWrites): void;
}

interface Libsignal {
  createAddress(name: string, deviceId: number): SignalAddress;
  generateIdentityKeyPair(): KeyPair;
  generateRegistrationId(): number;
  generatePreKey(keyId: number): { keyId: number; keyPair: KeyPair };
  generateSignedPreKey(
    identity: KeyPair,
    keyId: number,
  ): { keyId: number; keyPair: KeyPair; signature: Uint8Array };
  processPreKeyBundle(store: SessionStore, address: SignalAddress, bundle: unknown): Promise<void>;
  encrypt(
    store: SessionStore,
    address: SignalAddress,
    plaintext: Uint8Array,
  ): Promise<EncryptedMessage>;
  decrypt(
    store: SessionStore,
    address: SignalAddress,
    message: EncryptedMessage,
  ): Promise<Uint8Array>;
}

const baileysManifest = createRequire(import.meta.url).resolve(
  "@whiskeysockets/baileys/package.json",
);
const requireLibsignal = createRequire(baileysManifest);
const libsignalRoot = dirname(requireLibsignal.resolve("libsignal/package.json"));
const signal = requireLibsignal("libsignal") as Libsignal;

const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug", "trace", "dir"] as const;

/** An in-memory device: identity, one signed pre-key, a pool of one-time pre-keys. */
function inventedDevice(preKeyCount: number) {
  const identityKeyPair = signal.generateIdentityKeyPair();
  const registrationId = signal.generateRegistrationId();
  const signedPreKey = signal.generateSignedPreKey(identityKeyPair, 1);
  const preKeys = new Map(
    Array.from({ length: preKeyCount }, (_, i) => {
      const preKey = signal.generatePreKey(i + 1);
      return [preKey.keyId, preKey.keyPair] as const;
    }),
  );
  const sessions = new Map<string, unknown>();
  const identities = new Map<string, Uint8Array>();
  const store: SessionStore = {
    getLocalIdentity: () => ({ identityKeyPair, registrationId }),
    loadSession: (address) => sessions.get(address),
    loadIdentity: (address) => identities.get(address),
    loadPreKey: (id) => preKeys.get(id),
    loadSignedPreKey: (id) =>
      id === signedPreKey.keyId
        ? { keyPair: signedPreKey.keyPair, signature: signedPreKey.signature }
        : undefined,
    commit: (writes) => {
      for (const [id, row] of Object.entries(writes.sessions ?? {})) {
        if (row === null) sessions.delete(id);
        else sessions.set(id, row);
      }
      for (const [id, key] of Object.entries(writes.identities ?? {})) identities.set(id, key);
      for (const id of Object.keys(writes.preKeys ?? {})) preKeys.delete(Number(id));
    },
  };
  const bundle = (preKeyId: number) => ({
    registrationId,
    identityKey: identityKeyPair.public,
    signedPreKey: {
      keyId: signedPreKey.keyId,
      publicKey: signedPreKey.keyPair.public,
      signature: signedPreKey.signature,
    },
    preKey: { keyId: preKeyId, publicKey: preKeys.get(preKeyId)!.public },
  });
  return { store, bundle };
}

describe("libsignal console output", () => {
  let spies: ReturnType<typeof vi.spyOn>[];

  beforeEach(() => {
    spies = CONSOLE_METHODS.map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const expectSilentConsole = () => {
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  };

  test("opening, replacing and pruning sessions, and failed decrypts, write nothing", async () => {
    const text = new TextEncoder();
    const alice = inventedDevice(0);
    const bob = inventedDevice(45);
    const toBob = signal.createAddress("15550100002", 1);
    const toAlice = signal.createAddress("15550100001", 1);

    // Each new bundle replaces the open session and keeps the old one as a
    // previous state; enough of them exceed the retained-session limit.
    let last: EncryptedMessage | undefined;
    for (let preKeyId = 1; preKeyId <= 45; preKeyId++) {
      await signal.processPreKeyBundle(alice.store, toBob, bob.bundle(preKeyId));
      last = await signal.encrypt(alice.store, toBob, text.encode(`invented ${preKeyId}`));
      expect(last.type).toBe("pkmsg");
    }
    expect(new TextDecoder().decode(await signal.decrypt(bob.store, toAlice, last!))).toBe(
      "invented 45",
    );

    const reply = await signal.encrypt(bob.store, toAlice, text.encode("invented reply"));
    await signal.decrypt(alice.store, toBob, reply);

    // A replay and a corrupted message fail without a console report.
    await expect(signal.decrypt(alice.store, toBob, reply)).rejects.toThrow();
    const corrupted = { ...reply, ciphertext: reply.ciphertext.map((b, i) => (i > 4 ? b ^ 1 : b)) };
    await expect(signal.decrypt(alice.store, toBob, corrupted)).rejects.toThrow();

    expectSilentConsole();
  });

  test("no libsignal build file references the console", () => {
    const distDir = join(libsignalRoot, "dist");
    const files = readdirSync(distDir, { recursive: true, encoding: "utf8" }).filter((name) =>
      name.endsWith(".js"),
    );
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.filter((name) =>
      /\bconsole\b/.test(readFileSync(join(distDir, name), "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
