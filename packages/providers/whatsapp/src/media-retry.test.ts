// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, test, expect, vi } from "vitest";
import {
  buildMediaRetryContext,
  classifyMediaDownloadError,
  downloadAskingPhone,
  PhoneSilentError,
} from "./media-retry.js";

const fakeLogger = { info: vi.fn(), debug: vi.fn() } as never;

describe("buildMediaRetryContext", () => {
  test("returns a context whose reuploadRequest delegates to sock.updateMediaMessage", async () => {
    const updateMediaMessage = vi.fn(async (m: { key: { id: string } }) => ({
      ...m,
      refreshed: true,
    }));
    const ctx = buildMediaRetryContext({ updateMediaMessage } as never, fakeLogger);

    expect(ctx).toBeDefined();
    expect(ctx?.logger).toBe(fakeLogger);

    const msg = { key: { id: "voice-1" } } as never;
    const out = await ctx!.reuploadRequest(msg);
    expect(updateMediaMessage).toHaveBeenCalledWith(msg);
    expect(out).toMatchObject({ refreshed: true });
  });

  test("binds the socket as receiver so updateMediaMessage keeps its `this`", async () => {
    const sock = {
      marker: "the-socket",
      async updateMediaMessage(this: { marker: string }, m: unknown) {
        return { receiver: this.marker, m };
      },
    };
    const ctx = buildMediaRetryContext(sock as never, fakeLogger);
    const out = (await ctx!.reuploadRequest({ key: { id: "x" } } as never)) as unknown as {
      receiver: string;
    };
    expect(out.receiver).toBe("the-socket");
  });

  test("returns undefined when the socket can't re-request (pre-connect / test stub)", () => {
    expect(buildMediaRetryContext(null, fakeLogger)).toBeUndefined();
    expect(buildMediaRetryContext(undefined, fakeLogger)).toBeUndefined();
    expect(buildMediaRetryContext({} as never, fakeLogger)).toBeUndefined();
    expect(
      buildMediaRetryContext({ updateMediaMessage: undefined } as never, fakeLogger),
    ).toBeUndefined();
  });
});

describe("classifyMediaDownloadError", () => {
  test("treats 404/410/412 as terminal (gone from CDN/phone, or undecryptable)", () => {
    // Baileys surfaces media-retry results as a Boom with `.output.statusCode`.
    expect(classifyMediaDownloadError({ output: { statusCode: 404 } })).toBe("terminal");
    expect(classifyMediaDownloadError({ output: { statusCode: 410 } })).toBe("terminal");
    expect(classifyMediaDownloadError({ output: { statusCode: 412 } })).toBe("terminal");
    // Some errors carry statusCode directly.
    expect(classifyMediaDownloadError({ statusCode: 404 })).toBe("terminal");
  });

  test("recognizes the device re-upload failure messages as terminal", () => {
    expect(
      classifyMediaDownloadError(new Error("Media re-upload failed by device (NOT_FOUND)")),
    ).toBe("terminal");
    expect(classifyMediaDownloadError(new Error("media no longer available on phone"))).toBe(
      "terminal",
    );
    expect(
      classifyMediaDownloadError(new Error("Media re-upload failed by device (DECRYPTION_ERROR)")),
    ).toBe("terminal");
  });

  test("treats timeouts, network errors, and GENERAL_ERROR as transient", () => {
    expect(classifyMediaDownloadError(new Error("Timed out after 60000ms: media download x"))).toBe(
      "transient",
    );
    expect(classifyMediaDownloadError(new Error("socket hang up"))).toBe("transient");
    expect(classifyMediaDownloadError({ output: { statusCode: 418 } })).toBe("transient");
    expect(classifyMediaDownloadError("some string")).toBe("transient");
    expect(classifyMediaDownloadError(undefined)).toBe("transient");
  });
});

describe("downloadAskingPhone", () => {
  afterEach(() => void vi.useRealTimers());
  const message = { key: { id: "img-1" } } as never;
  const status = (statusCode: number) =>
    Object.assign(new Error(`status ${statusCode}`), { output: { statusCode } });
  const ctx = (reuploadRequest: () => Promise<unknown>) =>
    ({ reuploadRequest: vi.fn(reuploadRequest), logger: fakeLogger }) as never as {
      reuploadRequest: ReturnType<typeof vi.fn>;
      logger: never;
    };

  test("an expired address is asked of the phone, and the answer is downloaded", async () => {
    const fresh = { key: { id: "img-1" }, fresh: true };
    const phone = ctx(async () => fresh);
    const download = vi.fn(async (asked: unknown) => {
      if (asked !== fresh) throw status(403);
      return "bytes";
    });
    await expect(downloadAskingPhone(message, phone as never, download)).resolves.toBe("bytes");
    expect(phone.reuploadRequest).toHaveBeenCalledExactlyOnceWith(message);
  });

  test("the phone is not asked twice when its answer is refused too", async () => {
    const phone = ctx(async () => message);
    const refused = async () => Promise.reject(status(403));
    await expect(downloadAskingPhone(message, phone as never, refused)).rejects.toThrow("403");
    expect(phone.reuploadRequest).toHaveBeenCalledOnce();
  });

  test("any other failure, and a link that cannot ask, are left as they are", async () => {
    const phone = ctx(async () => message);
    await expect(
      downloadAskingPhone(message, phone as never, () => Promise.reject(status(500))),
    ).rejects.toThrow("500");
    expect(phone.reuploadRequest).not.toHaveBeenCalled();
    await expect(
      downloadAskingPhone(message, undefined, () => Promise.reject(status(403))),
    ).rejects.toThrow("403");
  });

  test("a phone that does not have the file is final, one that does not answer is not", async () => {
    const without = ctx(() => Promise.reject(status(404)));
    const expired = () => Promise.reject(status(403));
    const final = await downloadAskingPhone(message, without as never, expired).catch(
      (error: unknown) => error,
    );
    expect(classifyMediaDownloadError(final)).toBe("terminal");

    vi.useFakeTimers();
    const silent = downloadAskingPhone(
      message,
      ctx(() => new Promise(() => {})) as never,
      expired,
    ).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(30_000);
    const error = await silent;
    expect(error).toBeInstanceOf(PhoneSilentError);
    expect(classifyMediaDownloadError(error)).toBe("transient");
  });
});
