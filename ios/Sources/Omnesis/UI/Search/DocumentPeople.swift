// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The people on one document. The gateway may list fewer than `total`.
struct DocumentPeople: Decodable, Equatable {
    struct Person: Decodable, Equatable, Identifiable {
        let personId: String
        let canonicalName: String
        let isSelf: Bool?
        var id: String {
            personId
        }
    }

    let people: [Person]
    let total: Int?

    /// Who to show, one entry a person, in at most `slots` places; the last
    /// place counts the rest when they do not all fit.
    func shown(slots: Int = 4) -> (people: [Person], more: Int) {
        var seen = Set<String>()
        let distinct = people.filter { seen.insert($0.personId).inserted }
        let count = max(total ?? 0, distinct.count)
        let visible = Array(distinct.prefix(count > slots ? slots - 1 : slots))
        return (visible, visible.isEmpty ? 0 : count - visible.count)
    }
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The people on a search result; tapping one opens them.
@available(iOS 17.0, *)
struct DocumentPeopleStrip: View {
    let people: DocumentPeople

    var body: some View {
        let shown = people.shown()
        if !shown.people.isEmpty {
            HStack(spacing: 0) {
                ForEach(shown.people) { person in
                    NavigationLink {
                        PersonDetailView(personId: person.personId, presetName: person.canonicalName)
                    } label: {
                        PersonAvatar(name: person.canonicalName, isSelf: person.isSelf == true, size: 24)
                            .frame(width: 36, height: 36)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(String(localized: "Open \(person.canonicalName)"))
                }
                if shown.more > 0 {
                    Text(verbatim: "+" + shown.more.formatted())
                        .scaledFont(size: 11, weight: .semibold)
                        .foregroundStyle(Theme.textMuted)
                        .padding(.leading, Theme.Spacing.xs)
                }
            }
        }
    }
}
#endif
