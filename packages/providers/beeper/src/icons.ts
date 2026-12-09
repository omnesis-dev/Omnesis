// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

import type { SourceIcon } from "@omnesis/source-sdk";

/**
 * A generic glyph drawn for Omnesis (three stacked speech bubbles, for several
 * networks in one inbox) rather than Beeper's mark. It is the source type's
 * icon, and the icon of any network `networkIcon` does not recognize. No brand
 * asset is bundled: a recognized network's mark is hot-linked. See
 * `TRADEMARKS.md`.
 */
export const beeperIcon: SourceIcon = {
  sfSymbol: "bubble.left.and.text.bubble.right.fill",
  color: "#4A3FD6",
  bgColor: "#ECEBFC",
  imageDataUri:
    "data:image/svg+xml;base64," +
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#4A3FD6"/><path fill="#A9A3F0" d="M30 10h18a6 6 0 0 1 6 6v9a6 6 0 0 1-6 6h-1v5l-6-5H30a6 6 0 0 1-6-6v-9a6 6 0 0 1 6-6z"/><path fill="#FFFFFF" d="M14 24h24a6 6 0 0 1 6 6v12a6 6 0 0 1-6 6H26l-8 7v-7h-4a6 6 0 0 1-6-6V30a6 6 0 0 1 6-6z"/><path fill="#4A3FD6" d="M16 32h20v3H16zm0 6h13v3H16z"/></svg>',
    ).toString("base64"),
};

/** Google's public favicon service: the network's own mark, fetched by the gateway. */
function faviconUrl(domain: string): string {
  return `https://www.google.com/s2/favicons?domain=${domain}&sz=128`;
}

/** Google's hosted product icons, larger than the favicon service returns for them. */
function googleProductUrl(product: string): string {
  return `https://www.gstatic.com/images/branding/product/2x/${product}_48dp.png`;
}

interface NetworkBrand {
  /** Hosted icon showing the network's own mark. */
  url: string;
  /** Brand accent (hex). */
  color: string;
  /** Dark-mode background wash (hex). */
  bgColor: string;
}

const instagram: NetworkBrand = {
  url: faviconUrl("instagram.com"),
  color: "#E1306C",
  bgColor: "#2E1520",
};
const facebook: NetworkBrand = {
  url: faviconUrl("facebook.com"),
  color: "#0866FF",
  bgColor: "#111D33",
};
const x: NetworkBrand = { url: faviconUrl("x.com"), color: "#000000", bgColor: "#26262A" };
const slack: NetworkBrand = { url: faviconUrl("slack.com"), color: "#4A154B", bgColor: "#24142A" };
const whatsapp: NetworkBrand = {
  url: "https://static.whatsapp.net/rsrc.php/y1/r/FJbTMJqMap7.svg",
  color: "#25D366",
  bgColor: "#12261A",
};
const discord: NetworkBrand = {
  url: faviconUrl("discord.com"),
  color: "#5865F2",
  bgColor: "#191B33",
};
const bluesky: NetworkBrand = { url: faviconUrl("bsky.app"), color: "#1185FE", bgColor: "#0F1E2E" };
const googleMessages: NetworkBrand = {
  url: googleProductUrl("messages"),
  color: "#1A73E8",
  bgColor: "#111C2C",
};
const googleChat: NetworkBrand = {
  url: googleProductUrl("chat_2020q4"),
  color: "#00AC47",
  bgColor: "#10241A",
};
const googleVoice: NetworkBrand = {
  url: googleProductUrl("voice_2020q4"),
  color: "#00AC47",
  bgColor: "#10241A",
};

const line: NetworkBrand = { url: faviconUrl("line.me"), color: "#06C755", bgColor: "#0F2618" };
const tumblr: NetworkBrand = {
  url: faviconUrl("tumblr.com"),
  color: "#001935",
  bgColor: "#0E1726",
};
const viber: NetworkBrand = { url: faviconUrl("viber.com"), color: "#7360F2", bgColor: "#1C1833" };
const snapchat: NetworkBrand = {
  url: faviconUrl("snapchat.com"),
  color: "#FFFC00",
  bgColor: "#2A2A10",
};
const groupme: NetworkBrand = {
  url: faviconUrl("web.groupme.com"),
  color: "#00AFF0",
  bgColor: "#0E2330",
};
const wechat: NetworkBrand = {
  url: faviconUrl("wechat.com"),
  color: "#07C160",
  bgColor: "#10261A",
};
const reddit: NetworkBrand = {
  url: faviconUrl("reddit.com"),
  color: "#FF4500",
  bgColor: "#2E1A12",
};
const threads: NetworkBrand = {
  url: faviconUrl("threads.com"),
  color: "#000000",
  bgColor: "#26262A",
};
const chatgpt: NetworkBrand = {
  url: faviconUrl("chatgpt.com"),
  color: "#10A37F",
  bgColor: "#10261F",
};
const claude: NetworkBrand = { url: faviconUrl("claude.ai"), color: "#D97757", bgColor: "#2E1C16" };
const grok: NetworkBrand = { url: faviconUrl("grok.com"), color: "#000000", bgColor: "#26262A" };

/**
 * The networks whose own mark a Beeper source shows, keyed by a normalized
 * bridge type or network name (lowercase letters and digits). Beeper's Go
 * bridges carry a `go` suffix (`instagramgo`), which `brandFor` strips.
 *
 * Each URL was checked to return that network's mark at a size the gateway's
 * normalizer renders cleanly. Some networks are absent on purpose. Signal's
 * hosted marks are white on transparent and vanish on a light background.
 * Telegram's terms forbid its logo in third-party apps, the LinkedIn messages
 * source already avoids LinkedIn's mark, and Apple's guidelines forbid its app
 * icons in other software, so iMessage keeps the glyph as Apple Messages does;
 * these follow the native sources' choices in `TRADEMARKS.md`. KakaoTalk has no
 * hosted mark of its own (Kakao's favicon is the company's), and Muse's
 * publisher is not identified. A network not listed here, Beeper's own chats
 * among them, keeps `beeperIcon`.
 */
const NETWORKS: Readonly<Record<string, NetworkBrand>> = {
  instagram,
  facebook,
  messenger: facebook,
  facebookmessenger: facebook,
  twitter: x,
  x,
  slack,
  whatsapp,
  discord,
  bluesky,
  gmessages: googleMessages,
  googlemessages: googleMessages,
  googlechat: googleChat,
  gvoice: googleVoice,
  googlevoice: googleVoice,
  line,
  tumblr,
  viber,
  snapchat,
  groupme,
  wechat,
  reddit,
  threads,
  chatgpt,
  chatgptdots: chatgpt,
  claude,
  claudeduet: claude,
  grok,
  grokbot: grok,
};

function brandFor(raw: string | undefined): NetworkBrand | undefined {
  const key = (raw ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  for (const candidate of [key, key.replace(/go$/, "")]) {
    if (candidate && Object.hasOwn(NETWORKS, candidate)) return NETWORKS[candidate];
  }
  return undefined;
}

/**
 * The icon for one network connected in Beeper: that network's own mark when
 * it is recognized, Beeper's glyph otherwise. Each candidate is tried in
 * order, so callers pass the most reliable first: the bridge type, then the
 * network's display name.
 */
export function networkIcon(...candidates: (string | undefined)[]): SourceIcon {
  for (const candidate of candidates) {
    const brand = brandFor(candidate);
    if (brand) {
      return {
        sfSymbol: beeperIcon.sfSymbol,
        color: brand.color,
        bgColor: brand.bgColor,
        url: brand.url,
      };
    }
  }
  return beeperIcon;
}

/** Normalized keys of the networks with their own icon. Test/introspection only. */
export const KNOWN_NETWORK_KEYS: readonly string[] = Object.keys(NETWORKS);
