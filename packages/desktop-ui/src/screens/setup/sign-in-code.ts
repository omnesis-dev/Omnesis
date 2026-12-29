// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../../runtime/element.js";
import type { App } from "../../app/app.js";
import type { AccountProgress } from "../../app/progress.js";

/**
 * The code of the sign-in that is under way. The browser shows it too and asks the owner to compare
 * the two, and it carries the sign-in to a browser on another device.
 */
export function signInCode(app: App, { stage }: AccountProgress): UiNode | undefined {
  if (stage.stage !== "signIn" || !stage.code || !stage.connectUrl) return undefined;
  const { code, connectUrl } = stage;
  return ui.card(
    { padded: true },
    ui.stack(
      { gap: "tight" },
      ui.text({ style: "heading", text: "Signing in on another device?" }),
      ui.text({
        tone: "secondary",
        text: `Go to ${connectUrl.replace(/^https:\/\//, "").replace(/\/$/, "")} and enter this code:`,
      }),
    ),
    ui.code({
      name: "account-step-code",
      text: code,
      copyTitle: "Copy Code",
      onCopy: () => app.run(app.call("copyText", { text: code })),
    }),
  );
}
