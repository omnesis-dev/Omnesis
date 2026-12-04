// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Android-app promo — the card on the Sources page that advertises the
// Omnesis Android app, beside the iOS card. When it shows is decided by
// `shouldShowMobilePromos` in mobile-promo.js, shared with the iOS card.

import { html } from "htm/preact";
import { navigate } from "../lib/router.js";
import { PromoCard } from "./promo-card.js";
import { t, tRich } from "../lib/i18n.js";
import {
  ANDROID_TESTER_GROUP_URL,
  ANDROID_OPT_IN_URL,
  ANDROID_PAIR_PATH,
  ANDROID_LOGO_URL,
} from "../lib/android-links.js";

export function AndroidPromoCard() {
  return html`
    <${PromoCard}
      className="android-promo"
      label=${t("settings.promo.android.label")}
      logoUrl=${ANDROID_LOGO_URL}
      title=${t("settings.promo.android.title")}
      tagline=${t("settings.promo.android.tagline")}
    >
      <p>
        ${t("settings.promo.android.body")}
      </p>
      <ol class="promo-modal-steps">
        <li>
          <a
            class="android-promo-join"
            href=${ANDROID_TESTER_GROUP_URL}
            target="_blank"
            rel="noreferrer noopener"
          >${t("settings.promo.android.step1Link")}</a>.
        </li>
        <li>
          ${tRich("settings.promo.android.step2", {
            optInLink: html`<a
              class="android-promo-opt-in"
              href=${ANDROID_OPT_IN_URL}
              target="_blank"
              rel="noreferrer noopener"
            >${t("settings.promo.android.optInLink")}</a>`,
          })}
        </li>
        <li>${t("settings.promo.android.step3")}</li>
      </ol>
      <div class="promo-modal-actions">
        <a
          class="ext-promo-pair android-promo-pair"
          href=${ANDROID_PAIR_PATH}
          onClick=${(e) => {
            e.preventDefault();
            navigate(ANDROID_PAIR_PATH);
          }}
        >${t("settings.promo.android.pair")}</a>
      </div>
    </${PromoCard}>
  `;
}
