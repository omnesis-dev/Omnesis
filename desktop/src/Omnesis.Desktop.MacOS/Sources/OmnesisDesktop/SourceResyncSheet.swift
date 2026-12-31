// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// What to read again: everything, in one of two ways, or one kind of content, which never deletes.
enum DesktopSourceResync: Hashable {
    case everything(SourceResyncMode)
    case only(ResyncContent)

    /// The ways the gateway lists for `source`, the ones that keep everything first.
    static func choices(_ source: DesktopSource, on device: String? = nil) -> [Self] {
        let modes = Self.modes(source, on: device)
        // Computers that share what they collect read one kind of content again together.
        var choices = device == nil || source.multiDeviceMode == "partitioned" ? contents(source).map { Self.only($0.content) } : []
        if modes.contains(.inPlace) { choices.insert(.everything(.inPlace), at: 0) }
        if modes.contains(.fromScratch) { choices.append(.everything(.fromScratch)) }
        return choices
    }

    /// The ways to read all of it again, or what only `device` collects: one that shares its records has none
    /// of its own to delete, and one that takes turns has nothing of its own to read.
    static func modes(_ source: DesktopSource, on device: String? = nil) -> [SourceResyncMode] {
        let modes = SourceResyncMode.allCases.filter { (source.resyncModes ?? []).contains($0.rawValue) }
        guard device != nil else { return modes }
        switch source.multiDeviceMode {
        case "partitioned": return modes
        case "replicated": return modes.filter { $0 == .inPlace }
        default: return []
        }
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

    func start(sourceId: String, on device: String? = nil, admin: AdminClient) async throws {
        switch self {
        case .everything(let mode):
            if let device {
                _ = try await admin.resyncSourceMember(sourceId: sourceId, deviceId: device, mode: mode)
                return
            }
            _ = try await admin.resyncSource(sourceId: sourceId, mode: mode)
        case .only(let content): _ = try await admin.resyncSource(sourceId: sourceId, content: content, deviceId: device)
        }
    }
}

/// The one computer to read a source again on.
struct DesktopSourceResyncMember: Equatable {
    let id: String
    /// As a sentence names it.
    let name: String
}

/// The question before a source is read again: a native confirmation, or the sheet once Image Understanding adds
/// kinds of content that can be read on their own.
private struct DesktopSourceResyncQuestion: ViewModifier {
    @Environment(DesktopStore.self) private var store
    @Binding var source: DesktopSource?
    let member: DesktopSourceResyncMember?
    let name: @MainActor (DesktopSource) -> String
    let start: @MainActor (DesktopSource, DesktopSourceResync) -> Void

    /// What is read again, as a sentence names it.
    private func whole(_ source: DesktopSource) -> String {
        name(source) + (member.map { " on \($0.name)" } ?? "")
    }

    func body(content: Content) -> some View {
        let sheet = store.imageUnderstanding
        let place = member.map { " on \($0.name)" } ?? ""
        return content
            .confirmationDialog(
                "Read \(source.map { name($0) } ?? "this source") again\(place)?",
                isPresented: Binding(get: { !sheet && source != nil }, set: { if !$0 { source = nil } }),
                presenting: source
            ) { source in
                let modes = DesktopSourceResync.modes(source, on: member?.id)
                if modes.contains(.inPlace) { Button("Update What’s Here") { start(source, .everything(.inPlace)) } }
                if modes.contains(.fromScratch) {
                    Button("Delete and Start Over", role: .destructive) { start(source, .everything(.fromScratch)) }
                }
                Button("Cancel", role: .cancel) {}
            } message: { source in
                Text(DesktopSourceResync.modes(source, on: member?.id).contains(.fromScratch)
                    ? "Updating keeps everything and search keeps working. Starting over deletes what Omnesis collected from "
                    + "\(whole(source)), then imports it again."
                    : "Omnesis reads \(whole(source)) again and updates what it already has. Nothing is deleted.")
            }
            .sheet(item: Binding(get: { sheet ? source : nil }, set: { source = $0 })) { source in
                DesktopSourceResyncSheet(source: source, name: name(source), member: member) { start(source, $0) }
            }
            // What a source can read again on its own comes and goes with it.
            .onChange(of: sheet) { Task { await store.refresh() } }
    }
}

extension View {
    /// Asks how to read `source` again while there is one, and calls `start` with the answer.
    func asksToReadAgain(
        _ source: Binding<DesktopSource?>, on member: DesktopSourceResyncMember? = nil,
        name: @escaping @MainActor (DesktopSource) -> String,
        start: @escaping @MainActor (DesktopSource, DesktopSourceResync) -> Void
    ) -> some View {
        modifier(DesktopSourceResyncQuestion(source: source, member: member, name: name, start: start))
    }
}

/// Asks how to read a source again. A sheet, because a native confirmation shows at most three buttons and a
/// source can have four ways besides Cancel.
struct DesktopSourceResyncSheet: View {
    let source: DesktopSource
    let name: String
    var member: DesktopSourceResyncMember?
    let start: (DesktopSourceResync) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var chosen: DesktopSourceResync?

    var body: some View {
        let choices = DesktopSourceResync.choices(source, on: member?.id)
        let selected = chosen ?? choices.first
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            Text("Read \(name) again\(place)?").font(DesktopDesignTokens.Typography.section)
                .fixedSize(horizontal: false, vertical: true)
            if choices.count == 1, let only = choices.first {
                Text(only.detail(source, name: name + place))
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
                    Button((selected.deletes ? selected.title : PictureCopy.readAllConfirm).asButtonTitle, role: selected.deletes ? .destructive : nil) {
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

    private var place: String {
        member.map { " on \($0.name)" } ?? ""
    }

    private func row(_ choice: DesktopSourceResync, selected: Bool) -> some View {
        let detail = choice.detail(source, name: name + place)
        return Button { chosen = choice } label: {
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                DesktopRadioMark(selected: selected)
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
