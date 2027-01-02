// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { RESOURCES, resourceGroup, resourceLabel } from "./resources.js";
import { FILE_KEY } from "./tokens.js";
import type { ProviderCredentialsSpec } from "@omnesis/core";

/** The scopes to tick on the consent screen, one per line, as the console names them. */
const SCOPE_LIST = RESOURCES.map(
  (resource) => `- \`dataportability.${resourceGroup(resource)}\` (${resourceLabel(resource)})`,
).join("\n");

/** What an app Google has not reviewed shows at its first sign-in. */
const WARNING =
  "**When you sign in**, Google warns that it hasn't verified this app. That is your own app: " +
  "click **Advanced**, then the link to go on to Omnesis.";

/**
 * Google Activity credentials spec.
 *
 * Each install registers its own Google Cloud project and OAuth client. A
 * shared client is not an option: every Data Portability scope is one Google
 * classes as restricted, and a client many people sign in to needs a security
 * assessment a free self-hosted tool cannot go through.
 *
 * The client is kept apart from the one the Gmail, Calendar and Drive sources
 * use. Google refuses an authorization that mixes Data Portability scopes with
 * any other, and this access ends on a date where that one does not, so the
 * two are separate connections with separate lifetimes.
 */
export const googleActivityCredentialsSpec: ProviderCredentialsSpec = {
  fileKey: FILE_KEY,
  required: true,
  returnAddresses: { localhost: "http://localhost:3004/oauth2callback", takes: "list" },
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
      "This works only for Google accounts in the European Union, Switzerland and the " +
      "United Kingdom. " +
      "To read what Google keeps for your account (your search, YouTube and Maps activity, " +
      "Chrome history and bookmarks, saved places and lists, custom maps, reviews, subscriptions, playlists " +
      "and Play purchases), Omnesis needs a client ID and a client secret from a Google Cloud " +
      "project of your own.",
    why:
      "Google offers this data through its Data Portability API, and only where the law requires " +
      "it to, which is why other countries are left out. An app many people sign in to needs " +
      "a paid security review to use it; a project of your own reads only your own account. " +
      "Use a project of its own rather than the one behind Gmail and Calendar: Google removes " +
      "access for a whole project at once, so ending this connection would end those too.",
    estMinutes: 15,
    steps: [
      {
        kind: "open-url",
        title: "Create or choose a Google Cloud project",
        body:
          "Open the Cloud Console and create a new project (any name, e.g. omnesis-activity). " +
          "One you already have works too, best if no other source uses it.",
        url: "https://console.cloud.google.com/projectcreate",
      },
      {
        kind: "open-url",
        title: "Link a billing account to the project",
        body:
          "Google requires a billing account on a project before it can use the Data " +
          "Portability API. The API itself has no charge. Open **Billing**, and link a " +
          "billing account to the project, creating one if you have none.\n\n" +
          "**On a free trial?** Upgrade it to a paid account. Google closes a trial's billing " +
          "account after 90 days, and this access stops with it.",
        url: "https://console.cloud.google.com/billing",
      },
      {
        kind: "open-url",
        title: "Enable the Data Portability API",
        body: "With the project selected, click **Enable**.",
        url: "https://console.cloud.google.com/apis/library/dataportability.googleapis.com",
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
          "accounts like yours, not that anyone else gets in. Click **Next**.\n\n" +
          "**Contact information**: your own address again. Click **Next**, tick the box to " +
          "agree, then **Continue** and **Create**.\n\n" +
          "**No Get started button?** This project already has an app. Go on to the next step.",
        url: "https://console.cloud.google.com/auth/overview",
      },
      {
        kind: "open-url",
        title: "Choose what Omnesis may ask for",
        body:
          "Click **Add or remove scopes**, filter by **Data Portability API**, and tick these " +
          "fifteen. The name after the last dot of each scope is what to look for:\n\n" +
          SCOPE_LIST +
          "\n\nClick **Update**, then **Save**.\n\n" +
          "A scope left out here is data Omnesis cannot ask for; Google refuses the " +
          "sign-in if Omnesis asks for one that is not ticked.",
        url: "https://console.cloud.google.com/auth/scopes",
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
          "Don't skip this one: while the status is **Testing**, Google ends this access " +
          "after 7 days whatever you choose when you sign in. Publishing lists the app " +
          "nowhere. If Google suggests verification, ignore it.",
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
          "on the page of step 6, then try again:\n\n" +
          "{returnDomains}\n\n" +
          WARNING,
        url: "https://console.cloud.google.com/auth/clients",
      },
    ],
  },
};
