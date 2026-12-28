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

/// The question before a source is read again: a native confirmation, or the sheet once Image Understanding adds
/// kinds of content that can be read on their own.
private struct DesktopSourceResyncQuestion: ViewModifier {
    @Environment(DesktopStore.self) private var store
    @Binding var source: DesktopSource?
    let name: @MainActor (DesktopSource) -> String
    let start: @MainActor (DesktopSource, DesktopSourceResync) -> Void

    func body(content: Content) -> some View {
        let sheet = store.imageUnderstanding
        return content
            .confirmationDialog(
                "Read \(source.map { name($0) } ?? "this source") again?",
                isPresented: Binding(get: { !sheet && source != nil }, set: { if !$0 { source = nil } }),
                presenting: source
            ) { source in
                let modes = DesktopSourceResync.modes(source)
                if modes.contains(.inPlace) { Button("Update what’s here") { start(source, .everything(.inPlace)) } }
                if modes.contains(.fromScratch) {
                    Button("Delete and start over", role: .destructive) { start(source, .everything(.fromScratch)) }
                }
                Button("Cancel", role: .cancel) {}
            } message: { source in
                Text(DesktopSourceResync.modes(source).contains(.fromScratch)
                    ? "Updating keeps everything and search keeps working. Starting over deletes what Omnesis collected from "
                    + "\(name(source)), then imports it again."
                    : "Omnesis reads \(name(source)) again and updates what it already has. Nothing is deleted.")
            }
            .sheet(item: Binding(get: { sheet ? source : nil }, set: { source = $0 })) { source in
                DesktopSourceResyncSheet(source: source, name: name(source)) { start(source, $0) }
            }
            // What a source can read again on its own comes and goes with it.
            .onChange(of: sheet) { Task { await store.refresh() } }
    }
}

extension View {
    /// Asks how to read `source` again while there is one, and calls `start` with the answer.
    func asksToReadAgain(
        _ source: Binding<DesktopSource?>, name: @escaping @MainActor (DesktopSource) -> String,
        start: @escaping @MainActor (DesktopSource, DesktopSourceResync) -> Void
    ) -> some View {
        modifier(DesktopSourceResyncQuestion(source: source, name: name, start: start))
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
