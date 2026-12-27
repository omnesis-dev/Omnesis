// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ProviderCredentialsSpec } from "@omnesis/core";

/**
 * Google OAuth credentials spec.
 *
 * Required: each Omnesis user creates their own Google Cloud project + OAuth
 * client. We don't ship a bundled client because:
 *
 *   - Google caps test-mode external apps at 100 test users.
 *   - Gmail-scope verification needs a CASA security audit, which doesn't fit
 *     a free, local, privacy-first OSS tool.
 *
 * The wizard walks the user through creating the project, enabling APIs,
 * configuring the OAuth consent screen (External) and publishing it to
 * Production, and creating an OAuth client: a Desktop-app one, which takes no
 * addresses and ends every sign-in on `localhost`, or, where the gateway offers
 * return addresses, a Web-application one registered with every address a
 * sign-in may end on. Publishing to Production matters: Google expires
 * the refresh token after 7 days for Testing-status apps that request sensitive
 * scopes, which would force a weekly re-auth. Production status stops that and
 * needs no verification for personal use.
 */
export const googleCredentialsSpec: ProviderCredentialsSpec = {
  fileKey: "google",
  required: true,
  returnAddresses: { localhost: "http://localhost:3000/oauth2callback", takes: "list" },
  fields: [
    {
      name: "client_id",
      label: "Client ID",
      placeholder: "123456789012-abc...apps.googleusercontent.com",
      pattern: "^[0-9]+-[a-z0-9]+\\.apps\\.googleusercontent\\.com$",
      patternHint: "Must look like 123456789012-xyz.apps.googleusercontent.com",
    },
    {
      name: "client_secret",
      label: "Client secret",
      placeholder: "GOCSPX-...",
      secret: true,
      pattern: "^GOCSPX-[A-Za-z0-9_-]+$",
      patternHint: "Must start with GOCSPX-",
    },
  ],
  wizard: {
    intro:
      "To read your Gmail, Calendar, Drive and Contacts, Omnesis needs a client ID and a " +
      "client secret from a free Google Cloud project of your own.",
    why:
      "Google lets an app read people's mail only after a paid security review, which a " +
      "free app that runs on your own computer can't go through. A project of your own " +
      "needs no review because it reads only your own account. You create it once, in " +
      "about 5 minutes, and never need to open it again.",
    estMinutes: 5,
    steps: [
      {
        kind: "open-url",
        title: "Create a Google Cloud project",
        body:
          "Open the Cloud Console and create a new project (any name — e.g. omnesis). " +
          "If you already have a project you want to reuse, just select it.",
        url: "https://console.cloud.google.com/projectcreate",
      },
      {
        kind: "open-url",
        title: "Enable the four APIs",
        body:
          "Enable each of these APIs for the project (one click each):\n" +
          "  • Gmail API\n" +
          "  • Google Calendar API\n" +
          "  • Google Drive API\n" +
          "  • People API (for Contacts)",
        url: "https://console.cloud.google.com/apis/library",
      },
      {
        kind: "open-url",
        title: "Configure the consent screen and publish to Production",
        body:
          "Pick **External**, then **Create**. Fill in the app name (e.g. Omnesis) " +
          "and your email. You don't need a logo.\n\n" +
          "Google won't publish the app until it has a home page and a privacy policy " +
          "(the **Branding** page's **App domain** section), but you don't need a website " +
          "of your own: Google " +
          "reviews these links only when an app is submitted for verification, which " +
          "Omnesis doesn't need. Enter `https://omnesis.dev` as the home page, " +
          "`https://omnesis.dev/privacy` as the privacy policy, and add `omnesis.dev` " +
          "under **Authorized domains**, or use any public page you control. Don't " +
          "submit the app for verification.\n\n" +
          "On the **Scopes** page, leave the defaults: Omnesis asks for the access it needs " +
          "when you sign in.\n\n" +
          "**Publish the app.** On the **Audience** page (older console: the consent " +
          "screen's **Publishing status**), click **Publish app** and confirm so the " +
          "status is **In production**. This is the important step: an app left in " +
          "**Testing** loses its sign-in after 7 days, so Omnesis would ask you to sign in " +
          "to Google again every week. Publishing stops " +
          "that, and needs no Google verification for personal use — when you authorize, " +
          'just click through the one-time "Google hasn\'t verified this app" → ' +
          "**Advanced** → **Continue** warning.",
        template:
          "Pick **External**, then **Create**. Fill in the app name (e.g. Omnesis) " +
          "and your email. You don't need a logo.\n\n" +
          "Google won't publish the app until it has a home page and a privacy policy " +
          "(the **Branding** page's **App domain** section), but you don't need a website " +
          "of your own: Google " +
          "reviews these links only when an app is submitted for verification, which " +
          "Omnesis doesn't need. Enter `https://omnesis.dev` as the home page, " +
          "`https://omnesis.dev/privacy` as the privacy policy. Under **Authorized domains**, " +
          "add `omnesis.dev`, and {returnDomains} for the addresses you register in the next " +
          "step. Don't " +
          "submit the app for verification.\n\n" +
          "On the **Scopes** page, leave the defaults: Omnesis asks for the access it needs " +
          "when you sign in.\n\n" +
          "**Publish the app.** On the **Audience** page (older console: the consent " +
          "screen's **Publishing status**), click **Publish app** and confirm so the " +
          "status is **In production**. This is the important step: an app left in " +
          "**Testing** loses its sign-in after 7 days, so Omnesis would ask you to sign in " +
          "to Google again every week. Publishing stops " +
          "that, and needs no Google verification for personal use — when you authorize, " +
          'just click through the one-time "Google hasn\'t verified this app" → ' +
          "**Advanced** → **Continue** warning.",
        url: "https://console.cloud.google.com/apis/credentials/consent",
      },
      {
        kind: "open-url",
        title: "Create the OAuth client",
        body:
          "Click **+ Create credentials → OAuth client ID**.\n\n" +
          "Application type: **Desktop app**. Name: anything.\n\n" +
          "Click **Create** — you'll get a **Client ID** and **Client secret**. " +
          "Keep that dialog open; you'll paste both on the next screen.",
        template:
          "Click **+ Create credentials → OAuth client ID**.\n\n" +
          "Application type: **Web application**. Name: anything. Under **Authorized redirect " +
          "URIs**, add every address in this list:\n" +
          "{returnAddresses}\n\n" +
          "They are the places Google may send you back to after you sign in. Omnesis picks the " +
          "one that works from the browser you are using, so add them all.\n\n" +
          "Click **Create** — you'll get a **Client ID** and **Client secret**. " +
          "Keep that dialog open; you'll paste both on the next screen.",
        url: "https://console.cloud.google.com/apis/credentials",
      },
    ],
  },
};
