// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

declare module "qrcode-terminal" {
  const terminal: {
    generate(text: string, options: { small: boolean }, done: (drawn: string) => void): void;
  };
  export default terminal;
}
