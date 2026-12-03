// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./chrome-api.js";
import {
  BrowserAccountSignIn as AccountSignInClient,
  type AccountSignInDependencies,
} from "../push/account-signin.js";

export type { GatewayChoice, AccountConnection } from "../push/account-signin.js";
export { DEFAULT_ACCOUNT_RELAY_URL } from "../push/account-signin.js";

/** Chrome identity adapter for the shared account enrollment client. */
export class BrowserAccountSignIn extends AccountSignInClient {
  constructor(dependencies: Partial<AccountSignInDependencies> = {}) {
    super({
      ...dependencies,
      getRedirectURL:
        dependencies.getRedirectURL ?? ((path) => chrome.identity.getRedirectURL(path)),
      launchWebAuthFlow:
        dependencies.launchWebAuthFlow ?? ((details) => chrome.identity.launchWebAuthFlow(details)),
    });
  }
}
