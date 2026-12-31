// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// What the library uses, as one bar with a colour for each part, and what each part is called and takes.
struct DesktopStorageUsage: View {
    let usage: DesktopStorageSnapshot.Usage
    /// A source's name, with what tells it apart from another one of the same name.
    let name: @MainActor (String) -> String

    private static let colors = [
        DesktopTheme.accent, DesktopTheme.mint, DesktopTheme.warning, DesktopTheme.violet, DesktopTheme.rose, DesktopTheme.tertiary,
    ]

    private struct Segment: Identifiable {
        let id: Int
        let title: String
        let size: String
        let bytes: Int64
        let color: Color
    }

    private var segments: [Segment] {
        usage.parts.enumerated().map { index, part in
            Segment(
                id: index, title: title(part.kind), size: Self.size(part.bytes), bytes: part.bytes,
                color: Self.colors[index % Self.colors.count]
            )
        }
    }

    var body: some View {
        let segments = self.segments
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.medium) {
                Text("What your library uses").font(DesktopDesignTokens.Typography.body.weight(.semibold))
                Spacer(minLength: 0)
                Text(Self.size(usage.used)).monospacedDigit()
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            }
            GeometryReader { area in
                HStack(spacing: 0) {
                    ForEach(segments) { segment in
                        segment.color
                            .frame(width: area.size.width * CGFloat(Double(segment.bytes) / Double(max(1, usage.total))))
                            .help("\(segment.title): \(segment.size)")
                    }
                    Spacer(minLength: 0)
                }
            }
            .frame(height: 14)
            .background(DesktopTheme.selected)
            .clipShape(Capsule())
            // The names below say the same.
            .accessibilityHidden(true)
            DesktopFlowLayout(spacing: DesktopDesignTokens.Space.medium) {
                ForEach(segments) { segment in
                    HStack(spacing: 6) {
                        Circle().fill(segment.color).frame(width: 9, height: 9).accessibilityHidden(true)
                        Text(segment.title).lineLimit(1)
                        Text(segment.size).monospacedDigit().foregroundStyle(DesktopTheme.secondary)
                    }
                    .font(DesktopDesignTokens.Typography.secondary)
                    .accessibilityElement(children: .combine)
                }
            }
        }
        .padding(DesktopDesignTokens.Space.regular)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesktopTheme.grouped, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("storage-picture")
    }

    private func title(_ kind: DesktopStorageSnapshot.Usage.Kind) -> String {
        switch kind {
        case .source(let id): name(id)
        case .otherSources: "Other sources"
        case .everythingElse: "Everything else"
        case .unmeasured: "Not measured by source yet"
        }
    }

    private static func size(_ bytes: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }
}

extension DesktopStore {
    /// A source's name, and its account or kind when another source has the same name.
    func sourceDistinctName(_ id: String) -> String {
        let name = sourceIdentity(id).name
        guard let source = sources.first(where: { $0.id == id }) else { return name }
        let twins = sources.filter { $0.id != id && sourceIdentity($0.id, sourceType: $0.type).name == name }
        guard !twins.isEmpty else { return name }
        let detail = twins.contains { $0.type == source.type } ? sourceAccount(source) : sourceIdentity(type: source.type).name
        return [name, detail].compactMap(\.self).joined(separator: " · ")
    }
}
