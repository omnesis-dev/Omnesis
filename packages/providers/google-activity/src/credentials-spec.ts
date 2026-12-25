// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { signInPageField, type ProviderCredentialsSpec } from "@omnesis/core";
import { RESOURCES, resourceGroup, resourceLabel } from "./resources.js";
import { FILE_KEY } from "./tokens.js";

/** The scopes to tick on the consent screen, one per line, as the console names them. */
const SCOPE_LIST = RESOURCES.map(
  (resource) => `- \`dataportability.${resourceGroup(resource)}\` (${resourceLabel(resource)})`,
).join("\n");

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
    {
      ...signInPageField,
      help:
        "On the [Credentials page](https://console.cloud.google.com/apis/credentials), open your " +
        "client and add `https://signin.omnesis.app/return` and " +
        "`http://localhost:3004/oauth2callback` under **Authorized redirect URIs**. A **Desktop " +
        "app** client has no such list: it needs replacing with a **Web application** client, " +
        "and accounts already connected through the old one then need signing in again.",
    },
  ],
  wizard: {
    intro:
      "This works only for Google accounts in the European Economic Area (the EU countries, " +
      "Iceland, Liechtenstein and Norway), Switzerland and the United Kingdom. " +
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
    estMinutes: 10,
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
          "billing account to the project, creating one if you have none.",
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
        title: "Configure the consent screen and publish to Production",
        body:
          "Pick **External**, then **Create**. Fill in the app name (e.g. Omnesis) and your " +
          "email. If the project already has a consent screen, keep it.\n\n" +
          "On the **Data access** page (older console: **Scopes**), click **Add or remove " +
          "scopes**, filter by **Data Portability API**, and tick these fifteen. The name " +
          "after the last dot of each scope is what to look for:\n\n" +
          SCOPE_LIST +
          "\n\nA scope left out here is data Omnesis cannot ask for; Google refuses the " +
          "sign-in if Omnesis asks for one the consent screen does not list.\n\n" +
          "**Publish the app.** On the **Audience** page, click **Publish app** so the status " +
          "is **In production**. This matters more here than anywhere: for an app left in " +
          "**Testing**, Google ends this access after 7 days whatever you choose when you " +
          "sign in. Don't submit the app for verification; when you authorize, click through " +
          'the "Google hasn\'t verified this app" → **Advanced** → **Continue** warning.',
        url: "https://console.cloud.google.com/apis/credentials/consent",
      },
      {
        kind: "open-url",
        title: "Create the OAuth client",
        body:
          "Click **+ Create credentials → OAuth client ID**.\n\n" +
          "Application type: **Web application**. Name: anything. Under **Authorized redirect " +
          "URIs**, add these two:\n" +
          "  • `http://localhost:3004/oauth2callback`\n" +
          "  • `https://signin.omnesis.app/return`\n\n" +
          "The second is a small page that passes the sign-in back to your own Omnesis, so you " +
          "can sign in from any browser. It never sees your data or your client secret. Google " +
          "asks for its domain, `omnesis.app`, under **Authorized domains** on the **Branding** " +
          "page. To do without it, create a **Desktop app** client instead and empty **Sign-in " +
          "page** on the next screen.\n\n" +
          "Click **Create** — you'll get a **Client ID** and **Client secret**. " +
          "Keep that dialog open; you'll paste both on the next screen.",
        url: "https://console.cloud.google.com/apis/credentials",
      },
    ],
  },
};
