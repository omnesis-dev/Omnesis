// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A bottom sheet as tall as its content, under a title.
@available(iOS 17.0, *)
struct SourceSheet<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content
    @State private var contentHeight: CGFloat = 420

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(Theme.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                content
            }
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.top, Theme.Spacing.xl)
            .padding(.bottom, Theme.Spacing.lg)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(GeometryReader { proxy in
                Color.clear.preference(key: SourceSheetHeightKey.self, value: proxy.size.height)
            })
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
        .onPreferenceChange(SourceSheetHeightKey.self) { contentHeight = $0 }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .omnesisColorScheme()
        .presentationDetents([.height(contentHeight), .large])
        .presentationDragIndicator(.visible)
    }
}

/// The cancel and confirm buttons closing a sheet.
@available(iOS 17.0, *)
struct SourceSheetActions: View {
    let confirm: String
    var destructive = false
    var enabled = true
    let onCancel: () -> Void
    let onConfirm: () -> Void

    var body: some View {
        HStack(spacing: Theme.Spacing.lg) {
            Spacer()
            Button(SourceAdminCopy.cancel, action: onCancel)
                .scaledFont(size: 15, weight: .medium)
                .foregroundStyle(Theme.accent)
                .frame(minHeight: Theme.tapTarget)
            Button(action: onConfirm) {
                // The label takes the page background's colour, as Android's
                // filled buttons do: white on the light theme, navy on the dark.
                Text(confirm)
                    .scaledFont(size: 15, weight: .medium)
                    .foregroundStyle(Theme.bgPrimary)
                    .padding(.horizontal, Theme.Spacing.xl)
                    .frame(minHeight: 40)
                    .background(destructive ? Theme.danger : Theme.accent, in: Capsule())
                    .opacity(enabled ? 1 : 0.4)
            }
            .buttonStyle(.plain)
            .disabled(!enabled)
        }
        .padding(.top, Theme.Spacing.xs)
    }
}

/// A line of explanation in a sheet.
@available(iOS 17.0, *)
struct SourceSheetNote: View {
    let text: String

    var body: some View {
        Text(text)
            .scaledFont(size: 13)
            .foregroundStyle(Theme.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// Picks the device that starts, stops or takes over reading a source, and says what that does before it happens.
@available(iOS 17.0, *)
struct HostChangeSheet: View {
    @Environment(\.dismiss) private var dismiss

    let change: HostChange
    let sourceName: String
    let options: SourceAdminOptions
    let onConfirm: (DeviceChoice) -> Void
    @State private var pickedId: String?

    /// Nothing is picked on opening unless there is only one device to pick;
    /// previews pass `picked` to show what a choice says.
    init(
        change: HostChange,
        sourceName: String,
        options: SourceAdminOptions,
        picked: String? = nil,
        onConfirm: @escaping (DeviceChoice) -> Void
    ) {
        self.change = change
        self.sourceName = sourceName
        self.options = options
        self.onConfirm = onConfirm
        let devices = options.candidates(for: change)
        _pickedId = State(initialValue: picked ?? (devices.count == 1 ? devices[0].id : nil))
    }

    var body: some View {
        let devices = options.candidates(for: change)
        let picked = devices.first { $0.id == pickedId }
        let consequence = picked.map { options.consequence(change, device: $0, sourceName: sourceName) }
        GroupedQuestionSheet(
            title: change.menuTitle,
            cancelTitle: SourceAdminCopy.cancel,
            confirm: devices.isEmpty ? nil : GroupedQuestionConfirm(
                title: confirm, destructive: change == .detach, enabled: picked != nil
            ) {
                guard let picked else { return }
                onConfirm(picked)
                dismiss()
            }
        ) {
            if devices.isEmpty {
                Section { Text(SourceAdminCopy.joinEmpty).foregroundStyle(Theme.textSecondary) }.groupedRows()
            } else {
                Section {
                    ForEach(devices) { device in
                        GroupedChoiceRow(
                            title: device.name,
                            caption: device.offline ? SourceAdminCopy.deviceOffline : nil,
                            selected: device.id == pickedId
                        ) { pickedId = device.id }
                    }
                } header: {
                    Text(question).font(.subheadline).foregroundStyle(Theme.textPrimary)
                } footer: {
                    if let consequence { Text(consequence.text).font(.subheadline) }
                }
                .textCase(nil)
                .groupedRows()
                ConsequenceDetails(text: consequence?.details)
            }
        }
    }

    private var question: String {
        switch change {
        case .join: SourceAdminCopy.joinTitle(sourceName)
        case .detach: SourceAdminCopy.detachTitle(sourceName)
        case .move: SourceAdminCopy.moveTitle(sourceName)
        }
    }

    private var confirm: String {
        switch change {
        case .join: SourceAdminCopy.joinConfirm
        case .detach: options.detachDeletes ? SourceAdminCopy.detachConfirmDelete : SourceAdminCopy.detachConfirm
        case .move: SourceAdminCopy.moveConfirm
        }
    }
}

/// The rarer consequences of a change, folded until asked for.
@available(iOS 17.0, *)
struct ConsequenceDetails: View {
    let text: String?

    var body: some View {
        if let text {
            Section {
                DisclosureGroup(SourceAdminCopy.details) {
                    Text(text).font(.subheadline).foregroundStyle(Theme.textSecondary)
                }
                .tint(Theme.textMuted)
            }
            .groupedRows()
        }
    }
}

private struct SourceSheetHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 420

    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = nextValue()
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Add another device") {
    HostChangeSheet(
        change: .join,
        sourceName: "Notes",
        options: SourceAdminPreviewData.partitionedOptions,
        onConfirm: { _ in }
    )
}

@available(iOS 17.0, *)
#Preview("Remove a device — deletes its data") {
    HostChangeSheet(
        change: .detach,
        sourceName: "Notes",
        options: SourceAdminPreviewData.partitionedOptions,
        picked: "dev_travel",
        onConfirm: { _ in }
    )
}
#endif
#endif
