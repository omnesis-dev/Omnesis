// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Android-app promo — the card on the Sources page that advertises the
// Omnesis Android app, beside the iOS card. When it shows is decided by
// `shouldShowMobilePromos` in mobile-promo.js, shared with the iOS card.

import { html } from "htm/preact";
import { navigate } from "../lib/router.js";
import { PromoCard } from "./promo-card.js";
import {
  ANDROID_PLAY_URL,
  ANDROID_TESTER_GROUP_URL,
  ANDROID_OPT_IN_URL,
  ANDROID_PAIR_PATH,
  ANDROID_LOGO_URL,
} from "../lib/android-links.js";

export function AndroidPromoCard() {
  return html`
    <${PromoCard}
      className="android-promo"
      label="Install the Android app"
      logoUrl=${ANDROID_LOGO_URL}
      title="Get the Android app"
      tagline="Syncs Health Connect, photos, app usage, and more."
    >
      <p>
        The Omnesis Android app syncs Health Connect, photos, app usage, and
        more. Choose the stable app from Google Play, or the beta: join the${" "}
        <a
          class="android-promo-join"
          href=${ANDROID_TESTER_GROUP_URL}
          target="_blank"
          rel="noreferrer noopener"
        >tester group</a>, then${" "}
        <a
          class="android-promo-opt-in"
          href=${ANDROID_OPT_IN_URL}
          target="_blank"
          rel="noreferrer noopener"
        >opt in</a>${" "}
        with the same Google account.
      </p>
      <div class="promo-modal-actions">
        <a
          class="btn-primary android-promo-install"
          href=${ANDROID_PLAY_URL}
          target="_blank"
          rel="noreferrer noopener"
        >Google Play (stable)</a>
        <a
          class="ext-promo-pair android-promo-pair"
          href=${ANDROID_PAIR_PATH}
          onClick=${(e) => {
            e.preventDefault();
            navigate(ANDROID_PAIR_PATH);
          }}
        >Already have it? Pair it</a>
      </div>
    </${PromoCard}>
  `;
}
