// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { serializeCredentialsSpec, type ProviderCredentialsSpec } from "./credentials.js";
import { stepBody, stepChoice } from "./credentials-tokens.js";
import {
  chooseReturn,
  isRegistrableOrigin,
  presentReturnAddresses,
  registrableDomain,
  RETURN_ADDRESSES_FIELD,
  type ReturnOptions,
} from "./return-addresses.js";

const LOCALHOST = "http://localhost:3000/oauth2callback";
const PAGE = "https://signin.omnesis.app/return";
const HOME = "https://omnesis.example.com";
const RELAY = "https://gw-fictional.relay.example.net";
const HOME_RETURN = `${HOME}/oauth/callback`;
const RELAY_RETURN = `${RELAY}/oauth/callback`;

function spec(takes: "list" | "domain"): ProviderCredentialsSpec {
  return {
    fileKey: "files",
    required: true,
    fields: [{ name: "client_id", label: "Client ID" }],
    returnAddresses: { localhost: LOCALHOST, takes },
    wizard: {
      intro: "x",
      why: "y",
      estMinutes: 1,
      steps: [
        {
          kind: "instruction",
          title: "Register",
          body: "Leave the address list empty.",
          template:
            takes === "list"
              ? "Add:\n{returnAddresses}\nDomains: {returnDomains}."
              : "Enter `{returnDomain}`.",
          ...(takes === "domain" ? { choose: RETURN_ADDRESSES_FIELD } : {}),
        },
        { kind: "instruction", title: "Copy", body: "Copy the ID." },
      ],
    },
  };
}

describe("the addresses to register", () => {
  test.each(["list", "domain"] as const)(
    "a collector's own text names none, with nothing to save (%s)",
    (takes) => {
      const serialized = serializeCredentialsSpec(spec(takes));
      expect(serialized.wizard.steps[0]!.body).toBe("Leave the address list empty.");
      expect(serialized.fields.map(({ name }) => name)).toEqual(["client_id"]);
    },
  );

  test.each(["list", "domain"] as const)(
    "an install that offers no list shows none (%s)",
    (takes) => {
      const { returnAddresses: _none, ...plain } = spec(takes);
      const { template: _template, choose: _choose, ...step } = plain.wizard.steps[0]!;
      expect(presentReturnAddresses(serializeCredentialsSpec(spec(takes)), null)).toEqual(
        serializeCredentialsSpec({
          ...plain,
          wizard: { ...plain.wizard, steps: [step, plain.wizard.steps[1]!] },
        }),
      );
    },
  );

  test("a gateway with no address of its own names localhost and the sign-in page", () => {
    const shown = presentReturnAddresses(serializeCredentialsSpec(spec("list")), []);
    expect(shown.wizard.steps[0]!.body).toBe(
      `Add:\n\`${LOCALHOST}\`\n\`${PAGE}\`\nDomains: \`omnesis.app\`.`,
    );
    expect(shown.fields.at(-1)).toMatchObject({
      name: RETURN_ADDRESSES_FIELD,
      hidden: true,
      required: false,
      default: `${LOCALHOST} ${PAGE}`,
    });
  });

  test("the gateway adds its own, each once, and drops the templates", () => {
    const shown = presentReturnAddresses(serializeCredentialsSpec(spec("list")), [
      HOME,
      RELAY,
      HOME,
      "https://192.0.2.10:7600",
      "https://studio.local:7600",
      "http://omnesis.example.org",
    ]);
    expect(shown.wizard.steps[0]).not.toHaveProperty("template");
    expect(shown.wizard.steps[0]!.body).toBe(
      `Add:\n\`${LOCALHOST}\`\n\`${HOME_RETURN}\`\n\`${RELAY_RETURN}\`\n\`${PAGE}\`\n` +
        "Domains: `example.com`, `example.net` and `omnesis.app`.",
    );
    const added = shown.fields.filter(({ name }) => name === RETURN_ADDRESSES_FIELD);
    expect(added).toHaveLength(1);
    expect(added[0]!.default).toBe([LOCALHOST, HOME_RETURN, RELAY_RETURN, PAGE].join(" "));
  });

  test("a provider that takes one domain is offered a choice, the gateway's own first", () => {
    const shown = presentReturnAddresses(serializeCredentialsSpec(spec("domain")), [HOME, RELAY]);
    const step = shown.wizard.steps[0]!;
    expect(step.body).toBe("Enter `omnesis.example.com`.");
    const choice = stepChoice(step, shown.fields);
    expect(choice?.default).toBe("omnesis.example.com");
    expect(choice?.options.map(({ value }) => value)).toEqual([
      "omnesis.example.com",
      "gw-fictional.relay.example.net",
      "signin.omnesis.app",
      "localhost",
    ]);
    expect(stepBody(step, shown.fields, { [RETURN_ADDRESSES_FIELD]: "localhost" })).toBe(
      "Enter `localhost`.",
    );
    expect(stepChoice(shown.wizard.steps[1]!, shown.fields)).toBeUndefined();
  });

  test("without a usable gateway address the page is suggested", () => {
    const shown = presentReturnAddresses(serializeCredentialsSpec(spec("domain")), []);
    expect(shown.wizard.steps[0]!.body).toBe("Enter `signin.omnesis.app`.");
  });

  test("a provider that registers no address keeps its steps", () => {
    const { returnAddresses: _none, ...plain } = spec("list");
    const serialized = serializeCredentialsSpec(plain);
    expect(presentReturnAddresses(serialized, [HOME])).toBe(serialized);
    expect(presentReturnAddresses(serialized, null)).toBe(serialized);
    expect(serialized.fields.map(({ name }) => name)).toEqual(["client_id"]);
  });

  test.each([
    ["https://omnesis.example.com", true],
    ["https://omnesis.example.com:8443", true],
    ["http://omnesis.example.com", false],
    ["https://omnesis.example.com/path", false],
    ["https://192.0.2.10", false],
    ["https://[2001:db8::1]", false],
    ["https://studio", false],
    ["https://studio.local", false],
    ["not an address", false],
  ])("registrable %s: %s", (origin, expected) => {
    expect(isRegistrableOrigin(origin)).toBe(expected);
  });

  test.each([
    ["omnesis.example.com", "example.com"],
    ["omnesis.example.co.uk", "example.co.uk"],
    ["studio.example-net.ts.net", "example-net.ts.net"],
  ])("the domain of %s is %s", (host, domain) => {
    expect(registrableDomain(host)).toBe(domain);
  });
});

describe("the way a sign-in comes back", () => {
  const registered = [LOCALHOST, HOME_RETURN, RELAY_RETURN, PAGE].join(" ");
  const options = (over: Partial<ReturnOptions>): ReturnOptions => ({
    localhost: "paste",
    page: true,
    gateways: [HOME, RELAY],
    skip: [],
    ...over,
  });
  /** Every way in turn, as a user meets them by turning each one down. */
  function inTurn(list: string, over: Partial<ReturnOptions>, passedOver = ""): string[] {
    const names: string[] = [];
    for (let skip: string[] | undefined = []; skip;) {
      const choice = chooseReturn(list, passedOver, options({ ...over, skip }));
      const { returnTo } = choice;
      names.push(
        returnTo.via === "gateway"
          ? returnTo.redirectUri
          : returnTo.via === "page"
            ? returnTo.page
            : "localhost",
      );
      skip = choice.otherWay;
    }
    return names;
  }

  test("a client that catches localhost starts there", () => {
    expect(inTurn(registered, { localhost: "caught" })).toEqual([
      "localhost",
      HOME_RETURN,
      RELAY_RETURN,
      PAGE,
    ]);
  });

  test("a browser elsewhere uses the gateway, then the page, then a paste", () => {
    expect(inTurn(registered, {})).toEqual([HOME_RETURN, RELAY_RETURN, PAGE, "localhost"]);
  });

  test("on the collector's own computer localhost comes before the page", () => {
    expect(inTurn(registered, { localhost: "here" })).toEqual([
      HOME_RETURN,
      RELAY_RETURN,
      "localhost",
      PAGE,
    ]);
  });

  test("a way passed over before goes last among the gateway's and the page", () => {
    expect(inTurn(registered, {}, HOME_RETURN)).toEqual([
      RELAY_RETURN,
      PAGE,
      HOME_RETURN,
      "localhost",
    ]);
    expect(inTurn(registered, { localhost: "caught" }, RELAY_RETURN)).toEqual([
      "localhost",
      HOME_RETURN,
      PAGE,
      RELAY_RETURN,
    ]);
  });

  test("an address that is not registered is never used", () => {
    expect(inTurn(`${LOCALHOST} ${PAGE}`, {})).toEqual([PAGE, "localhost"]);
    expect(inTurn(`${LOCALHOST} https://old.example.com/oauth/callback`, {})).toEqual([
      "localhost",
    ]);
  });

  test("a client that cannot open the page is never sent there", () => {
    expect(inTurn(registered, { page: false, gateways: [] })).toEqual(["localhost"]);
  });

  test("one registered domain allows its address and localhost", () => {
    expect(inTurn("omnesis.example.com", {})).toEqual([HOME_RETURN, "localhost"]);
    expect(inTurn("signin.omnesis.app", {})).toEqual([PAGE, "localhost"]);
    expect(inTurn("localhost", {})).toEqual(["localhost"]);
  });

  test("turning every way down ends on the last one, with none left to offer", () => {
    const skip = [HOME_RETURN, RELAY_RETURN, PAGE, "localhost"];
    expect(chooseReturn(registered, "", options({ skip }))).toEqual({
      returnTo: { via: "loopback" },
    });
  });
});
