// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The resyncs of a source's pictures or PDFs alone that are under way, each
/// with its Stop, and those that stopped early, each with a second try.
@available(iOS 17.0, *)
struct SourceContentPassSection: View {
    let source: SourceRecord
    let name: String
    let busy: Bool
    let outcome: ActionOutcome?
    let onStop: (ResyncContent) -> Void
    let onRetry: (ResyncContent) -> Void

    private var passes: [SourceContentPass] {
        source.contentPasses.filter(\.isOpen)
    }

    var body: some View {
        if !passes.isEmpty || outcome != nil {
            Section {
                ForEach(passes, id: \.content, content: row)
            } footer: {
                if let outcome { GroupedOutcome(outcome) }
            }
            .groupedRows()
        }
    }

    private func row(_ pass: SourceContentPass) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.md) {
            VStack(alignment: .leading, spacing: 2) {
                Text(pass.title).foregroundStyle(Theme.textPrimary)
                let lines = pass.lines(paused: !source.enabled)
                ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                    Text(line)
                        .font(.footnote)
                        .foregroundStyle(pass.state == .failed && index == 0 ? Theme.warning : Theme.textSecondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            if pass.state == .running, source.enabled { ProgressView().controlSize(.small) }
            if let title = pass.buttonTitle {
                Button(title) { pass.canStop ? onStop(pass.content) : onRetry(pass.content) }
                    .buttonStyle(.borderless)
                    .foregroundStyle(Theme.accent)
                    .disabled(busy)
                    .fixedSize()
                    .accessibilityLabel(pass.buttonLabel(source: name))
                    .accessibilityIdentifier("source.contentPass.\(pass.content.rawValue).button")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("source.contentPass.\(pass.content.rawValue)")
    }
}

#if DEBUG
@available(iOS 17.0, *)
enum SourceContentPassPreview {
    /// One source per state a pass can be in.
    static let sources: [SourceRecord] = [
        source([SourceContentPass(content: .pictures, state: .waiting)]),
        source([
            SourceContentPass(content: .pictures, state: .running, seen: 1840, added: 212),
            SourceContentPass(
                content: .pdfs, state: .failed, seen: 31, added: 4, failed: 3, gone: 1, reason: "The service stopped answering."
            ),
        ]),
        source([SourceContentPass(content: .pdfs, state: .running, seen: 220, added: 9, whole: true)]),
        source([SourceContentPass(content: .pdfs, state: .running, seen: 220, added: 9)], enabled: false),
    ]

    private static func source(_ passes: [SourceContentPass], enabled: Bool = true) -> SourceRecord {
        var record = SourceRecord(
            id: "onedrive:example", type: "onedrive", accountId: "example", deviceId: "dev_mac", enabled: enabled
        )
        record.contentPasses = passes
        return record
    }

    static var page: some View {
        Form {
            ForEach(Array(sources.enumerated()), id: \.offset) { _, source in
                SourceContentPassSection(
                    source: source, name: "OneDrive", busy: false, outcome: nil, onStop: { _ in }, onRetry: { _ in }
                )
            }
        }
        .groupedPage()
    }
}

@available(iOS 17.0, *)
#Preview("Content passes — every state") { SourceContentPassPreview.page }
#endif
#endif
