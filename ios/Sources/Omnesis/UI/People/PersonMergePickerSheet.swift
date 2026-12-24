// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// "Merge with…": find the other person, then say which identity survives.
@available(iOS 17.0, *)
struct PersonMergePickerSheet: View {
    @Environment(AppStore.self) private var store
    let person: PersonDetail
    @Bindable var model: PersonMergeModel
    let gateway: PersonMergeGateway?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                    if let picker = model.picker {
                        if let selected = picker.selected {
                            selection(selected, picker: picker)
                        } else {
                            search(picker)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(Theme.Spacing.lg)
            }
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle(String(localized: "Merge \(person.canonicalName.nilIfBlank ?? "?") with..."))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "Cancel"), action: model.closePicker)
                        .tint(Theme.accent)
                        .disabled(model.picker?.creating == true)
                }
            }
        }
        .interactiveDismissDisabled(model.picker?.creating == true)
        .omnesisColorScheme()
    }

    // MARK: Finding a person

    private var query: Binding<String> {
        Binding(
            get: { model.picker?.query ?? "" },
            set: { text in
                guard text != model.picker?.query, let gateway else { return }
                model.search(text, gateway: gateway)
            }
        )
    }

    @ViewBuilder
    private func search(_ picker: PersonMergeModel.Picker) -> some View {
        MergeSearchField(text: query, placeholder: String(localized: "Search for the other person..."))
        if let error = picker.error { failure(error) }
        if picker.searching, picker.results.isEmpty {
            busy(String(localized: "Searching..."))
        } else if picker.results.isEmpty, picker.error == nil, !picker.searching, picker.query.nilIfBlank != nil {
            Text(String(localized: "No people found"))
                .scaledFont(size: 13)
                .foregroundStyle(Theme.textMuted)
        } else {
            VStack(spacing: 0) {
                ForEach(picker.results) { found in
                    Button {
                        if let gateway { model.select(found, gateway: gateway) }
                    } label: {
                        personRow(found).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    Divider().overlay(Theme.borderLight)
                }
            }
        }
    }

    private func personRow(_ found: PersonSummary) -> some View {
        HStack(spacing: Theme.Spacing.md) {
            PersonAvatar(name: found.canonicalName, isSelf: found.isSelf, size: 32)
            Text(found.canonicalName.nilIfBlank ?? "?")
                .scaledFont(size: 14, weight: .medium)
                .foregroundStyle(Theme.textPrimary)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            PersonSourceStrip(sourceIds: found.sourceIds ?? [], store: store, max: 4, size: 14)
        }
        .frame(minHeight: 52)
    }

    // MARK: The rule

    @ViewBuilder
    private func selection(_ selected: PersonSummary, picker: PersonMergeModel.Picker) -> some View {
        HStack(spacing: 0) {
            personRow(selected)
            Button(action: model.clearSelection) {
                Image(systemName: "xmark")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.textMuted)
                    .frame(width: Theme.tapTarget, height: Theme.tapTarget)
            }
            .accessibilityLabel(String(localized: "Clear"))
            .disabled(picker.creating)
        }
        .padding(.leading, Theme.Spacing.md)
        .mergeCard()
        if let target = picker.target {
            if let side = bestMergeAlias(person), let targetSide = bestMergeAlias(target) {
                rule(target, side: side, targetSide: targetSide, picker: picker)
            } else {
                Text(noAliasMessage)
                    .scaledFont(size: 13)
                    .foregroundStyle(Theme.danger)
            }
        } else {
            busy(String(localized: "Resolving aliases..."))
        }
        if let error = picker.error { failure(error) }
    }

    private var noAliasMessage: String {
        bestMergeAlias(person) == nil
            ?
            String(
                localized: "Cannot create merge rule — this person has no usable aliases (need at least an email, phone, LID, or name)."
            )
            :
            String(
                localized: "Cannot create merge rule — target person has no usable aliases (need at least an email, phone, LID, or name)."
            )
    }

    @ViewBuilder
    private func rule(
        _ target: PersonDetail,
        side: MergeRuleSide,
        targetSide: MergeRuleSide,
        picker: PersonMergeModel.Picker
    )
        -> some View {
        VStack(spacing: 0) {
            keepOption(person.canonicalName, selected: !picker.keepTarget) { model.picker?.keepTarget = false }
            keepOption(target.canonicalName, selected: picker.keepTarget) { model.picker?.keepTarget = true }
        }
        .disabled(picker.creating)
        VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
            Text(String(localized: "Will create rule:"))
                .scaledFont(size: 12)
                .foregroundStyle(Theme.textSecondary)
            MergeRuleSides(loser: picker.keepTarget ? side : targetSide, winner: picker.keepTarget ? targetSide : side)
        }
        if isFallbackAlias(person, side) || isFallbackAlias(target, targetSide) {
            warning(
                String(
                    // swiftlint:disable:next line_length
                    localized: "⚠ Falling back to canonical_name as a name alias on one side — that side has no email / phone / LID alias to match on. Name matches are weaker (case-insensitive string equality on the display name)."
                )
            )
        }
        if side.aliasType == "name", targetSide.aliasType == "name" {
            warning(
                String(
                    // swiftlint:disable:next line_length
                    localized: "⚠ Both sides match on name only. Consider whether the names are unambiguous — the rule will merge ANY two people whose name matches case-insensitively."
                )
            )
        }
        TextField(
            String(localized: "Optional reason (e.g. 'work email + personal phone')"),
            text: Binding(get: { model.picker?.reason ?? "" }, set: { model.picker?.reason = $0 }),
            axis: .vertical
        )
        .scaledFont(size: 14)
        .foregroundStyle(Theme.textPrimary)
        .padding(Theme.Spacing.md)
        .background(Theme.bgTertiary)
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
        .disabled(picker.creating)
        Button {
            guard let gateway else { return }
            Task { await model.create(from: person, gateway: gateway) }
        } label: {
            Text(picker.creating ? String(localized: "Creating rule...") : String(localized: "Create merge rule"))
                .scaledFont(size: 15, weight: .semibold)
                .frame(maxWidth: .infinity, minHeight: 32)
        }
        .buttonStyle(.borderedProminent)
        .tint(Theme.accent)
        .disabled(picker.creating)
        .accessibilityIdentifier("person.merge.create")
    }

    private func keepOption(_ name: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: Theme.Spacing.sm) {
                Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(selected ? Theme.accent : Theme.textMuted)
                Text(String(localized: "Keep \(name.nilIfBlank ?? "?") as canonical"))
                    .scaledFont(size: 14)
                    .foregroundStyle(Theme.textPrimary)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .frame(minHeight: Theme.tapTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func warning(_ text: String) -> some View {
        Text(text)
            .scaledFont(size: 12)
            .foregroundStyle(Theme.warning)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func busy(_ label: String) -> some View {
        HStack(spacing: Theme.Spacing.sm) {
            ProgressView().controlSize(.small)
            Text(label).scaledFont(size: 13).foregroundStyle(Theme.textMuted)
        }
    }

    private func failure(_ error: Error) -> some View {
        Text(peopleActionError(error))
            .scaledFont(size: 13)
            .foregroundStyle(Theme.danger)
            .fixedSize(horizontal: false, vertical: true)
    }
}
#endif
