// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import SwiftUI

/// An answer's Markdown: headings, nested lists, quotes, tables and code with a copy button.
struct DesktopAnswerText: View {
    let text: String
    @State private var blocks: [DesktopAnswerBlock] = []
    @State private var inlineText: [String: AttributedString] = [:]
    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                blockView(block)
            }
        }.font(DesktopDesignTokens.Typography.body).lineSpacing(4).frame(maxWidth: .infinity, alignment: .leading)
            .tint(DesktopTheme.primary)
            .environment(\.openURL, OpenURLAction { url in DesktopAnswerBlock.allowsLink(url) ? .systemAction : .handled })
            .task(id: text) {
                let value = text
                // Streaming updates must not parse a long answer on the main actor.
                let worker = Task.detached(priority: .userInitiated) { DesktopPreparedAnswer(value) }
                let parsed = await withTaskCancellationHandler(operation: { await worker.value }, onCancel: { worker.cancel() })
                guard !Task.isCancelled else { return }
                inlineText = parsed.inline
                blocks = parsed.blocks
            }
    }

    @ViewBuilder private func blockView(_ block: DesktopAnswerBlock) -> some View {
        switch block {
        case .paragraph(let raw):
            inline(raw).fixedSize(horizontal: false, vertical: true)
        case .heading(let raw):
            inline(raw).font(DesktopDesignTokens.Typography.section).accessibilityAddTraits(.isHeader)
                .padding(.top, DesktopDesignTokens.Space.small)
        case .bullet(let raw, let depth):
            listItem(marker: depth.isMultiple(of: 2) ? "•" : "◦", raw: raw, depth: depth)
        case .numbered(let number, let raw, let depth):
            listItem(marker: number + ".", raw: raw, depth: depth)
        case .quote(let raw):
            inline(raw).foregroundStyle(DesktopTheme.secondary)
                .padding(.vertical, DesktopDesignTokens.Space.small).padding(.horizontal, DesktopDesignTokens.Space.medium)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(DesktopTheme.panel, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
        case .rule:
            Rectangle().fill(DesktopTheme.separator).frame(height: 1).padding(.vertical, DesktopDesignTokens.Space.xSmall)
        case .code(let raw, let language):
            DesktopAnswerCode(code: raw, language: language)
        case .table(let header, let rows):
            DesktopAnswerTable(header: header.map(inline), rows: rows.map { $0.map(inline) })
        }
    }

    private func listItem(marker: String, raw: String, depth: Int) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.small) {
            Text(marker).foregroundStyle(DesktopTheme.secondary).monospacedDigit()
                .frame(minWidth: 14, alignment: .trailing)
            inline(raw).fixedSize(horizontal: false, vertical: true)
        }.padding(.leading, CGFloat(depth) * 20)
    }

    private func inline(_ raw: String) -> Text {
        Text(inlineText[raw] ?? AttributedString(raw))
    }
}

/// Fenced code, kept literal, with its language and a copy button.
private struct DesktopAnswerCode: View {
    let code: String
    let language: String
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(language.isEmpty ? "Text" : language).font(DesktopDesignTokens.Typography.caption.weight(.medium))
                    .foregroundStyle(DesktopTheme.tertiary)
                Spacer()
                Button {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(code, forType: .string)
                    copied = true
                } label: {
                    Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .font(DesktopDesignTokens.Typography.caption.weight(.medium))
                }
                .buttonStyle(.borderless).foregroundStyle(DesktopTheme.secondary).help("Copy this code")
                .task(id: copied) {
                    guard copied else { return }
                    try? await Task.sleep(for: .seconds(1.5))
                    copied = false
                }
            }.padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.top, DesktopDesignTokens.Space.small)
            ScrollView(.horizontal) {
                Text(code).font(.system(size: 13, design: .monospaced)).textSelection(.enabled)
                    .padding(DesktopDesignTokens.Space.medium).fixedSize(horizontal: true, vertical: false)
            }
        }
        .background(DesktopTheme.panel, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium).strokeBorder(DesktopTheme.border))
    }
}

/// A Markdown table: a bold header row over hairline-separated rows. Its frame hugs the columns, and only a
/// table wider than the answer scrolls sideways inside a full-width frame.
private struct DesktopAnswerTable: View {
    let header: [Text]
    let rows: [[Text]]

    var body: some View {
        ViewThatFits(in: .horizontal) {
            // Laid out at its natural width, exactly as the sideways scroller lays it out.
            framed(grid.fixedSize(horizontal: true, vertical: false))
            framed(ScrollView(.horizontal) { grid })
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func framed(_ content: some View) -> some View {
        content
            .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium).strokeBorder(DesktopTheme.border))
    }

    private var grid: some View {
        Grid(alignment: .leading, horizontalSpacing: DesktopDesignTokens.Space.large, verticalSpacing: 0) {
            GridRow {
                ForEach(header.indices, id: \.self) { column in
                    header[column].font(DesktopDesignTokens.Typography.secondary.weight(.semibold))
                        .padding(.vertical, DesktopDesignTokens.Space.small)
                }
            }
            ForEach(rows.indices, id: \.self) { row in
                Divider().gridCellUnsizedAxes(.horizontal)
                GridRow {
                    ForEach(rows[row].indices, id: \.self) { column in
                        rows[row][column].font(DesktopDesignTokens.Typography.secondary)
                            .frame(maxWidth: 320, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                            .padding(.vertical, DesktopDesignTokens.Space.small)
                    }
                }
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, DesktopDesignTokens.Space.xSmall)
    }
}

struct DesktopPreparedAnswer: Sendable {
    let blocks: [DesktopAnswerBlock]
    var inline: [String: AttributedString] = [:]
    init(_ text: String) {
        blocks = DesktopAnswerBlock.parse(text)
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        func prepare(_ raw: String) {
            guard inline[raw] == nil else { return }
            var value = (try? AttributedString(markdown: raw, options: options)) ?? AttributedString(raw)
            let linkRanges = value.runs.compactMap { run in run.link == nil ? nil : run.range }
            for range in linkRanges {
                value[range].underlineStyle = .single
            }
            inline[raw] = value
        }
        for block in blocks {
            guard !Task.isCancelled else { return }
            switch block {
            case .paragraph(let value), .heading(let value), .bullet(let value, _), .quote(let value), .numbered(_, let value, _):
                prepare(value)
            case .table(let header, let rows):
                for cell in header + rows.flatMap({ $0 }) where !cell.isEmpty {
                    prepare(cell)
                }
            case .code, .rule: continue
            }
        }
    }
}
