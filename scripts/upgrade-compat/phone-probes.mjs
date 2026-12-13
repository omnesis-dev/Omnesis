// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import assert from "node:assert/strict";
import { loopbackUrl, requestJson } from "./wire-process.mjs";

// Exercise both phone wire formats against each binary using the same device
// credentials across replacement. No carrier credentials or real pushes.
async function send(gateway, phone) {
  await requestJson(gateway.base, gateway.token, `/admin/push/test?deviceId=${phone.id}`, {});
}

async function receive(gateway, phone) {
  const response = await fetch(`${loopbackUrl(gateway.base)}/notifications/claim`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${phone.token}`,
      "Content-Type": "application/json",
      ...(phone.current ? { "X-Omnesis-Watch-Approval-Notifications": "1" } : {}),
    },
    body: "{}",
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200, `${phone.kind} diagnostic delivery`);
  const delivery = await response.json();
  assert.equal(delivery.kind, "diagnostic");
  const receipt = await requestJson(gateway.base, phone.token, "/notifications/confirm", {
    id: delivery.id,
  });
  assert.equal(receipt.ok, true);
  for (const path of ["/status", "/admin/access", "/admin/privacy/approvals"]) {
    await requestJson(gateway.base, phone.token, path);
  }
}

export async function preparePhoneProbes(gateway) {
  const phones = [];
  for (const kind of ["ios", "android"])
    for (const current of [false, true]) {
      const registration = await requestJson(gateway.base, gateway.token, "/admin/devices", {
        kind,
        name: `Upgrade fixture ${kind} ${current ? "current" : "released"}`,
        scopes: ["admin", "read", "push:claim"],
        ...(current ? { capabilities: { watchApprovalNotifications: true } } : {}),
      });
      const phone = { kind, current, id: registration.device.id, token: registration.token };
      await send(gateway, phone);
      await receive(gateway, phone);
      await send(gateway, phone);
      phones.push(phone);
    }
  return phones;
}

export async function verifyPhoneProbes(gateway, phones) {
  for (const phone of phones) {
    // Claim work queued by the old gateway first, then repeat on the candidate.
    await receive(gateway, phone);
    await send(gateway, phone);
    await receive(gateway, phone);
  }
}
