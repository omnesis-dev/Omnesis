// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// "Merge with…": find the other person, then say which name stays.
@available(iOS 17.0, *)
struct PersonMergePickerSheet: View {
    @Environment(AppStore.self) private var store
    let person: PersonDetail
    @Bindable var model: PersonMergeModel
    let gateway: PersonMergeGateway?

    private var creating: Bool {
        model.picker?.creating == true
    }

    var body: some View {
        NavigationStack {
            Form {
                if let picker = model.picker {
                    if let selected = picker.selected {
                        selection(selected, picker: picker)
                    } else {
                        search(picker)
                    }
                }
            }
            .groupedPage()
            .listSectionSpacing(Theme.Spacing.lg)
            .navigationTitle(String(localized: "Merge people"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "Cancel"), action: model.closePicker)
                        .tint(Theme.textPrimary)
                        .disabled(creating)
                }
            }
        }
        .interactiveDismissDisabled(creating)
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
        Section {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                Text(String(localized: "Who is the same person as \(name(person.canonicalName))?"))
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                MergeSearchField(text: query, placeholder: String(localized: "Search people"))
                if picker.searching, picker.results.isEmpty {
                    note(String(localized: "Searching..."), busy: true)
                } else if picker.results.isEmpty, picker.error == nil, !picker.searching, picker.query.nilIfBlank != nil {
                    note(String(localized: "Nobody matches."))
                }
            }
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
        }
        if let error = picker.error { failure(error) }
        if !picker.results.isEmpty {
            Section {
                ForEach(picker.results) { found in
                    Button {
                        if let gateway { model.select(found, gateway: gateway) }
                    } label: {
                        personRow(found).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .groupedRows()
        }
    }

    private func personRow(_ found: PersonSummary) -> some View {
        HStack(spacing: Theme.Spacing.md) {
            PersonAvatar(name: found.canonicalName, isSelf: found.isSelf, size: 32)
            Text(name(found.canonicalName))
                .foregroundStyle(Theme.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            PersonSourceStrip(sourceIds: found.sourceIds ?? [], store: store, max: 4, size: 14)
        }
        .frame(minHeight: Theme.tapTarget)
    }

    // MARK: Which name stays

    @ViewBuilder
    private func selection(_ selected: PersonSummary, picker: PersonMergeModel.Picker) -> some View {
        Section {
            PageHeader(
                title: String(localized: "Choose the name to keep"),
                detail: String(localized: "\(name(person.canonicalName)) and \(name(selected.canonicalName)) will become one person.")
            )
        }
        if let target = picker.target {
            if let side = bestMergeAlias(person), let targetSide = bestMergeAlias(target) {
                choices(target, side: side, targetSide: targetSide, picker: picker)
            } else {
                Section {
                    GroupedOutcome(
                        text: String(
                            localized: "These two can’t be merged. One of them has no name, email address or phone number."
                        ),
                        failed: true
                    )
                }
                .groupedRows()
            }
        } else {
            Section { note(String(localized: "Loading…"), busy: true) }.groupedRows()
        }
        Section {
            NavigationLink {
                PersonDetailView(personId: selected.id, presetName: selected.canonicalName)
            } label: {
                GroupedRow(title: String(localized: "View \(name(selected.canonicalName))"), symbol: "person")
            }
            GroupedAction(
                title: String(localized: "Choose someone else"),
                symbol: "arrow.uturn.backward",
                action: model.clearSelection
            )
            .accessibilityIdentifier("person.merge.clear")
        }
        .groupedRows()
        .disabled(picker.creating)
    }

    @ViewBuilder
    private func choices(
        _ target: PersonDetail,
        side: MergeRuleSide,
        targetSide: MergeRuleSide,
        picker: PersonMergeModel.Picker
    )
        -> some View {
        Section {
            keepOption(person, side: side, selected: !picker.keepTarget) { model.picker?.keepTarget = false }
            keepOption(target, side: targetSide, selected: picker.keepTarget) { model.picker?.keepTarget = true }
        } header: {
            GroupHeading(String(localized: "Name to keep"))
        } footer: {
            if let warning = nameOnlyWarning(target, side: side, targetSide: targetSide) {
                Label(warning, systemImage: "exclamationmark.triangle")
                    .font(.footnote)
                    .foregroundStyle(Theme.warning)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .groupedRows()
        .disabled(picker.creating)
        Section {
            TextField(
                String(localized: "Note (optional)"),
                text: Binding(get: { model.picker?.reason ?? "" }, set: { model.picker?.reason = $0 }),
                axis: .vertical
            )
            .foregroundStyle(Theme.textPrimary)
            .disabled(picker.creating)
        }
        .groupedRows()
        if let error = picker.error { failure(error) }
        Section {
            Button {
                guard let gateway else { return }
                Task { await model.create(from: person, gateway: gateway) }
            } label: {
                HStack(spacing: Theme.Spacing.sm) {
                    if picker.creating { ProgressView().controlSize(.small) }
                    Text(picker.creating ? String(localized: "Merging…") : String(localized: "Merge people"))
                        .fontWeight(.semibold)
                }
                .frame(maxWidth: .infinity, minHeight: 32)
            }
            .buttonStyle(.borderedProminent)
            .tint(Theme.accent)
            .disabled(picker.creating)
            .accessibilityIdentifier("person.merge.create")
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
        }
    }

    private func keepOption(
        _ choice: PersonDetail,
        side: MergeRuleSide,
        selected: Bool,
        action: @escaping () -> Void
    )
        -> some View {
        Button(action: action) {
            HStack(spacing: Theme.Spacing.md) {
                GroupedRow(
                    title: name(choice.canonicalName),
                    caption: side.alias == choice.canonicalName || side.aliasType == "lid" ? nil : side.alias
                )
                Spacer(minLength: 0)
                if selected {
                    Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Theme.accent)
                }
            }
            .frame(minHeight: 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// A merge matched by name also catches anybody else of that name, so the owner is asked to look twice.
    private func nameOnlyWarning(_ target: PersonDetail, side: MergeRuleSide, targetSide: MergeRuleSide) -> String? {
        if side.aliasType == "name", targetSide.aliasType == "name" {
            return String(localized: "Both are matched by name only. Anyone else with one of these names will be merged too.")
        }
        guard isFallbackAlias(person, side) || isFallbackAlias(target, targetSide) else { return nil }
        let nameOnly = isFallbackAlias(person, side) ? person : target
        return String(localized: "\(name(nameOnly.canonicalName)) is matched by name only, so check this is the same person.")
    }

    private func name(_ canonicalName: String) -> String {
        canonicalName.nilIfBlank ?? String(localized: "No name")
    }

    private func note(_ text: String, busy: Bool = false) -> some View {
        HStack(spacing: Theme.Spacing.sm) {
            if busy { ProgressView().controlSize(.small) }
            Text(text).font(.subheadline).foregroundStyle(Theme.textSecondary)
        }
    }

    private func failure(_ error: Error) -> some View {
        Section { GroupedOutcome(text: peopleActionError(error), failed: true) }.groupedRows()
    }
}
#endif
