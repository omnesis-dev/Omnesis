// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ProviderCredentialsSpec } from "@omnesis/core";

export const imapCredentialsSpec: ProviderCredentialsSpec = {
  fileKey: "imap",
  required: true,
  perAccount: true,
  fields: [
    {
      name: "host",
      label: "IMAP hostname",
      placeholder: "imap.example.com",
      pattern:
        "^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\\.)+[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$",
      patternHint: "Enter the TLS IMAP hostname from your mail provider",
    },
    {
      name: "email",
      // Older callers send an email-shaped username as both identity and login.
      required: false,
      label: "Email address",
      placeholder: "account@example.com",
      pattern: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$",
      patternHint: "Use the full email address",
    },
    {
      name: "username",
      label: "IMAP username",
      placeholder: "Your email address or the login your provider specifies",
      pattern: "^[^\\x00-\\x1f\\x7f]{1,320}$",
      patternHint: "Enter the IMAP login from your mail provider",
    },
    {
      name: "app_password",
      label: "IMAP password",
      placeholder: "App-specific password when available",
      secret: true,
    },
  ],
  wizard: {
    intro: "Connect an email account through its IMAP provider. Omnesis requires TLS on port 993.",
    why: "Omnesis reads recent mail over encrypted IMAP. Credentials stay on this collector and use the Omnesis secret-file system.",
    estMinutes: 3,
    steps: [
      {
        kind: "instruction",
        title: "Find the IMAP connection settings",
        body:
          "Open your mail provider's IMAP setup instructions. Find the TLS IMAP hostname and username. " +
          "If the provider offers app-specific passwords, create one for Omnesis instead of using your account password.",
      },
      {
        kind: "instruction",
        title: "Enter the secure IMAP credentials",
        body: "Enter your email address and the exact IMAP username from your mail provider. Use your email address as the username when they are the same. Omnesis connects with TLS on port 993 and does not allow plaintext IMAP.",
      },
    ],
  },
};
