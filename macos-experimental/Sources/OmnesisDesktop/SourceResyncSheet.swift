// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// What to read again: everything, in one of two ways, or one kind of content, which never deletes.
enum DesktopSourceResync: Hashable {
    case everything(SourceResyncMode)
    case only(ResyncContent)

    /// The ways the gateway lists for `source`, the ones that keep everything first.
    static func choices(_ source: DesktopSource) -> [Self] {
        let modes = Self.modes(source)
        var choices = contents(source).map { Self.only($0.content) }
        if modes.contains(.inPlace) { choices.insert(.everything(.inPlace), at: 0) }
        if modes.contains(.fromScratch) { choices.append(.everything(.fromScratch)) }
        return choices
    }

    static func modes(_ source: DesktopSource) -> [SourceResyncMode] {
        SourceResyncMode.allCases.filter { (source.resyncModes ?? []).contains($0.rawValue) }
    }

    private static func contents(_ source: DesktopSource) -> [ResyncContentOffer] {
        modes(source).contains(.inPlace) ? source.resyncContents?.items ?? [] : []
    }

    var title: String {
        switch self {
        case .everything(.inPlace): "Update what’s here"
        case .everything(.fromScratch): "Delete and start over"
        case .only(let content): PictureCopy.only(content)
        }
    }

    var deletes: Bool { self == .everything(.fromScratch) }

    func detail(_ source: DesktopSource, name: String) -> String {
        switch self {
        case .everything(.inPlace):
            "Omnesis reads \(name) again and updates what it already has. Search keeps working. Nothing is deleted."
        case .everything(.fromScratch):
            "Deletes what Omnesis collected from \(name), then imports it again."
        case .only(let content):
            Self.contents(source).first { $0.content == content }.map { PictureCopy.onlyDetail($0, source: name) } ?? ""
        }
    }

    /// Names one stable control per choice.
    var identifier: String {
        switch self {
        case .everything(let mode): "source-read-again-\(mode.rawValue)"
        case .only(let content): "source-read-again-\(content.rawValue)"
        }
    }

    func start(sourceId: String, admin: AdminClient) async throws {
        switch self {
        case .everything(let mode): _ = try await admin.resyncSource(sourceId: sourceId, mode: mode)
        case .only(let content): _ = try await admin.resyncSource(sourceId: sourceId, content: content)
        }
    }
}

/// Asks how to read a source again. A sheet, because a native confirmation shows at most three buttons and a
/// source can have four ways besides Cancel.
struct DesktopSourceResyncSheet: View {
    let source: DesktopSource
    let name: String
    let start: (DesktopSourceResync) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var chosen: DesktopSourceResync?

    var body: some View {
        let choices = DesktopSourceResync.choices(source)
        let selected = chosen ?? choices.first
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            Text("Read \(name) again?").font(DesktopDesignTokens.Typography.section)
                .fixedSize(horizontal: false, vertical: true)
            if choices.count == 1, let only = choices.first {
                Text(only.detail(source, name: name))
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                ForEach(choices, id: \.self) { row($0, selected: $0 == selected) }
            }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }
                    .buttonStyle(DesktopButtonStyle()).keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("source-read-again-cancel")
                if let selected {
                    Button(selected.deletes ? selected.title : PictureCopy.readAllConfirm, role: selected.deletes ? .destructive : nil) {
                        dismiss()
                        start(selected)
                    }
                    .buttonStyle(DesktopButtonStyle(primary: !selected.deletes))
                    .accessibilityIdentifier("source-read-again-start")
                }
            }
        }
        .padding(DesktopDesignTokens.Space.large)
        .frame(width: 460)
    }

    private func row(_ choice: DesktopSourceResync, selected: Bool) -> some View {
        let detail = choice.detail(source, name: name)
        return Button { chosen = choice } label: {
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                    .font(.system(size: 16)).foregroundStyle(selected ? DesktopTheme.accent : DesktopTheme.decorative)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(choice.title).font(DesktopDesignTokens.Typography.body.weight(.medium))
                        .foregroundStyle(choice.deletes && selected ? DesktopTheme.danger : DesktopTheme.ink)
                    Text(detail).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("\(choice.title). \(detail)"))
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier(choice.identifier)
    }
}
