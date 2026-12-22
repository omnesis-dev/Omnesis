// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { places } from "../app/navigator.js";
import { ui, type UiNode } from "../runtime/element.js";
import { placeTitles } from "./titles.js";
import { conversationsSection } from "./ask/index.js";
import { libraryStatus } from "./library-status.js";
import type { App } from "../app/app.js";
import type { Place } from "../app/navigator.js";

export function sidebar(app: App): UiNode {
  const { state } = app.session;
  const { approvals } = app.library;
  const waiting: Partial<Record<Place, number>> = {
    assistants: approvals.assistantCount,
    devices: approvals.deviceCount,
  };
  const status = libraryStatus(app);
  return ui.sidebar(
    {
      title: "Omnesis",
      subtitle:
        state?.mode === "joined"
          ? state.homeName
            ? `Remote library · ${state.homeName}`
            : "Library on another computer"
          : undefined,
      footer:
        status.kind !== "ready" &&
        ui.sidebarStatus({
          name: "sidebar-status",
          title: status.label,
          detail: status.attention,
          status: { kind: status.kind },
          ...(status.attention === undefined ? {} : { onActivate: () => app.show("setup") }),
        }),
    },
    places.map((place) =>
      ui.navItem({
        name: `sidebar-place-${place}`,
        title: placeTitles[place].title,
        symbol: placeTitles[place].symbol,
        selected: app.nav.place === place,
        ...(waiting[place] ? { count: waiting[place], attention: true } : {}),
        onActivate: () => app.show(place),
      }),
    ),
    conversationsSection(app),
  );
}
