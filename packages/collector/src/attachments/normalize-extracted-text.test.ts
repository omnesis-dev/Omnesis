// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { describe, expect, test } from "vitest";
import * as CFB from "cfb";
import JSZip from "jszip";
import { normalizeExtractedText } from "./normalize-extracted-text.js";

describe("normalizeExtractedText", () => {
  test("keeps spaces within a line and removes them before normalized line breaks", () => {
    expect(normalizeExtractedText(" \0First \t word \t\r\nNext\t \rLast\n\n\n\n ")).toBe(
      "First \t word\nNext\nLast",
    );
    expect(normalizeExtractedText("one \t two\n\nthree")).toBe("one \t two\n\nthree");
  });

  test.each(["rtf", "ppt", "odt"] as const)(
    "%s reads a long space run without blocking on a search for a missing newline",
    async (format) => {
      // A valid, small document can hold a long space run with no following
      // newline. The deadline is a backstop against a parser blocking the test
      // runner; the assertion checks its extracted content as well.
      const text = `start${" \t".repeat(150_000)}end`;
      let bytes: Uint8Array;
      let module: string;
      let name: string;
      let mime: string;
      if (format === "rtf") {
        bytes = Buffer.from(`{\\rtf1 ${text}}`);
        module = "extract-rtf.ts";
        name = "extractRtfText";
        mime = "application/rtf";
      } else if (format === "ppt") {
        const body = Buffer.from(text, "utf16le");
        const header = Buffer.alloc(8);
        header.writeUInt16LE(0x0fa0, 2);
        header.writeUInt32LE(body.length, 4);
        const container = CFB.utils.cfb_new();
        CFB.utils.cfb_add(container, "PowerPoint Document", Buffer.concat([header, body]));
        bytes = CFB.write(container, { type: "buffer" }) as Buffer;
        module = "extract-legacy-office.ts";
        name = "extractLegacyOfficeText";
        mime = "application/vnd.ms-powerpoint";
      } else {
        const zip = new JSZip();
        zip.file(
          "content.xml",
          `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>${text}</text:p></office:text></office:body></office:document-content>`,
        );
        bytes = await zip.generateAsync({ type: "uint8array" });
        module = "extract-opendocument.ts";
        name = "extractOpenDocumentText";
        mime = "application/vnd.oasis.opendocument.text";
      }
      const child = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
            import { readFileSync } from "node:fs";
            const { [process.argv[2]]: extract } = await import(process.argv[1]);
            const bytes = Buffer.from(readFileSync(0, "utf8"), "base64");
            const result = await (process.argv[2] === "extractRtfText"
              ? extract(bytes)
              : extract(bytes, process.argv[3]));
            process.stdout.write(JSON.stringify(result));
          `,
          new URL(`./${module}`, import.meta.url).href,
          name,
          mime,
        ],
        { input: Buffer.from(bytes).toString("base64"), encoding: "utf8", timeout: 30_000 },
      );
      expect(child.error).toBeUndefined();
      expect(child.status, child.stderr).toBe(0);
      expect(JSON.parse(child.stdout)).toMatchObject({ text, truncated: false });
    },
    35_000,
  );
});
