// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A form over a page, made of groups of rows. Cancel leads its bar, and its one action, when it has one, trails it.
@available(iOS 17.0, *)
struct GroupedSheet<Content: View>: View {
    struct Confirm {
        let title: String
        var enabled = true
        let action: () -> Void
    }

    let title: String
    var confirm: Confirm?
    /// A change is being made: nothing on the sheet answers until it ended.
    var busy = false
    var detents: Set<PresentationDetent> = [.large]
    @ViewBuilder var content: () -> Content
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form { content() }
                .groupedPage()
                .disabled(busy)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(String(localized: "Cancel")) { dismiss() }.disabled(busy)
                    }
                    if let confirm {
                        ToolbarItem(placement: .confirmationAction) {
                            if busy {
                                ProgressView()
                            } else {
                                Button(confirm.title, action: confirm.action).disabled(!confirm.enabled)
                            }
                        }
                    }
                }
        }
        .interactiveDismissDisabled(busy)
        .omnesisColorScheme()
        .presentationDetents(detents)
        .presentationDragIndicator(.visible)
    }
}

/// The filled button at the foot of a grouped sheet.
struct GroupedQuestionConfirm {
    let title: String
    var destructive = false
    var enabled = true
    let action: () -> Void
}

/// A question asked over a page: its title, groups of rows, Cancel at the top and the one filled button at the foot.
@available(iOS 17.0, *)
struct GroupedQuestionSheet<Content: View>: View {
    let title: String
    let cancelTitle: String
    var confirm: GroupedQuestionConfirm?
    var detents: Set<PresentationDetent> = [.medium, .large]
    @ViewBuilder let content: Content
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form { content }
                .groupedPage()
                .scrollDismissesKeyboard(.interactively)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(cancelTitle) { dismiss() }.tint(Theme.textSecondary)
                    }
                }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    if let confirm {
                        Button(confirm.title, action: confirm.action)
                            .buttonStyle(GroupedConfirmButtonStyle(destructive: confirm.destructive))
                            .disabled(!confirm.enabled)
                            .padding(.horizontal, Theme.Spacing.lg)
                            .padding(.vertical, Theme.Spacing.md)
                            .background(Theme.bgPrimary)
                    }
                }
        }
        .tint(Theme.accent)
        .omnesisColorScheme()
        .presentationDetents(detents)
        .presentationDragIndicator(.visible)
        .presentationBackground(Theme.bgPrimary)
    }
}

/// The filled button of a grouped sheet, red when it takes something away.
@available(iOS 17.0, *)
struct GroupedConfirmButtonStyle: ButtonStyle {
    var destructive = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .multilineTextAlignment(.center)
            .foregroundStyle(enabled ? Theme.bgPrimary : Theme.textMuted)
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.vertical, Theme.Spacing.sm)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(
                enabled ? (destructive ? Theme.danger : Theme.accent) : Theme.bgSecondary,
                in: Capsule()
            )
            .opacity(configuration.isPressed ? 0.8 : 1)
    }
}

/// The other way on, beside a page's filled button: the same shape, outlined.
@available(iOS 17.0, *)
struct GroupedSecondaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .multilineTextAlignment(.center)
            .foregroundStyle(enabled ? Theme.accent : Theme.textMuted)
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.vertical, Theme.Spacing.sm)
            .frame(maxWidth: .infinity, minHeight: 50)
            .overlay { Capsule().strokeBorder(Theme.border, lineWidth: 1) }
            .contentShape(.capsule)
            .opacity(configuration.isPressed ? 0.6 : 1)
    }
}
#endif
