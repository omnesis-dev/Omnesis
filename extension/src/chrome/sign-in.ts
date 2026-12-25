// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./chrome-api.js";
import { initSignInPage } from "./sign-in-page.js";

document.addEventListener(
  "DOMContentLoaded",
  () => void initSignInPage(document, location.hash.slice(1), chrome.storage),
);

export {};
