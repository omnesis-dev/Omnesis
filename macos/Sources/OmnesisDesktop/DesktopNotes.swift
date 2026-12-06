// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

struct DesktopNotesView: View {
    var body: some View {
        DesktopPage(title: "Tell Omnesis") {
            DesktopEmptyState(symbol: "mic", title: "Tell Omnesis")
        }
    }
}
