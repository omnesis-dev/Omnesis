// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ProviderCredentialsSpec } from "@omnesis/core";

/**
 * Notion OAuth credentials spec.
 *
 * Required: each Omnesis user registers their own Notion connection, so no
 * shared secret ships with the software and each owner can rotate theirs.
 */
export const notionCredentialsSpec: ProviderCredentialsSpec = {
  fileKey: "notion",
  required: true,
  returnAddresses: { localhost: "http://localhost:3002/oauth2callback", takes: "list" },
  fields: [
    {
      name: "client_id",
      label: "OAuth client ID",
      placeholder: "12345678-90ab-cdef-1234-567890abcdef",
      pattern: "^[A-Za-z0-9_-]+$",
      patternHint:
        "This is not a client ID. In Notion, copy the field called OAuth client ID: " +
        "letters and numbers in five groups.",
    },
    {
      name: "client_secret",
      label: "OAuth client secret",
      placeholder: "secret_...",
      secret: true,
      // Notion lists an authorization URL next to the secret.
      pattern: "^[A-Za-z0-9_-]+$",
      patternHint:
        "This is not a client secret. In Notion, copy the field called OAuth client secret, " +
        "not the authorization URL.",
    },
  ],
  wizard: {
    intro:
      "To read your Notion pages, Omnesis needs a client ID and a client secret from a free " +
      "Notion connection of your own.",
    why:
      "Notion gives access only to apps it knows. A connection of your own is known to you " +
      "alone, and reads only the pages you choose when you sign in.",
    estMinutes: 3,
    steps: [
      {
        kind: "open-url",
        title: "Create a connection",
        body:
          "On the **Developer tools** page, click **New connection** and fill in the form.\n\n" +
          "**Name**\n" +
          "`Omnesis`\n\n" +
          "**Authentication method**: **OAuth**\n\n" +
          "**Installable in**: leave **Any workspace**\n\n" +
          "**Redirect URIs**\n" +
          "`http://localhost:3002/oauth2callback`\n\n" +
          "Click **Create connection**.",
        template:
          "On the **Developer tools** page, click **New connection** and fill in the form.\n\n" +
          "**Name**\n" +
          "`Omnesis`\n\n" +
          "**Authentication method**: **OAuth**\n\n" +
          "**Installable in**: leave **Any workspace**\n\n" +
          "**Redirect URIs**: add each of these addresses\n\n" +
          "{returnAddresses}\n\n" +
          "They are the places Notion may send you back to after you sign in. Add them all: " +
          "Omnesis uses the one that works from the browser you are in.\n\n" +
          "Click **Create connection**.",
        url: "https://www.notion.so/profile/integrations",
      },
      {
        kind: "instruction",
        title: "Copy the client ID and secret",
        body:
          "On the connection's page, find **OAuth client ID** and **OAuth client secret**. " +
          "You paste both on the next screen.\n\n" +
          "The **Authorization URL** next to them is not needed.\n\n" +
          "If the page lists **Capabilities**, leave **Read content** on, and let it read user " +
          "information (without email addresses is fine).",
      },
    ],
  },
};
