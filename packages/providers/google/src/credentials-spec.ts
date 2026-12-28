// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ProviderCredentialsSpec } from "@omnesis/core";

/** What an app Google has not reviewed shows at its first sign-in. */
const WARNING =
  "**When you sign in**, Google warns that it hasn't verified this app. That is your own app: " +
  "click **Advanced**, then the link to go on to Omnesis.";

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
 * The wizard gives one Google page per step: creating the project, turning on
 * the APIs, registering the app (External), giving it the links Google wants
 * before it publishes, publishing it, and creating an OAuth client: a Desktop-app one, which takes no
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
      "about 10 minutes, and never need to open it again.",
    estMinutes: 10,
    steps: [
      {
        kind: "open-url",
        title: "Create a project",
        body:
          "Google keeps this setup in a **project**. If you have never used Google Cloud, it " +
          "first asks for your country and to accept its terms. You don't need the free trial " +
          "or a payment card.\n\n" +
          "**Project name**\n" +
          "`omnesis`\n\n" +
          "Leave the rest as it is and click **Create**.\n\n" +
          "**It worked when** the project's name is in the bar at the top of the page. If " +
          "another name is there, click it and choose the new project: every step from here " +
          "applies to the project shown in that bar.",
        url: "https://console.cloud.google.com/projectcreate",
      },
      {
        kind: "open-url",
        title: "Turn on the four APIs",
        body:
          "An API is how a program reads one Google service. Open each of these pages and " +
          "click **Enable**:\n\n" +
          "- Gmail: https://console.cloud.google.com/apis/library/gmail.googleapis.com\n" +
          "- Calendar: https://console.cloud.google.com/apis/library/calendar-json.googleapis.com\n" +
          "- Drive: https://console.cloud.google.com/apis/library/drive.googleapis.com\n" +
          "- Contacts: https://console.cloud.google.com/apis/library/people.googleapis.com\n\n" +
          "**It worked when** each page shows **Manage** where **Enable** was.",
        url: "https://console.cloud.google.com/apis/library/gmail.googleapis.com",
      },
      {
        kind: "open-url",
        title: "Tell Google about your app",
        body:
          "Click **Get started** and fill in the short form.\n\n" +
          "**App name**\n" +
          "`Omnesis`\n\n" +
          "**User support email**: your own address. Click **Next**.\n\n" +
          "**Audience**: choose **External**. It means the app is for ordinary Google " +
          "accounts like yours, not that anyone else gets in. (**Internal** is only for " +
          "accounts of one Google Workspace organization.) Click **Next**.\n\n" +
          "**Contact information**: your own address again. Click **Next**, tick the box to " +
          "agree, then **Continue** and **Create**.\n\n" +
          "**No Get started button?** This project already has an app. Go on to the next step.",
        url: "https://console.cloud.google.com/auth/overview",
      },
      {
        kind: "open-url",
        title: "Add the links Google asks for",
        body:
          "Google won't publish an app without a home page and a privacy policy. You don't " +
          "need a website: use the ones of Omnesis. In **App domain**, enter:\n\n" +
          "**Application home page**\n" +
          "`https://omnesis.dev`\n\n" +
          "**Application privacy policy link**\n" +
          "`https://omnesis.dev/privacy`\n\n" +
          "Leave **Application terms of service link** empty. In **Authorized domains**, " +
          "click **Add domain** and enter the site those two links are on:\n\n" +
          "`omnesis.dev`\n\n" +
          "Click **Save**. Skip the logo: adding one makes Google review the app.",
        url: "https://console.cloud.google.com/auth/branding",
      },
      {
        kind: "open-url",
        title: "Publish the app",
        body:
          "Under **Publishing status**, click **Publish app** and confirm.\n\n" +
          "**It worked when** the status is **In production**.\n\n" +
          "Don't skip this one: while the status is **Testing**, Google ends every sign-in " +
          "after 7 days, and you would have to sign in again each week. Publishing lists the " +
          "app nowhere. If Google suggests verification, ignore it: an app only you use " +
          "doesn't need it.",
        url: "https://console.cloud.google.com/auth/audience",
      },
      {
        kind: "open-url",
        title: "Create the client ID and secret",
        body:
          "Click **Create client**.\n\n" +
          "**Application type**: **Desktop app**\n\n" +
          "**Name**\n" +
          "`Omnesis`\n\n" +
          "Click **Create**. Google shows a **Client ID** and a **Client secret**. Keep that " +
          "window open: you paste both on the next screen, and Google shows the whole secret " +
          "only once.\n\n" +
          WARNING,
        template:
          "Click **Create client**.\n\n" +
          "**Application type**: **Web application**\n\n" +
          "**Name**\n" +
          "`Omnesis`\n\n" +
          "Leave **Authorized JavaScript origins** empty. Under **Authorized redirect URIs**, " +
          "click **Add URI** once for each of these addresses and paste it in:\n\n" +
          "{returnAddresses}\n\n" +
          "They are the places Google may send you back to after you sign in. Add them all: " +
          "Omnesis uses the one that works from the browser you are in.\n\n" +
          "Click **Create**. Google shows a **Client ID** and a **Client secret**. Keep that " +
          "window open: you paste both on the next screen, and Google shows the whole secret " +
          "only once.\n\n" +
          "**If Google says a domain is not authorized**, add these to **Authorized domains** " +
          "on the page of step 4, then try again:\n\n" +
          "{returnDomains}\n\n" +
          WARNING,
        url: "https://console.cloud.google.com/auth/clients",
      },
    ],
  },
};
