// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The system's filled button with a label that stays readable on the fill in both themes. The system
/// writes white on every tint, which on the dark theme's light blue is 2.5:1.
struct ProminentButtonStyle: PrimitiveButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        Button(role: configuration.role, action: configuration.trigger) {
            ProminentButtonLabel(label: configuration.label)
        }
        .buttonStyle(.borderedProminent)
    }
}

extension PrimitiveButtonStyle where Self == ProminentButtonStyle {
    static var prominent: ProminentButtonStyle {
        ProminentButtonStyle()
    }
}

/// The light theme's white and the grey of a button that is off are the system's own.
private struct ProminentButtonLabel<Label: View>: View {
    let label: Label
    @Environment(\.colorScheme) private var scheme
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        if scheme == .dark, enabled {
            label.foregroundStyle(Theme.onAccent).tint(Theme.onAccent)
        } else {
            label
        }
    }
}
#endif
