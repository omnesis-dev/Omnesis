// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

struct DesktopSearchSourcePicker: View {
    let sources: [DesktopSourceIdentity]
    let selected: Set<String>
    let toggle: (String) -> Void
    @State private var filter = ""
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    static func matches(_ sources: [DesktopSourceIdentity], filter: String) -> [DesktopSourceIdentity] {
        let term = filter.trimmingCharacters(in: .whitespacesAndNewlines)
        return term.isEmpty ? sources : sources.filter {
            $0.name.localizedStandardContains(term) || $0.type.localizedStandardContains(term)
        }
    }

    var body: some View {
        let matches = Self.matches(sources, filter: filter)
        VStack(spacing: 10) {
            DesktopSearchField(
                prompt: "Find a source", text: $filter, focused: $focused, identifier: "search-source-filter",
                onSubmit: { if matches.count == 1 { toggle(matches[0].type) } }
            )
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if matches.isEmpty {
                        Text("No matching sources").foregroundStyle(DesktopTheme.secondary).padding(8)
                    }
                    ForEach(matches, id: \.type) { source in
                        Button { toggle(source.type) } label: {
                            HStack {
                                DesktopIdentityIcon(art: source.art, size: 18)
                                Text(source.name)
                                Spacer()
                                if selected.contains(source.type) {
                                    Image(systemName: "checkmark").foregroundStyle(DesktopTheme.accent).accessibilityHidden(true)
                                }
                            }
                            .padding(7).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(source.name)
                        .accessibilityAddTraits(selected.contains(source.type) ? .isSelected : [])
                        .accessibilityIdentifier("search-source-option-\(source.type)")
                    }
                }
            }
            .frame(height: min(300, CGFloat(sources.count) * 34))
            Button("Done") { dismiss() }.frame(maxWidth: .infinity, alignment: .trailing)
        }
        .padding(12).frame(width: 310)
        .onAppear { focused = true }
    }
}
