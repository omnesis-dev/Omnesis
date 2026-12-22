// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { places } from "../app/navigator.js";
import { ui, type UiNode } from "../runtime/element.js";
import { placeTitles } from "./titles.js";
import type { App } from "../app/app.js";

export function sidebar(app: App): UiNode {
  const state = app.session.state;
  return ui.sidebar(
    {
      title: "Omnesis",
      subtitle:
        state?.mode === "joined"
          ? state.homeName
            ? `Remote library · ${state.homeName}`
            : "Library on another computer"
          : undefined,
    },
    places.map((place) =>
      ui.navItem({
        name: `sidebar-place-${place}`,
        title: placeTitles[place].title,
        symbol: placeTitles[place].symbol,
        selected: app.nav.place === place,
        onActivate: () => app.show(place),
      }),
    ),
  );
}
