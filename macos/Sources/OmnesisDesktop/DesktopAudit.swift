// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

struct DesktopAuditView: View {
    var body: some View {
        DesktopPage(title: "Audit") {
            DesktopEmptyState(symbol: "checkmark.shield", title: "Audit")
        }
    }
}
