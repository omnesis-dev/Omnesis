// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { defineStructuredSource, type SyncCursor } from "@omnesis/source-sdk";
import { allSchemas } from "./schemas.js";
import { webIcon } from "./icon.js";

/**
 * Web Pages is a push-based source populated by the browser extension.
 * `create()` is an inert stub present only to satisfy the structured-source
 * contract — the collector never invokes it for a push source.
 *
 * `gatewayHosted: true`: because no collector ever syncs `web`, the **gateway**
 * owns this descriptor — it advertises it (in `/admin/source-descriptors`) and
 * seeds its display identity (icon/label/colors) directly, so the source renders
 * as a single "Web Pages" tile across clients even with no collector connected.
 * Collectors still carry this package in their registry but deliberately exclude
 * `gatewayHosted` descriptors from what they advertise. See
 * `SourceDescriptor.gatewayHosted`.
 *
 * `urlHub: true`: the web-page entity is the graph hub — a dense bag of
 * referential URLs with no structural story — so the gateway skips `url`-typed
 * edges through these documents during subgraph walks.
 *
 * `urlTargetRole: "fallback"`: a captured page is retained, but when a
 * dedicated source later contributes a document with the same canonical URL,
 * inbound URL links prefer that structured document and the capture connects
 * to it through `same-resource`.
 *
 * Not experimental: the source is inert until an extension pairs, so it ships
 * registered without surprising an operator. It owns no
 * web domains (`ownedWebDomains` is for sources that already cover a site so the
 * extension skips it — `web` captures the long tail, it covers nothing), so the
 * field is intentionally omitted.
 */
export default defineStructuredSource<SyncCursor>({
  id: "web",
  name: "Web Pages",
  description: "Web pages captured by the Omnesis browser extension",
  provider: { id: "web", name: "Web" },
  permissionRequirements: [],
  authType: "local",
  unitName: "web pages",
  // Headline count = the document (page) total, not the small `page_visits`
  // analytics log. Without this, the generic count heuristic prefers the
  // analytics row count and the source reads as e.g. "19 visits" instead of
  // "1,095 web pages" (#40). Read generically by the portal/CLI Count column.
  primaryCount: "documents",
  // Hosted by the gateway, not a collector: documents arrive via the browser
  // extension's HTTP push, and no collector ever syncs `web`. So the gateway
  // owns and advertises this descriptor (and seeds
  // its display identity); collectors exclude it from what they advertise even
  // though they still carry this package in their registry. See
  // `SourceDescriptor.gatewayHosted`.
  gatewayHosted: true,
  setupGuide: "browser-extension",
  setupGuideContent: {
    version: 1,
    title: "Install the browser extension",
    paragraphs: [
      "Install Omnesis Browser Capture in Chrome or a compatible browser, then pair it with this library from the extension’s settings. Pages appear in your library after the extension connects.",
    ],
    links: [
      {
        label: "Install browser extension",
        url: "https://chromewebstore.google.com/detail/omnesis-browser-capture/akojepkcdbncipjdonhnnfmjacknplmn",
      },
    ],
    note: "The extension uses its own scoped device credential. It does not receive this app’s administrative access.",
    pairing: { deviceKind: "browser", label: "Already installed? Pair it" },
    translations: {
      it: {
        title: "Installa l’estensione del browser",
        paragraphs: [
          "Installa Omnesis Browser Capture in Chrome o in un browser compatibile, poi abbinala a questa libreria dalle impostazioni dell’estensione. Le pagine compaiono nella tua libreria dopo che l’estensione si è collegata.",
        ],
        linkLabels: ["Installa l’estensione del browser"],
        note: "L’estensione usa una propria credenziale di dispositivo con accesso limitato. Non riceve l’accesso amministrativo di questa app.",
        pairingLabel: "Già installata? Abbinala",
      },
      de: {
        title: "Browsererweiterung installieren",
        paragraphs: [
          "Installieren Sie Omnesis Browser Capture in Chrome oder einem kompatiblen Browser und koppeln Sie die Erweiterung dann in ihren Einstellungen mit dieser Bibliothek. Seiten erscheinen in Ihrer Bibliothek, sobald die Erweiterung verbunden ist.",
        ],
        linkLabels: ["Browsererweiterung installieren"],
        note: "Die Erweiterung verwendet eigene Geräte-Zugangsdaten mit eingeschränktem Zugriff. Sie erhält nicht den Administratorzugriff dieser App.",
        pairingLabel: "Schon installiert? Koppeln",
      },
      es: {
        title: "Instalar la extensión del navegador",
        paragraphs: [
          "Instala Omnesis Browser Capture en Chrome o en un navegador compatible y vincúlala con esta biblioteca desde los ajustes de la extensión. Las páginas aparecen en tu biblioteca cuando la extensión se conecta.",
        ],
        linkLabels: ["Instalar la extensión del navegador"],
        note: "La extensión usa su propia credencial de dispositivo con acceso limitado. No recibe el acceso de administración de esta app.",
        pairingLabel: "¿Ya la tienes instalada? Vincúlala",
      },
      fr: {
        title: "Installer l’extension de navigateur",
        paragraphs: [
          "Installez Omnesis Browser Capture dans Chrome ou un navigateur compatible, puis appairez-la avec cette bibliothèque depuis les réglages de l’extension. Les pages apparaissent dans votre bibliothèque une fois l’extension connectée.",
        ],
        linkLabels: ["Installer l’extension de navigateur"],
        note: "L’extension utilise ses propres identifiants d’appareil à accès limité. Elle ne reçoit pas l’accès administrateur de cette application.",
        pairingLabel: "Déjà installée ? Appairez-la",
      },
      ja: {
        title: "ブラウザ拡張機能をインストール",
        paragraphs: [
          "Chrome または互換ブラウザに Omnesis Browser Capture をインストールし、拡張機能の設定からこのライブラリとペアリングしてください。拡張機能が接続すると、ページがライブラリに表示されます。",
        ],
        linkLabels: ["ブラウザ拡張機能をインストール"],
        note: "拡張機能は、権限が限定された専用のデバイス認証情報を使います。このアプリの管理者アクセスは付与されません。",
        pairingLabel: "インストール済みの場合はペアリング",
      },
      ko: {
        title: "브라우저 확장 프로그램 설치",
        paragraphs: [
          "Chrome 또는 호환 브라우저에 Omnesis Browser Capture를 설치한 다음, 확장 프로그램 설정에서 이 라이브러리와 페어링하세요. 확장 프로그램이 연결되면 페이지가 라이브러리에 나타납니다.",
        ],
        linkLabels: ["브라우저 확장 프로그램 설치"],
        note: "확장 프로그램은 접근 범위가 제한된 자체 기기 자격 증명을 사용합니다. 이 앱의 관리자 권한은 받지 않습니다.",
        pairingLabel: "이미 설치했다면 페어링",
      },
      pt: {
        title: "Instalar a extensão do navegador",
        paragraphs: [
          "Instale o Omnesis Browser Capture no Chrome ou em um navegador compatível e depois pareie a extensão com esta biblioteca pelas configurações dela. As páginas aparecem na sua biblioteca assim que a extensão se conecta.",
        ],
        linkLabels: ["Instalar a extensão do navegador"],
        note: "A extensão usa sua própria credencial de dispositivo, com acesso limitado. Ela não recebe o acesso de administrador deste app.",
        pairingLabel: "Já instalou? Pareie",
      },
      ru: {
        title: "Установить расширение для браузера",
        paragraphs: [
          "Установите Omnesis Browser Capture в Chrome или совместимый браузер, затем выполните сопряжение с этой библиотекой в настройках расширения. Страницы появятся в библиотеке, когда расширение подключится.",
        ],
        linkLabels: ["Установить расширение для браузера"],
        note: "Расширение использует собственные учётные данные устройства с ограниченным доступом. Административный доступ этого приложения оно не получает.",
        pairingLabel: "Уже установлено? Выполните сопряжение",
      },
      zh: {
        title: "安装浏览器扩展",
        paragraphs: [
          "在 Chrome 或兼容浏览器中安装 Omnesis Browser Capture，然后在扩展的设置中将它与此资料库配对。扩展连接后，页面就会出现在你的资料库中。",
        ],
        linkLabels: ["安装浏览器扩展"],
        note: "该扩展使用自己的、权限受限的设备凭据，不会获得此应用的管理员访问权限。",
        pairingLabel: "已经安装？进行配对",
      },
    },
  },
  singleInstance: true,
  execution: "external",
  contract: { outputRevision: 2 },
  // The web-page entity is the graph hub: a referential URL bag with no
  // structural story — skip `url` edges through it in subgraph walks.
  urlHub: true,
  urlTargetRole: "fallback",
  // Web pages are bulky and low-signal compared to personal docs; a small
  // additive downweight pushes a captured page below an email or note
  // matching the same query — unless BM25 finds a strong rare-token match, in
  // which case the bypass keeps the page visible.
  defaultSourcePrior: -0.04,
  icon: webIcon,
  analyticsSchemas: allSchemas,

  // Inert: never invoked for a push-based source. The collector skips sync
  // scheduling entirely (see `source-manager.ts` / `sync-engine.ts`); the
  // factory exists only to satisfy the structured-source contract.
});
