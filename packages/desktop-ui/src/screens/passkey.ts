// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../app/navigator.js";
import { ui, type UiNode } from "../runtime/element.js";
import type { App } from "../app/app.js";
import type { PasskeyPrompt } from "../library/step-up.js";

/** Stands over the window while the owner confirms a change with their passkey in the browser. */
class PasskeyDialog extends Screen {
  constructor(
    private readonly open: () => void,
    private readonly cancel: () => void,
  ) {
    super();
    this.own(cancel);
  }

  render(): UiNode {
    return ui.dialog(
      {
        title: "Confirm it’s you",
        size: "small",
        onClose: this.cancel,
        actions: [
          ui.button({ name: "passkey-cancel", title: "Cancel", onActivate: this.cancel }),
          ui.button({
            name: "passkey-open",
            title: "Open the Page Again",
            symbol: "external",
            onActivate: this.open,
          }),
        ],
      },
      ui.text({
        name: "passkey-message",
        text: "Your browser asks for your passkey. This change is made as soon as you confirm it there.",
      }),
      ui.progress({ label: "Waiting for your passkey" }),
    );
  }
}

/** Opens the confirmation page in the browser, and comes back to Omnesis once it is done. */
export const passkeyPrompt =
  (app: App): PasskeyPrompt =>
  ({ page }, signal) =>
    new Promise((resolve) => {
      const open = (): void => app.run(app.call("openUrl", { url: page }));
      const dialog = new PasskeyDialog(open, resolve);
      signal.addEventListener("abort", () => {
        app.nav.leave(dialog);
        app.run(app.call("presentWindow", {}));
      });
      app.nav.present(dialog);
      open();
    });
