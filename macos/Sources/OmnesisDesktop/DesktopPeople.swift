// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

struct DesktopPeopleView: View {
    var body: some View {
        DesktopPage(title: "People") {
            DesktopEmptyState(symbol: "person.2", title: "People")
        }
    }
}
