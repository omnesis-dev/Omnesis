// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// iOS-app promo — the card on the Sources page that advertises the Omnesis
// iPhone app. When it shows is decided by `shouldShowMobilePromos` in
// mobile-promo.js, shared with the Android card.

import { html } from "htm/preact";
import { navigate } from "../lib/router.js";
import { PromoCard } from "./promo-card.js";
import { t } from "../lib/i18n.js";
import { APP_STORE_URL, TESTFLIGHT_URL, IOS_PAIR_PATH, APPLE_LOGO_URL } from "../lib/ios-links.js";

export function IosPromoCard() {
  return html`
    <${PromoCard}
      className="ios-promo"
      label=${t("settings.promo.ios.label")}
      logoUrl=${APPLE_LOGO_URL}
      logoClass="ext-promo-logo-apple"
      title=${t("settings.promo.ios.title")}
      tagline=${t("settings.promo.ios.tagline")}
    >
      <p>
        ${t("settings.promo.ios.body")}
      </p>
      <div class="promo-modal-actions">
        <a
          class="btn-primary ios-promo-install"
          href=${APP_STORE_URL}
          target="_blank"
          rel="noreferrer noopener"
        >${t("settings.promo.ios.appStore")}</a>
        <a
          class="ios-promo-beta"
          href=${TESTFLIGHT_URL}
          target="_blank"
          rel="noreferrer noopener"
        >${t("settings.promo.ios.testflight")}</a>
        <a
          class="ext-promo-pair ios-promo-pair"
          href=${IOS_PAIR_PATH}
          onClick=${(e) => {
            e.preventDefault();
            navigate(IOS_PAIR_PATH);
          }}
        >${t("settings.promo.ios.pair")}</a>
      </div>
    </${PromoCard}>
  `;
}
