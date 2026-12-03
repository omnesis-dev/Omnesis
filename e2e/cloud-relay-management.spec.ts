// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

function initial() {
  return {
    revision: 1,
    identities: [
      {
        id: "direct",
        names: ["direct.example.test"],
        kind: "self-signed",
        state: "valid",
        expiresAt: "2029-01-01T00:00:00Z",
        pinPolicy: "existing-device-policy",
      },
    ],
    enabled: false,
    configured: false,
    serviceConfigured: true,
    config: { termsAccepted: false, invitationRequired: true },
    enrollment: { state: "unconfigured" },
    tunnel: { state: "disabled" },
    certificate: { state: "unconfigured" },
    publicMcp: { ready: false },
    google: { configured: false },
    can: { configure: true, enable: false, disable: false, reconnect: false, renew: false },
  };
}
/** The portal as a stable gateway shows it, whatever mode the gateway under test runs in. */
async function stableStatus(page: Page) {
  await page.route("**/status", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), experimental: false },
    });
  });
}
async function signIn(page: Page) {
  const token = readFileSync(
    join(process.env.OMNESIS_PORTAL_TEST_CONFIG_DIR!, "token"),
    "utf8",
  ).trim();
  await page.goto(`/portal/?token=${encodeURIComponent(token)}`);
  await page.locator("nav.sidebar-nav").waitFor();
}
const CONNECTED = {
  enabled: true,
  configured: true,
  hostname: "g-fictional.relay.example.test",
  enrollment: { state: "enrolled" },
  tunnel: { state: "online", lastConnectedAt: "2028-01-01T00:00:00Z" },
  certificate: { state: "valid", expiresAt: "2029-01-01T00:00:00Z" },
  publicMcp: { ready: true, url: "https://g-fictional.relay.example.test/mcp" },
  can: { configure: false, enable: false, disable: true, reconnect: true, renew: true },
};
/** The relay's status, answered in memory, on the account page or (with `part` "relay") the relay's page. */
async function management(
  page: Page,
  google: Record<string, unknown> = { configured: false },
  overrides: Record<string, unknown> = {},
  part: "account" | "relay" = "account",
) {
  let status: Record<string, any> = { ...initial(), google, ...overrides };
  const calls: Array<{ operation: string; body: unknown }> = [];
  // The page asks the gateway to read the account when it opens and regains focus. That changes
  // nothing the page set, so it is counted apart from the actions.
  let refreshes = 0;
  await stableStatus(page);
  await page.route("**/admin/cloud-relay**", async (route) => {
    const operation = new URL(route.request().url()).pathname.split("/").slice(3).join("/");
    if (operation === "account/refresh") {
      refreshes++;
      expect(route.request().method()).toBe("POST");
      expect(route.request().headers()["x-omnesis-csrf"]).toBeTruthy();
    } else if (operation) {
      const body = route.request().postDataJSON();
      calls.push({ operation, body });
      expect(route.request().headers()["x-omnesis-csrf"]).toBeTruthy();
      if (operation === "google/link") {
        await route.fulfill({
          json: { authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=fictional" },
        });
        return;
      }
      if (operation === "account/unlink")
        status = {
          ...status,
          account: { ...status.account, linked: false, canLink: true, canUnlink: false },
          deviceEnrollment: undefined,
        };
      if (operation === "google/unlink")
        status = {
          ...status,
          google: { ...status.google, linked: false, canLink: true, canUnlink: false },
        };
      if (operation === "enrollment")
        status = {
          ...status,
          deviceEnrollment: { ...status.deviceEnrollment, policy: body.policy },
        };
      if (operation === "enable" || operation === "reconnect")
        status = {
          ...status,
          revision: 3,
          enabled: true,
          enrollment: { state: "enrolled" },
          tunnel: { state: "online", lastConnectedAt: "2028-01-01T00:00:00Z" },
          certificate: {
            state: "valid",
            expiresAt: "2028-03-01T00:00:00Z",
            lastRenewedAt: "2028-01-01T00:00:00Z",
          },
          publicMcp: { ready: true, url: "https://g-fictional.relay.example.test/mcp" },
          can: { configure: false, enable: false, disable: true, reconnect: true, renew: true },
        };
      if (operation === "disable")
        status = {
          ...status,
          revision: 4,
          enabled: false,
          tunnel: { state: "disabled" },
          publicMcp: { ready: false },
          can: { configure: true, enable: true, disable: false, reconnect: false, renew: false },
        };
    }
    await route.fulfill({ json: status });
  });
  // Connectivity's one answer for new devices, with no Tailscale device here: the account's policy.
  await page.route("**/admin/remote-access/new-devices", async (route) => {
    const body = route.request().postDataJSON();
    calls.push({ operation: "new-devices", body });
    expect(route.request().method()).toBe("PUT");
    expect(route.request().headers()["x-omnesis-csrf"]).toBeTruthy();
    status = { ...status, deviceEnrollment: { ...status.deviceEnrollment, policy: body.policy } };
    await route.fulfill({ json: { relay: status } });
  });
  await signIn(page);
  await page.goto(`/portal/settings/${part}`);
  await expect(page.locator(".relay-view").first()).toBeVisible();
  return {
    calls,
    refreshes: () => refreshes,
    setGoogle: (google: Record<string, unknown>) => {
      status = { ...status, google };
    },
    set: (patch: Record<string, unknown>) => {
      status = { ...status, ...patch };
    },
  };
}

const ACCOUNT = {
  activated: true,
  configured: true,
  linked: true,
  canLink: false,
  canUnlink: true,
  pendingUnlink: false,
};
const TURN_OFF_TIP =
  "Stops access from outside your home network. This gateway keeps its address and stays in your Omnesis account. You can turn it back on at any time.";
const TURN_ON_TIP =
  "Makes this gateway reachable from outside your home network again, at the same address.";

test("portal offers no manual setup form; connected the relay's page is one plain section, a problem is one box with details to copy, and it turns off and on", async ({
  page,
  context,
}) => {
  const first = await management(page);
  await expect(
    page.getByRole("heading", { name: "Do you want an Omnesis account?" }),
  ).toBeVisible();
  await expect(page.locator(".relay-lede")).toContainText("None of your data goes to Omnesis");
  await expect(page.locator(".relay-lede")).toContainText(
    "It's optional: skip it and set it up any time from Settings, Connectivity.",
  );
  // Two buttons and nothing to fill in: a self-hosted relay is set up from the environment or the CLI.
  await expect(page.locator(".relay-view").locator("details, form, input")).toHaveCount(0);
  await expect(page.locator(".relay-view").first()).not.toContainText("terms of service");
  await expect(page.locator(".relay-view").first()).not.toContainText("in preview");
  await expect(page.locator("body")).not.toContainText("relay.omnesis.app");
  expect(first.calls).toEqual([]);
  // Opening the page asked the gateway to read the account once.
  await expect.poll(() => first.refreshes()).toBe(1);
  await page.unroute("**/admin/cloud-relay**");
  await page.setViewportSize({ width: 1280, height: 900 });
  const relay = await management(
    page,
    { configured: false },
    {
      ...CONNECTED,
      gatewayId: "00000000-0000-4000-8000-000000000001",
      publicOrigin: "https://g-fictional.relay.example.test",
      publicMcp: { ready: true, url: "https://g-fictional.relay.example.test/mcp" },
      config: {
        relayUrl: "https://relay.example.test",
        termsAccepted: true,
        invitationRequired: false,
      },
      account: ACCOUNT,
      deviceEnrollment: {
        policy: "automatic",
        trustedSignIns: [{ type: "passkey", id: "fictional-credential", addedAt: 1 }],
        // Set up: the passkey is confirmed here, so the page shows its ordinary headline
        // rather than the setup checklist.
        confirmedSignIns: [
          { type: "passkey", id: "fictional-credential", at: 1, via: "gateway-origin" },
        ],
      },
    },
    "relay",
  );
  const view = page.locator(".relay-view");
  await expect(
    page.getByRole("heading", { name: "Connected as g-fictional.relay.example.test" }),
  ).toBeVisible();
  await expect(view.getByRole("heading", { level: 3 })).toHaveText(["Remote access"]);
  await expect(page.getByText("https://g-fictional.relay.example.test/mcp")).toBeVisible();
  // A ready address needs no hint under it.
  await expect(view.locator(".relay-address + .relay-hint")).toHaveCount(0);
  // The page is not a debugging record: that is `omnesis cloud status`.
  for (const gone of [
    "Connection details",
    "Sign-in methods",
    "certificate",
    "Gateway ID",
    "Recovery receipt",
  ])
    await expect(view).not.toContainText(gone);
  await expect(view.locator(".relay-problems")).toHaveCount(0);
  // The two empty names are the icon buttons that copy the portal link and the address.
  await expect(view.getByRole("button")).toHaveText(["", "", "Turn off"]);
  // The portal at the public address is offered as a link that opens it.
  const portal = view.locator(".relay-portal a");
  await expect(portal).toHaveAttribute("href", /^https:\/\/[^/]+\/portal\/$/);
  await expect(view).toContainText(
    "Your portal is now reachable at this link from anywhere, not only at home.",
  );
  await page.screenshot({ path: "/tmp/omnesis-relay-connected-desktop.png", fullPage: true });

  // Turn off explains itself to a pointer (title), a screen reader (description) and a keyboard (shown on focus).
  const turnOff = page.getByRole("button", { name: "Turn off", exact: true });
  await expect(turnOff).toHaveAttribute("title", TURN_OFF_TIP);
  await expect(turnOff).toHaveAccessibleDescription(TURN_OFF_TIP);
  await expect(page.getByRole("tooltip")).toBeHidden();
  await turnOff.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(turnOff).toBeFocused();
  await expect(page.getByRole("tooltip")).toBeVisible();
  await expect(page.getByRole("tooltip")).toHaveText(TURN_OFF_TIP);
  await page.keyboard.press("Shift+Tab");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "/tmp/omnesis-relay-connected-mobile.png", fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  // The address is still being checked: a calm line, not an error.
  relay.set({
    publicMcp: { ready: false, url: "https://g-fictional.relay.example.test/mcp" },
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Remote access isn't ready" })).toBeVisible();
  await expect(view).not.toContainText("Your devices can reach this gateway from anywhere");
  await expect(view.locator(".relay-dot-warning")).toBeVisible();
  await expect(
    page.getByText(
      "Checking that this address answers. This takes up to a minute after the gateway connects.",
    ),
  ).toBeVisible();
  await expect(view.locator(".relay-problems")).toHaveCount(0);

  // Something is wrong: one box, plain sentences, details to copy.
  relay.set({
    certificate: {
      state: "valid",
      expiresAt: "2029-01-01T00:00:00Z",
      lastError: "certificate-renewal-failed",
    },
    publicMcp: {
      ready: false,
      url: "https://g-fictional.relay.example.test/mcp",
      lastError: "public-endpoint-unreachable",
    },
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.reload();
  const problems = view.locator(".relay-problems");
  await expect(problems).toHaveCount(1);
  await expect(problems.getByRole("alert")).toHaveText([
    "The certificate for this gateway's address could not be renewed. The gateway tries again by itself.",
    "This gateway's address does not answer from outside your home network. Check that this gateway is online. It checks again by itself.",
  ]);
  await expect(problems).toContainText("omnesis cloud status");
  await expect(page.getByText("This address does not answer right now.")).toBeVisible();
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await problems.getByRole("button", { name: "Copy details", exact: true }).click();
  await expect(problems.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  for (const line of [
    "Omnesis account details",
    "Page state: connected",
    "Error codes: certificate-renewal-failed (certificate), public-endpoint-unreachable (address)",
    "Remote access: on",
    "Address: https://g-fictional.relay.example.test/mcp (not answering)",
    "Registration: enrolled, gateway ID 00000000-0000-4000-8000-000000000001",
    "Tunnel: online, last connected 2028-01-01T00:00:00.000Z",
    "Public certificate: valid, expires 2029-01-01T00:00:00.000Z, last renewed not recorded",
    "Home certificate: self-signed, valid, expires 2029-01-01T00:00:00.000Z",
    "Account: linked",
    "New devices: automatic, 1 confirmed sign-ins, 1 on record",
  ])
    expect(copied.split(/\r?\n/)).toContain(line);
  expect(copied).toMatch(/\nGateway version: \d+\.\d+\.\d+/);
  expect(copied).not.toContain("fictional-credential");
  await page.screenshot({ path: "/tmp/omnesis-relay-problem-desktop.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "/tmp/omnesis-relay-problem-mobile.png", fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  // Off: the headline turns it back on; the account stays on its own page.
  await page.getByRole("button", { name: "Turn off", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Remote access is off" })).toBeVisible();
  const turnOn = page.getByRole("button", { name: "Turn on", exact: true });
  await expect(turnOn).toHaveCount(1);
  await expect(turnOn).toBeEnabled();
  await expect(turnOn).toHaveAttribute("title", TURN_ON_TIP);
  await expect(turnOn).toHaveAccessibleDescription(TURN_ON_TIP);
  await page.screenshot({ path: "/tmp/omnesis-relay-off-mobile.png", fullPage: true });
  await turnOn.click();
  await expect(
    page.getByRole("heading", { name: "Connected as g-fictional.relay.example.test" }),
  ).toBeVisible();
  expect(relay.calls.map((x) => x.operation)).toEqual(["disable", "enable"]);
});

test("an unavailable installation service disables setup without offering a relay URL override", async ({
  page,
}) => {
  const { calls } = await management(page, { configured: false }, { serviceConfigured: false });
  await expect(
    page.getByRole("heading", { name: "Omnesis accounts aren't available here" }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "This installation is not set up for Omnesis accounts. Direct connections and QR pairing keep working.",
    ),
  ).toBeVisible();
  for (const name of ["Connect", "Create an account", "I already have one"])
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
  await expect(page.locator(".relay-view").locator("details, form, input")).toHaveCount(0);
  expect(calls).toEqual([]);
});

test("portal keeps setup actionable after errors and does not render server secrets", async ({
  page,
}) => {
  const { calls } = await management(page);
  await page.route("**/admin/cloud-relay/connect", (route) =>
    route.fulfill({ status: 503, json: { error: "private-key-secret /private/path" } }),
  );
  await page.getByRole("button", { name: "Create an account", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Couldn't load or update your Omnesis account settings. Check the connection and try again.",
  );
  await expect(page.getByText("private-key-secret", { exact: false })).toHaveCount(0);
  for (const name of ["Create an account", "I already have one"])
    await expect(page.getByRole("button", { name, exact: true })).toBeEnabled();
  expect(calls).toEqual([]);
});

test("creating an account and using one are two explicit choices, and each tells the gateway which", async ({
  page,
}) => {
  const { calls } = await management(page);
  // A relay that is not invite-only adds nothing to the two choices.
  await expect(page.locator(".relay-private-badge, .relay-invite-field")).toHaveCount(0);
  // One "Connect" that might create an account as a side effect is gone.
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0);
  const create = page.getByRole("button", { name: "Create an account", exact: true });
  const existing = page.getByRole("button", { name: "I already have one", exact: true });
  await create.click();
  await expect
    .poll(() => calls)
    .toEqual([{ operation: "connect", body: { termsAccepted: true, intent: "create" } }]);
  await expect(existing).toBeEnabled();
  await existing.click();
  await expect
    .poll(() => calls.at(-1))
    .toEqual({ operation: "connect", body: { termsAccepted: true, intent: "existing" } });
  expect(calls).toHaveLength(2);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(create).toBeVisible();
  await expect(existing).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    path: test.info().outputPath("account-choices-mobile.png"),
    fullPage: true,
  });
});

test("an invite-only relay says the account is private, and creating one waits for a whole invite link", async ({
  page,
}) => {
  const { calls } = await management(page, { configured: false }, { signup: { inviteOnly: true } });
  const notice = page.locator(".relay-hero .relay-lede");
  await expect(notice).toContainText(
    "Omnesis accounts are private and invite-only for now: creating one needs an invite link.",
  );
  await expect(page.locator(".relay-private-badge")).toHaveText("Private · invite only");
  const field = page.getByLabel("Invite link", { exact: true });
  const create = page.getByRole("button", { name: "Create an account", exact: true });
  const existing = page.getByRole("button", { name: "I already have one", exact: true });
  await expect(create).toBeDisabled();
  await expect(existing).toBeEnabled();
  // The notice sits above the choices.
  const noticeBox = (await notice.boundingBox())!;
  expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual((await create.boundingBox())!.y);
  // Part of a link is named as such and still creates nothing.
  await field.fill("https://relay.example.test/invite#aGVhZGVy.Y2xhaW1z");
  await expect(page.locator(".relay-invite-field")).toContainText(
    "That isn't a whole invite link. Copy all of it, including the part after #.",
  );
  await expect(create).toBeDisabled();
  const token = `aGVhZGVy.Y2xhaW1z.${"s".repeat(86)}`;
  await field.fill(`https://relay.example.test/invite#${token}`);
  await expect(create).toBeEnabled();
  await page.screenshot({
    path: test.info().outputPath("account-invite-only.png"),
    fullPage: true,
  });
  await create.click();
  // Only the token goes to the gateway, never the rest of the link.
  await expect
    .poll(() => calls)
    .toEqual([
      { operation: "connect", body: { termsAccepted: true, intent: "create", invite: token } },
    ]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(field).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({
    path: test.info().outputPath("account-invite-only-mobile.png"),
    fullPage: true,
  });
});

test("Google management navigates only to the real authorization endpoint, then unlinks without changing relay enrollment", async ({
  page,
  baseURL,
}) => {
  const configuration = { configured: true, canLink: true, linkOrigin: baseURL };
  const { calls, setGoogle } = await management(page, configuration, CONNECTED);
  await page.route("https://accounts.google.com/o/oauth2/v2/auth**", async (route) => {
    expect(route.request().headers().authorization).toBeUndefined();
    await route.fulfill({
      contentType: "text/html",
      body: "<main>Isolated Google authorization fixture</main>",
    });
  });
  await page.getByRole("button", { name: "Connect with Google", exact: true }).click();
  await expect(page).toHaveURL("https://accounts.google.com/o/oauth2/v2/auth?state=fictional");
  expect(calls.at(-1)?.operation).toBe("google/link");
  setGoogle({
    configured: true,
    linked: true,
    canLink: true,
    canUnlink: true,
    linkOrigin: baseURL,
  });
  await page.goto("/portal/settings/account");
  await expect(
    page.getByText("This gateway is linked with Google.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Unlink this gateway", exact: true }).click();
  // Nothing happens until the second, explicit press.
  expect(calls.map((x) => x.operation)).toEqual(["google/link"]);
  await page.getByRole("button", { name: "Unlink", exact: true }).click();
  await expect(page.getByRole("button", { name: "Unlink this gateway", exact: true })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "Connect with Google", exact: true }),
  ).toBeVisible();
  expect(calls.map((x) => x.operation)).toEqual(["google/link", "google/unlink"]);
  // The relay is untouched.
  await page.goto("/portal/settings/relay");
  await expect(
    page.getByRole("heading", { name: "Connected as g-fictional.relay.example.test" }),
  ).toBeVisible();
});

const PATH_DEVICES = [
  "Fictional local collector",
  "Fictional relay phone",
  "Fictional reconnecting phone",
  "Fictional direct legacy",
];
async function pathDevices(page: Page) {
  await page.route("**/admin/devices", (route) =>
    route.fulfill({
      json: {
        items: PATH_DEVICES.map((name, index) => ({
          id: `device-${index}`,
          name,
          kind: index === 0 ? "collector" : "android",
          capabilities: {},
          pairedAt: 1,
          lastSeenAt: Date.now(),
          online: index !== 2,
          connectionPath: ["local", "relay", "reconnecting", undefined][index],
        })),
      },
    }),
  );
}

test("device pills distinguish reported local, relay and reconnecting paths while legacy devices retain ordinary presence", async ({
  page,
}) => {
  await stableStatus(page);
  await pathDevices(page);
  await signIn(page);
  await page.goto("/portal/settings/devices");
  await page.getByRole("button", { name: /^Other devices/ }).click();
  for (const [name, label] of PATH_DEVICES.slice(0, 3).map((name, index) => [
    name,
    ["Local", "Remote", "Reconnecting"][index],
  ])) {
    const card = page
      .locator(".devices-card")
      .filter({ has: page.getByText(name, { exact: true }) });
    await expect(card.locator(".device-connection-pill")).toHaveText(label!);
  }
  await expect(
    page
      .locator(".devices-card")
      .filter({ has: page.getByText(PATH_DEVICES[3]!, { exact: true }) })
      .locator(".device-connection-pill"),
  ).toHaveCount(0);
  await page.screenshot({
    path: "/tmp/omnesis-device-connection-pills-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await page.screenshot({
    path: "/tmp/omnesis-device-connection-pills-mobile.png",
    fullPage: true,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("the account row offers the account page and a disconnect that asks first, says what happens and avoids conflicting Google actions", async ({
  page,
}) => {
  const relay = await management(
    page,
    { configured: true, linked: true, canLink: true, canUnlink: true },
    {
      ...CONNECTED,
      publicMcp: { ready: true, url: "https://gateway.example.test/mcp" },
      config: {
        relayUrl: "https://relay.example.test",
        termsAccepted: true,
        invitationRequired: false,
      },
      account: ACCOUNT,
    },
  );
  await expect(
    page.getByText("This gateway is linked to your Omnesis account.", { exact: true }),
  ).toBeVisible();
  const disconnect = page.getByRole("button", { name: "Unlink this gateway", exact: true });
  await expect(disconnect).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Connect with Google", exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByText("This gateway is linked with Google.")).toHaveCount(0);
  // One button to the account page replaces the old sign-in methods row.
  const manage = page.getByRole("link", { name: "Manage your account", exact: true });
  await expect(manage).toHaveAttribute("href", "https://relay.example.test/_relay/account");
  await expect(manage).toHaveAttribute("target", "_blank");
  await expect(page.getByText("Sign-in methods")).toHaveCount(0);
  await expect(page.getByText("https://relay.example.test", { exact: true })).toHaveCount(0);
  await page.screenshot({
    path: test.info().outputPath("gateway-account-desktop.png"),
    fullPage: true,
  });

  let dialogs = 0;
  page.on("dialog", () => dialogs++);
  await disconnect.click();
  const confirm = page.getByRole("group", {
    name: "Unlink this gateway from your Omnesis account?",
  });
  await expect(confirm).toContainText(
    "This gateway leaves your Omnesis account. It can no longer be reached from outside your home network, and devices can no longer join by signing in. Devices already paired keep working on your home network.",
  );
  expect(relay.calls).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: "/tmp/omnesis-relay-disconnect-confirm-mobile.png",
    fullPage: true,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(confirm).toHaveCount(0);
  expect(relay.calls).toEqual([]);
  await disconnect.click();
  await confirm.getByRole("button", { name: "Unlink", exact: true }).click();
  await expect(
    page.getByText("This gateway is not linked to an Omnesis account.", { exact: true }),
  ).toBeVisible();
  expect(relay.calls.map((x) => x.operation)).toEqual(["account/unlink"]);
  expect(dialogs).toBe(0);
  // Leaving the account leaves remote access as it was.
  await page.goto("/portal/settings/relay");
  await expect(
    page.getByRole("heading", { name: "Connected as g-fictional.relay.example.test" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn off", exact: true })).toBeEnabled();
});

test("a freshly linked gateway shows its account at once, and Connectivity's answer for new devices starts on automatic with Ask me first one click away", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  // What a gateway reports right after linking: no stored choice, so the policy is automatic.
  const relay = await management(
    page,
    { configured: false },
    {
      ...CONNECTED,
      publicMcp: { ready: true, url: "https://gateway.example.test/mcp" },
      config: {
        relayUrl: "https://relay.example.test",
        termsAccepted: true,
        invitationRequired: false,
      },
      account: {
        activated: true,
        configured: true,
        linked: true,
        canLink: false,
        canUnlink: true,
        pendingUnlink: false,
      },
      deviceEnrollment: {
        policy: "automatic",
        // The gateway's own address, where its last setup step uses the passkey.
        confirmOrigin: "https://g-fictional.relay.example.test",
        trustedSignIns: [
          {
            type: "passkey",
            id: "fictional-credential",
            addedAt: Date.UTC(2028, 0, 3),
            source: "link-page",
          },
          {
            type: "passkey",
            id: "fictional-added-credential",
            addedAt: Date.UTC(2028, 0, 5),
            source: "endorsed",
          },
        ],
      },
    },
  );
  // Nothing is confirmed yet, so the setup checklist leads; the settings are all there below it,
  // with no first step standing in front of them.
  await expect(page.getByRole("heading", { name: "Finish setting up", exact: true })).toBeVisible();
  await expect(
    page.getByText("This gateway is linked to your Omnesis account.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toHaveCount(0);
  // The account page sits under Connectivity, with the way back to it; its sections are the
  // account's own, and what new devices may do is answered once, on Connectivity.
  await expect(page.locator(".config-tab.active")).toHaveText("Connectivity");
  await expect(page.getByRole("button", { name: "← Connectivity", exact: true })).toBeVisible();
  await expect(page.locator(".relay-view").getByRole("heading", { level: 3 })).toHaveText([
    "Account",
    "Sign-ins on your account",
  ]);
  await expect(page.getByRole("radiogroup")).toHaveCount(0);
  // The sign-ins on record are listed with where each came from and whether the owner confirmed
  // it here; they are managed on the account page, so there is nothing to remove here.
  await expect(page.locator(".relay-sign-in")).toHaveCount(2);
  await expect(page.locator(".relay-sign-in").first()).toContainText(
    "Waiting for you to use it once on this gateway · Used to connect this gateway",
  );
  await expect(page.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
  expect(relay.calls).toEqual([]);
  await page.screenshot({
    path: test.info().outputPath("new-devices-default-desktop.png"),
    fullPage: true,
  });

  // On Connectivity the one answer for new devices follows the account's saved policy.
  await page.getByRole("button", { name: "← Connectivity", exact: true }).click();
  const automatic = page.getByRole("radio", { name: /^My devices join automatically/ });
  const ask = page.getByRole("radio", { name: /^Ask me first/ });
  await expect(automatic).toBeChecked();
  await expect(ask).not.toBeChecked();
  // Each settles once the save returns.
  await ask.click();
  await expect(ask).toBeChecked();
  await expect(automatic).not.toBeChecked();
  expect(relay.calls).toEqual([{ operation: "new-devices", body: { policy: "ask" } }]);
  await automatic.click();
  await expect(automatic).toBeChecked();
  expect(relay.calls.at(-1)).toEqual({ operation: "new-devices", body: { policy: "automatic" } });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: test.info().outputPath("new-devices-default-mobile.png"),
    fullPage: true,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("once set up, each passkey reads by its name, and one not used here yet offers Use it now, which opens the gateway's own address", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const own = "https://g-fictional.relay.example.test";
  const created = Date.UTC(2028, 0, 21, 12) / 1000;
  const named = (id: string, label: string) => ({ id, label, createdAt: created });
  await management(
    page,
    { configured: false },
    {
      ...CONNECTED,
      publicMcp: { ready: true, url: `${own}/mcp` },
      config: {
        relayUrl: "https://relay.example.test",
        termsAccepted: true,
        invitationRequired: false,
      },
      account: ACCOUNT,
      deviceEnrollment: {
        policy: "automatic",
        confirmationNeeded: false,
        confirmOrigin: own,
        trustedSignIns: [
          {
            type: "passkey",
            ...named("fictional-credential", "Passkey on Mac"),
            addedAt: Date.UTC(2028, 0, 21) / 1000,
            source: "link-page",
            confirmed: true,
          },
          {
            type: "passkey",
            ...named("fictional-added-credential", "MacBook Chrome"),
            addedAt: Date.UTC(2028, 0, 22) / 1000,
            source: "endorsed",
            confirmed: false,
          },
        ],
        confirmedSignIns: [
          {
            type: "passkey",
            ...named("fictional-credential", "Passkey on Mac"),
            at: Date.UTC(2028, 0, 21) / 1000,
            via: "gateway-origin",
          },
        ],
      },
    },
  );
  const rows = page.locator(".relay-sign-in");
  await expect(
    page.getByRole("heading", { name: "Sign-ins on your account", exact: true }),
  ).toBeVisible();
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("Passkey on Mac · added");
  await expect(rows.nth(0)).toContainText(
    "Confirmed on this gateway · Used to connect this gateway",
  );
  await expect(rows.nth(1)).toContainText("Passkey “MacBook Chrome” · added");
  await expect(rows.nth(1)).toContainText("Waiting for you to use it once on this gateway");
  const useNow = rows.nth(1).getByRole("button", { name: "Use it now", exact: true });
  await expect(useNow).toBeVisible();
  await expect(rows.nth(0).getByRole("button")).toHaveCount(0);
  await page.screenshot({
    path: test.info().outputPath("sign-ins-use-it-now-desktop.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: test.info().outputPath("sign-ins-use-it-now-mobile.png"),
    fullPage: true,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // From this address it asks the gateway for a signed-in link to its own page, as setup does,
  // and opens it with the passkey prompt to start there.
  const handoff: unknown[] = [];
  await page.route("**/portal/api/handoff", async (route) => {
    handoff.push(route.request().postDataJSON());
    await route.fulfill({
      json: { url: `${own}/portal/#portal-handoff=${"a".repeat(43)}&next=confirm-passkey` },
    });
  });
  await page.route(`${own}/**`, (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>The gateway's own page</p>" }),
  );
  await useNow.click();
  await page.waitForURL(`${own}/portal/#portal-handoff=*`);
  expect(handoff).toEqual([{ next: "confirm-passkey" }]);
});
