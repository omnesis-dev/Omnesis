// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { refusal } from "../testing/library-stub.js";
import { artifactFileName, downloadArtifact } from "./artifact-download.js";
import { TarCompletion } from "./tar-completion.js";
import type { IncomingMessage } from "node:http";
import type { LibraryApi, LibraryRequest } from "./api.js";

const id = "a".repeat(64);

/** One file in a tar archive, with the two empty blocks that end it. */
function tar(content: string, sizeField?: Buffer): Buffer {
  const header = Buffer.alloc(512);
  header.write("notes.json");
  header.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124);
  if (sizeField) sizeField.copy(header, 124);
  header.fill(0x20, 148, 156);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  const body = Buffer.alloc(Math.ceil(content.length / 512) * 512);
  body.write(content);
  return Buffer.concat([header, body, Buffer.alloc(1024)]);
}

let folder: string;
let destination: string;
const requests: { method: string; path: string; body: unknown }[] = [];

const serving = (data: Buffer, headers: Record<string, string> = {}): LibraryApi =>
  ({
    open: (method: string, path: string, _accept: string, options: { body?: unknown }) => {
      requests.push({ method, path, body: options.body });
      const chunks = [data.subarray(0, 700), data.subarray(700)];
      const answer = Object.assign(Readable.from(chunks), {
        headers: { "content-type": "application/x-tar", ...headers },
      });
      return Promise.resolve(answer as unknown as IncomingMessage);
    },
  }) as unknown as LibraryApi;

beforeEach(async () => {
  requests.length = 0;
  folder = await mkdtemp(join(tmpdir(), "omnesis-download-"));
  destination = join(folder, "copy.tar");
});
afterEach(() => rm(folder, { recursive: true }));

describe("saving a copy", () => {
  it("writes a private file once it is complete", async () => {
    const data = tar("{}");
    const bytes = await downloadArtifact(
      serving(data, { "content-length": String(data.length) }),
      { id, kind: "backup" },
      { destination },
    );
    expect(bytes).toBe(data.length);
    expect(await readFile(destination)).toEqual(data);
    if (process.platform !== "win32") expect((await stat(destination)).mode & 0o777).toBe(0o600);
    expect(await readdir(folder)).toEqual(["copy.tar"]);
  });

  it("leaves nothing behind when it is cut off", async () => {
    const data = tar("{}");
    const artifact = { id, kind: "backup" };
    const short = data.subarray(0, 1200);
    await expect(downloadArtifact(serving(short), artifact, { destination })).rejects.toThrow(
      "incomplete",
    );
    const headers = { "content-length": String(data.length + 512) };
    await expect(
      downloadArtifact(serving(data, headers), artifact, { destination }),
    ).rejects.toThrow("The download was incomplete. No backup was saved.");
    const stopped = { destination, signal: AbortSignal.abort() };
    await expect(downloadArtifact(serving(data), artifact, stopped)).rejects.toThrow();
    expect(await readdir(folder)).toEqual([]);
  });

  it("lets go of the library's answer when the chosen place can't be written to", async () => {
    let answer: IncomingMessage | undefined;
    const library = serving(tar("{}"));
    const api = {
      open: async (...request: Parameters<LibraryApi["open"]>) => {
        answer = await library.open(...request);
        return answer;
      },
    } as unknown as LibraryApi;
    const missing = join(folder, "gone", "copy.tar");
    await expect(
      downloadArtifact(api, { id, kind: "backup" }, { destination: missing }),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(answer?.destroyed).toBe(true);
  });

  it("asks for readable files only for an export", async () => {
    const readable = { destination, readable: true };
    await expect(
      downloadArtifact(serving(tar("{}")), { id, kind: "backup" }, readable),
    ).rejects.toThrow("data exports only");
    await downloadArtifact(serving(tar("{}")), { id, kind: "export" }, readable);
    expect(requests).toEqual([
      {
        method: "POST",
        path: `/admin/artifacts/${id}/readable-download`,
        body: { acknowledgeUnencryptedCopy: true },
      },
    ]);
  });

  it("confirms a readable copy with the owner’s passkey when the library asks for it", async () => {
    const data = tar("{}");
    const sent: unknown[] = [];
    const guarded = {
      connection: { url: "https://library.example.com" },
      signal: new AbortController().signal,
      json: (_method: string, path: string) =>
        Promise.resolve(
          path.endsWith("/result")
            ? { stepUpId: "step-1" }
            : { ceremony: "c1", page: "https://library.example.com/confirm" },
        ),
      open: (method: string, path: string, accept: string, options: LibraryRequest) => {
        sent.push(options.headers);
        if (!options.headers?.["x-omnesis-step-up"]) {
          return Promise.reject(refusal(403, "STEP_UP_REQUIRED"));
        }
        return serving(data).open(method, path, accept, options);
      },
    } as unknown as LibraryApi;
    const pages: string[] = [];
    await downloadArtifact(
      guarded,
      { id, kind: "export" },
      {
        destination,
        readable: true,
        prompt: ({ page }) => {
          pages.push(page);
          return new Promise(() => {});
        },
      },
    );
    expect(pages).toEqual(["https://library.example.com/confirm"]);
    expect(sent).toEqual([{}, { "x-omnesis-step-up": "step-1" }]);
    expect(await readFile(destination)).toEqual(data);
  });

  it("explains a refusal", async () => {
    const refusing = (status: number) =>
      ({ open: () => Promise.reject(refusal(status)) }) as unknown as LibraryApi;
    const artifact = { id, kind: "export" };
    await expect(downloadArtifact(refusing(404), artifact, { destination })).rejects.toThrow(
      "Refresh the list",
    );
    await expect(
      downloadArtifact(refusing(400), artifact, { destination, readable: true }),
    ).rejects.toThrow("Create a new export");
    await expect(
      downloadArtifact(refusing(404), { id: "../x", kind: "export" }, { destination }),
    ).rejects.toThrow("Refresh the backup list");
    expect(artifactFileName(artifact)).toBe("Omnesis-export-aaaaaaaaaaaa.tar");
  });
});

describe("the framing of an archive", () => {
  const check = (data: Buffer, step: number): void => {
    const archive = new TarCompletion();
    for (let at = 0; at < data.length; at += step) archive.append(data.subarray(at, at + step));
    archive.finish();
  };

  it("is read whatever the pieces it arrives in", () => {
    for (const step of [1, 511, 512, 4096]) check(tar("x".repeat(700)), step);
    const binary = Buffer.alloc(12);
    binary[0] = 0x80;
    binary.writeUInt16BE(700, 10);
    check(tar("x".repeat(700), binary), 100);
  });

  it("must be complete and undamaged", () => {
    const data = tar("x".repeat(700));
    expect(() => check(data.subarray(0, -512), 512)).toThrow("damaged");
    expect(() => check(Buffer.concat([data, Buffer.from("more")]), 512)).toThrow("damaged");
    const damaged = Buffer.from(data);
    damaged[3]! ^= 1;
    expect(() => check(damaged, 512)).toThrow("damaged");
  });
});
