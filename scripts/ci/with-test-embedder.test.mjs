// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { createWriteStream, open } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { setImmediate as nextTurn } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  embeddingServer,
  exitWithoutModelTeardown,
  fetchModel,
  REFERENCE_MODEL,
  runWithEmbeddingRuntime,
} from "./with-test-embedder.mjs";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal();
  return { ...fs, createWriteStream: vi.fn(fs.createWriteStream) };
});

const roots = [];
const servers = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    }),
  );
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function scratch() {
  const root = await mkdtemp(join(tmpdir(), "omnesis-reference-model-"));
  roots.push(root);
  return root;
}

const binary = Buffer.from("invented model download for checksum tests");
const model = {
  ...REFERENCE_MODEL,
  file: "fixture.gguf",
  sha256: createHash("sha256").update(binary).digest("hex"),
};

function fakeRuntime() {
  const disposed = [];
  const context = {
    getEmbeddingFor: vi.fn(async () => ({ vector: [0.25, 0.5] })),
    dispose: vi.fn(async () => {
      disposed.push("context");
    }),
  };
  const loaded = {
    createEmbeddingContext: vi.fn(async () => context),
    dispose: vi.fn(async () => {
      disposed.push("model");
    }),
  };
  const llama = {
    loadModel: vi.fn(async () => loaded),
    dispose: vi.fn(async () => {
      disposed.push("llama");
    }),
  };
  return { context, loaded, llama, disposed };
}

test("owned check joins before its real HTTP and embedding resources close", async () => {
  const runtime = fakeRuntime();
  let enter, release;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  const confirmation = new Promise((resolve) => {
    release = resolve;
  });
  let url;
  const running = runWithEmbeddingRuntime(
    ["invented script.mjs", "literal $&"],
    { modelPath: "invented model.gguf", port: 0, llama: runtime.llama },
    async (command, args, options) => {
      expect(command).toBe(process.execPath);
      expect(args).toEqual(["invented script.mjs", "literal $&"]);
      expect(options.env.OMNESIS_TEST_EMBEDDER_MODEL_PATH).toBe("invented model.gguf");
      url = options.env.OMNESIS_TEST_EMBEDDER_URL;
      enter();
      return confirmation;
    },
  );
  try {
    await Promise.race([
      entered,
      running.then(() => {
        throw Error("Owned check exited before fixture entry");
      }),
    ]);
    expect((await (await fetch(`${url}/v1/models`)).json()).data[0].id).toBe(REFERENCE_MODEL.id);
    expect(runtime.context.getEmbeddingFor).toHaveBeenCalledExactlyOnceWith("readiness probe");
    expect(runtime.disposed).toEqual([]);
    release(7);
    expect(await running).toBe(7);
    expect(runtime.disposed).toEqual(["context", "model", "llama"]);
    await expect(fetch(`${url}/v1/models`)).rejects.toThrow();
  } finally {
    release(7);
    await running;
  }
});

test.each([
  [0, []],
  [1, [["[embedder] windows-checks.mjs exited 1\n"]]],
])("a wrapped check status of %s is reported only when non-zero", async (status, lines) => {
  const runtime = fakeRuntime();
  const writeStderr = vi.fn();
  const result = await runWithEmbeddingRuntime(
    ["scripts/ci/windows-checks.mjs", "e2e"],
    { modelPath: "invented.gguf", port: 0, llama: runtime.llama, writeStderr },
    async () => status,
  );
  expect(result).toBe(status);
  expect(writeStderr.mock.calls).toEqual(lines);
});

test("a runtime that leaves the model to process exit still closes its server and context", async () => {
  const runtime = fakeRuntime();
  let url;
  const result = await runWithEmbeddingRuntime(
    ["invented.mjs"],
    { modelPath: "invented.gguf", port: 0, llama: runtime.llama, disposeModel: false },
    async (_command, _args, options) => {
      url = options.env.OMNESIS_TEST_EMBEDDER_URL;
      return 0;
    },
  );
  expect(result).toBe(0);
  expect(runtime.disposed).toEqual(["context"]);
  expect(runtime.loaded.dispose).not.toHaveBeenCalled();
  expect(runtime.llama.dispose).not.toHaveBeenCalled();
  await expect(fetch(`${url}/v1/models`)).rejects.toThrow();
});

test("the process exits with its status only after its output streams drain", async () => {
  const pending = [];
  const stream = () => ({
    write: vi.fn((_chunk, callback) => {
      pending.push(callback);
      return false;
    }),
  });
  const streams = [stream(), stream()];
  const exit = vi.fn();
  const exiting = exitWithoutModelTeardown(3, { exit, streams });
  await Promise.resolve();
  expect(pending).toHaveLength(2);
  expect(exit).not.toHaveBeenCalled();
  pending.splice(0).forEach((callback) => callback());
  await exiting;
  expect(exit).toHaveBeenCalledExactlyOnceWith(3);
});

test("ordinary joined command failure still disposes every independent embedding resource", async () => {
  const runtime = fakeRuntime();
  const primary = Error("invented joined command failure");
  const disposal = Error("invented context disposal failure");
  runtime.context.dispose.mockRejectedValue(disposal);
  const result = await runWithEmbeddingRuntime(
    ["invented.mjs"],
    { modelPath: "invented.gguf", port: 0, llama: runtime.llama },
    async () => {
      throw primary;
    },
  ).catch((error) => error);
  expect(result).toBeInstanceOf(AggregateError);
  expect(result.errors).toEqual([primary, disposal]);
  expect(Object.hasOwn(result, "cleanupFailure")).toBe(false);
  expect(runtime.context.dispose).toHaveBeenCalledTimes(1);
  expect(runtime.disposed).toEqual(["model", "llama"]);
});

for (const mode of ["undefined", "error", "nested"])
  test(`explicit ${mode} command cleanup uncertainty retains all embedding resources`, async () => {
    const runtime = fakeRuntime();
    const marker = Object.assign(Error("invented command cleanup failure"), {
      cleanupFailure: mode === "error" ? Error("invented unknown child cleanup") : undefined,
    });
    const failure =
      mode === "nested" ? Error("invented projected command failure", { cause: marker }) : marker;
    let retained;
    const result = await runWithEmbeddingRuntime(
      ["invented.mjs"],
      {
        modelPath: "invented.gguf",
        port: 0,
        llama: runtime.llama,
        retainUnconfirmed: (resources) => {
          retained = resources;
        },
      },
      async () => {
        throw failure;
      },
    ).catch((error) => error);
    try {
      expect(result).toBe(failure);
      expect(retained).toMatchObject({
        context: runtime.context,
        model: runtime.loaded,
        llama: runtime.llama,
      });
      expect(retained.server.listening).toBe(true);
      const url = `http://127.0.0.1:${retained.server.address().port}`;
      expect((await fetch(`${url}/v1/models`)).ok).toBe(true);
      expect(runtime.disposed).toEqual([]);
    } finally {
      // The injected command created no child; these are owned fake resources.
      if (retained) servers.push(retained.server);
      await runtime.context.dispose();
      await runtime.loaded.dispose();
      await runtime.llama.dispose();
    }
  });

test("the portable and Docker embedding lanes use the same pinned model", async () => {
  const shell = await readFile(new URL("../test-embedder.sh", import.meta.url), "utf8");
  for (const [name, value] of Object.entries({
    MODEL_ID: REFERENCE_MODEL.id,
    MODEL_REPO: REFERENCE_MODEL.repository,
    MODEL_REVISION: REFERENCE_MODEL.revision,
    MODEL_FILE: REFERENCE_MODEL.file,
    MODEL_SHA256: REFERENCE_MODEL.sha256,
  }))
    expect(shell).toContain(`${name}="${value}"`);
});

test("downloads and verifies the model, then reuses its verified cached copy", async () => {
  const root = await scratch();
  const fetchImpl = vi.fn(async () => new Response(binary));
  const path = await fetchModel(root, { model, fetchImpl });
  expect(await readFile(path)).toEqual(binary);
  expect(await fetchModel(root, { model, fetchImpl })).toBe(path);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(fetchImpl.mock.calls[0][0]).toContain(`/resolve/${model.revision}/${model.file}`);
  expect(await readdir(root)).toEqual([model.file]);
});

test("repairs a corrupted cache and rejects an unverified replacement", async () => {
  const root = await scratch();
  await writeFile(join(root, model.file), "corrupted cache");
  await expect(
    fetchModel(root, { model, fetchImpl: async () => new Response("wrong download") }),
  ).rejects.toThrow("checksum mismatch");
  expect(await readFile(join(root, model.file), "utf8")).toBe("corrupted cache");
  expect(await readdir(root)).toEqual([model.file]);
  await fetchModel(root, { model, fetchImpl: async () => new Response(binary) });
  expect(await readFile(join(root, model.file))).toEqual(binary);
});

/** A response that sends the first half of the model and then goes silent. */
function stalledResponse() {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(binary.subarray(0, 20));
      },
    }),
  );
}

/** A request whose response headers never arrive; it settles only when aborted. */
function silentRequest(_url, { signal }) {
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

const fastRetry = { stallMs: 50, retryDelayMs: 0 };

test("abandons a transfer that stops delivering bytes and downloads it again", async () => {
  const root = await scratch();
  const writeStderr = vi.fn();
  const fetchImpl = vi
    .fn()
    .mockImplementationOnce(silentRequest)
    .mockImplementationOnce(async () => stalledResponse())
    .mockImplementationOnce(async () => new Response(binary));
  const path = await fetchModel(root, { model, fetchImpl, writeStderr, ...fastRetry });
  expect(await readFile(path)).toEqual(binary);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  const lines = writeStderr.mock.calls.map(([line]) => line);
  expect(lines[0]).toContain(`/resolve/${model.revision}/${model.file}, attempt 1 of 3`);
  expect(lines[0]).toContain("no response within 50 ms; retrying");
  expect(lines[1]).toContain("attempt 2 of 3: no data for 50 ms after 20 bytes; retrying");
  expect(lines[2]).toMatch(/^\[embedder\] downloaded fixture\.gguf: 42 bytes in \d+ ms\n$/);
  expect(await readdir(root)).toEqual([model.file]);
});

test("rejects a malformed response body before allocating an output file", async () => {
  const root = await scratch();
  const previousWrites = vi.mocked(createWriteStream).mock.calls.length;
  await expect(
    fetchModel(root, {
      model,
      attempts: 1,
      fetchImpl: async () => ({ ok: true, body: {}, headers: new Headers() }),
    }),
  ).rejects.toThrow("transfer failed after 0 bytes");
  expect(createWriteStream).toHaveBeenCalledTimes(previousWrites);
  expect(await readdir(root)).toEqual([]);
});

test("joins an aborted file open before removing the partial download", async () => {
  const root = await scratch();
  const actualFs = await vi.importActual("node:fs");
  let releaseOpen;
  let opened;
  const opening = new Promise((resolve) => {
    opened = resolve;
  });
  let abort;
  const aborted = new Promise((resolve) => {
    abort = resolve;
  });
  let output;
  vi.mocked(createWriteStream).mockImplementationOnce((path, options) => {
    output = actualFs.createWriteStream(path, {
      ...options,
      fs: {
        ...actualFs,
        open(...args) {
          releaseOpen = () => open(...args);
          opened();
        },
      },
    });
    return output;
  });
  const failure = fetchModel(root, {
    model,
    fetchImpl: async (_url, { signal }) => {
      signal.addEventListener("abort", abort, { once: true });
      return stalledResponse();
    },
    attempts: 1,
    stallMs: 50,
    writeStderr: () => {},
  });
  // Observe the rejection immediately while keeping the real file open pending.
  const rejected = expect(failure).rejects.toThrow("no data for 50 ms");
  await opening;
  const closed = new Promise((resolve) => output.once("close", resolve));
  await aborted;
  await nextTurn();
  releaseOpen();
  await closed;
  await rejected;
  expect(await readdir(root)).toEqual([]);
});

test("a download that keeps stalling fails naming its URL, limit and attempts", async () => {
  const root = await scratch();
  const fetchImpl = vi.fn(async () => stalledResponse());
  const failure = fetchModel(root, { model, fetchImpl, writeStderr: () => {}, ...fastRetry });
  await expect(failure).rejects.toThrow(
    `Reference model download from https://huggingface.co/${model.repository}/resolve/${model.revision}/${model.file}, attempt 3 of 3: no data for 50 ms after 20 bytes`,
  );
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  expect(await readdir(root)).toEqual([]);
});

test("retries a server error but not a missing file", async () => {
  // See #1737 — HTTP status retries must not race a real filesystem stall timer.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let retryScheduled;
  const retryReady = new Promise((resolve) => {
    retryScheduled = resolve;
  });
  const schedule = globalThis.setTimeout;
  const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, ms, ...args) => {
    const timer = schedule(callback, ms, ...args);
    if (ms === 0) retryScheduled();
    return timer;
  });
  try {
    const root = await scratch();
    const flaky = vi
      .fn()
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(new Response(binary));
    const download = fetchModel(root, {
      model,
      fetchImpl: flaky,
      writeStderr: () => {},
      ...fastRetry,
    });
    await Promise.race([retryReady, download]);
    await vi.advanceTimersByTimeAsync(0);
    await download;
    expect(await readFile(join(root, model.file))).toEqual(binary);
    expect(flaky).toHaveBeenCalledTimes(2);

    const missing = vi.fn(async () => new Response("missing", { status: 404 }));
    await expect(
      fetchModel(await scratch(), { model, fetchImpl: missing, ...fastRetry }),
    ).rejects.toThrow("attempt 1 of 3: HTTP 404");
    expect(missing).toHaveBeenCalledTimes(1);
  } finally {
    timers.mockRestore();
    vi.useRealTimers();
  }
});

test("rejects failed downloads without publishing a partial model", async () => {
  const root = await scratch();
  await expect(
    fetchModel(root, { model, fetchImpl: async () => new Response("missing", { status: 404 }) }),
  ).rejects.toThrow("HTTP 404");
  expect(await readdir(root)).toEqual([]);
});

async function endpoint(embed) {
  const server = embeddingServer(embed);
  servers.push(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

test("serves discovery and ordered single or batched vectors through the real HTTP protocol", async () => {
  const embed = vi.fn(async (text) => [text.length, 0.25]);
  const url = await endpoint(embed);
  expect((await (await fetch(`${url}/v1/models`)).json()).data[0].id).toBe(REFERENCE_MODEL.id);
  for (const input of ["a", ["a", "longer"]]) {
    const response = await fetch(`${url}/v1/embeddings`, {
      method: "POST",
      body: JSON.stringify({ model: REFERENCE_MODEL.id, input }),
    });
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data).toEqual(
      (Array.isArray(input) ? input : [input]).map((text, index) => ({
        object: "embedding",
        index,
        embedding: [text.length, 0.25],
      })),
    );
  }
  expect(embed.mock.calls.map(([text]) => text)).toEqual(["a", "a", "longer"]);
});

test("rejects malformed requests and unknown models before calling the evaluator", async () => {
  const embed = vi.fn();
  const url = await endpoint(embed);
  for (const body of [
    "bad JSON",
    JSON.stringify({ model: "unknown", input: "a" }),
    JSON.stringify({ model: REFERENCE_MODEL.id, input: [7] }),
  ]) {
    expect((await fetch(`${url}/v1/embeddings`, { method: "POST", body })).status).toBe(400);
  }
  expect((await fetch(`${url}/unknown`)).status).toBe(404);
  expect(embed).not.toHaveBeenCalled();
});
