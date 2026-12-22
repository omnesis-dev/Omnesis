// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The size line and the small tags of a downloadable model's row.
@available(iOS 17.0, *)
extension ModelPickerSheet {
    func localMetaLine(_ entry: CatalogEntry) -> String {
        var parts: [String] = [ModelManagement.formatBytes(entry.sizeBytes)]
        if let params = entry.params, !params.isEmpty { parts.append(params) }
        if let quant = entry.quant, !quant.isEmpty { parts.append(quant) }
        if let minRamGb = entry.minRamGb {
            let ramText = minRamGb == minRamGb.rounded() ? String(Int(minRamGb)) : String(format: "%.1f", minRamGb)
            parts.append("\(ramText) GB RAM")
        }
        return parts.joined(separator: " · ")
    }

    func tag(_ text: String, color: Color) -> some View {
        Text(text)
            .scaledFont(size: 9, weight: .semibold)
            .textCase(.uppercase)
            .tracking(0.5)
            .foregroundStyle(color)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(color.opacity(0.12))
            .clipShape(Capsule())
    }
}
#endif
