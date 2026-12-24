// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Says who someone is: a person from People, or a name typed as it is.
@available(iOS 17.0, *)
struct RecordingPersonSheet: View {
    let title: LocalizedStringKey
    let onPick: (RecordingWho) -> Void

    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var people: [PersonSummary] = []
    @State private var searched = false

    private var typed: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        NavigationStack {
            RecordingPersonChoices(typed: typed, people: people, searched: searched) { who in
                dismiss()
                onPick(who)
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search people, or type a name")
            .autocorrectionDisabled()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            .task(id: typed) { await search() }
        }
        .omnesisColorScheme()
    }

    private func search() async {
        guard !typed.isEmpty else {
            people = []
            searched = false
            return
        }
        do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
        // A search that fails still leaves the typed name to use.
        let found = await (try? store.search?.listPeople(query: typed, limit: 8)) ?? []
        guard !Task.isCancelled else { return }
        people = found
        searched = true
    }
}

@available(iOS 17.0, *)
struct RecordingPersonChoices: View {
    /// The longest name the gateway takes.
    static let nameLimit = 120

    let typed: String
    let people: [PersonSummary]
    let searched: Bool
    let onPick: (RecordingWho) -> Void

    var body: some View {
        List {
            if !typed.isEmpty {
                Section {
                    Button { onPick(.name(String(typed.prefix(Self.nameLimit)))) } label: {
                        Label("Use “\(typed)” as a name", systemImage: "character.cursor.ibeam")
                            .frame(minHeight: 32)
                    }
                    .accessibilityIdentifier("recording-use-name")
                }
                Section("People") {
                    ForEach(people) { person in
                        Button {
                            onPick(.person(id: person.id, name: person.canonicalName.isEmpty ? nil : person.canonicalName))
                        } label: {
                            Text(person.canonicalName.isEmpty ? person.id : person.canonicalName)
                                .foregroundStyle(Theme.textPrimary)
                                .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                    }
                    if searched, people.isEmpty {
                        Text(String(localized: "No one by that name yet."))
                            .font(.subheadline)
                            .foregroundStyle(Theme.textSecondary)
                    }
                }
            }
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Recording — who is this") {
    NavigationStack {
        RecordingPersonChoices(typed: "Maya", people: [], searched: true, onPick: { _ in })
            .navigationTitle("Who is this?")
            .navigationBarTitleDisplayMode(.inline)
    }
}
#endif
#endif
