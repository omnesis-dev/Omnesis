// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import terminal from "qrcode-terminal";

/** The squares of a QR code: one string of 0 and 1 for each line, without the quiet zone. */
export function qrModules(text: string): string[] {
  let drawn = "";
  // Each square is drawn as two spaces on a black (40) or white (47) background.
  terminal.generate(text, { small: false }, (output) => (drawn = output));
  const lines = drawn
    .split("\n")
    // eslint-disable-next-line no-control-regex -- the drawing is made of escape sequences
    .map((line) => [...line.matchAll(/\u001b\[4([07])m/g)].map(([, color]) => color === "0"))
    .filter((line) => line.length > 0);
  return lines.slice(1, -1).map((line) =>
    line
      .slice(1, -1)
      .map((dark) => (dark ? "1" : "0"))
      .join(""),
  );
}
