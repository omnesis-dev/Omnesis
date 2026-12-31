// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Omnesis
import SwiftUI

private struct DesktopLibraryLinkKey: EnvironmentKey { static let defaultValue: ((URL) -> Bool)? = nil }

extension EnvironmentValues {
    /// Opens the library's own document for a link in the text; false when the library has none.
    var desktopLibraryLink: ((URL) -> Bool)? {
        get { self[DesktopLibraryLinkKey.self] }
        set { self[DesktopLibraryLinkKey.self] = newValue }
    }
}

/// An answer's Markdown: headings, nested lists, quotes, tables and code with a copy button.
struct DesktopAnswerText: View {
    let text: String
    /// Prints the address of every link and image after its text, for text nobody has vouched for.
    var showsDestinations = false
    var streaming = false
    @State private var parse = DesktopAnswerParse()
    @Environment(\.askTranscriptTextRegistration) private var transcriptRow
    @Environment(\.desktopLibraryLink) private var libraryLink

    var body: some View {
        // Asks for the text on every render. Several deltas can land in one frame, and a change handler
        // keyed on the text may see only some of them, which would leave the end of an answer unparsed.
        let _ = parse.want(text, showsDestinations: showsDestinations, streaming: streaming)
        let _ = transcriptRow.map { $0.rows.register(parse, text: text, for: $0.rowID) }
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            ForEach(Array(parse.blocks.enumerated()), id: \.offset) { _, block in
                blockView(block)
            }
        }.font(DesktopDesignTokens.Typography.body).lineSpacing(4).frame(maxWidth: .infinity, alignment: .leading)
            .transaction { if streaming { $0.animation = nil } }
            .tint(DesktopTheme.primary)
            .environment(\.openURL, OpenURLAction { url in
                libraryLink?(url) != true && ItemAddress.isFollowed(url) ? .systemAction : .handled
            })
            .onDisappear { parse.cancel() }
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
        Text(parse.inline[raw] ?? AttributedString(raw))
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

/// The answer's parsed Markdown, kept up with its text. Parsing runs off the main actor, one parse at a time,
/// and repeats until the parsed text is the latest text asked for, so the last delta of a stream is always shown.
@MainActor @Observable
final class DesktopAnswerParse {
    private struct Request: Equatable, Sendable {
        let text: String
        let showsDestinations: Bool
    }

    // Publish blocks and their attributes together. Otherwise a view can render a new block
    // with the previous lookup table, briefly exposing raw markup and changing its height.
    private var rendered: (request: Request, answer: DesktopPreparedAnswer)?
    var blocks: [DesktopAnswerBlock] { rendered?.answer.blocks ?? [] }
    var inline: [String: AttributedString] { rendered?.answer.inline ?? [:] }
    var parsed: String? { rendered?.request.text }
    @ObservationIgnored private var wanted: Request?
    @ObservationIgnored private var nextFrame: ContinuousClock.Instant?
    @ObservationIgnored private var worker: Task<Void, Never>?

    /// Draw the first fragment immediately. Batch subsequent deltas on a fixed cadence,
    /// never a debounce that waits for a pause in the stream.
    func want(_ text: String, showsDestinations: Bool = false, streaming: Bool = false) {
        let request = Request(text: text, showsDestinations: showsDestinations)
        guard wanted != request else { return }
        wanted = request
        guard worker == nil, rendered?.request != request else { return }
        worker = Task { [weak self] in await self?.catchUp(streaming: streaming) }
    }

    func cancel() {
        worker?.cancel()
        worker = nil
        wanted = nil
        nextFrame = nil
    }

    /// Resolves once the newest asked-for text is parsed, including before a history page restores its viewport.
    func settled() async {
        await worker?.value
    }

    private func catchUp(streaming: Bool) async {
        // A cancelled worker can finish after the same row has appeared with a new worker.
        defer { if !Task.isCancelled { worker = nil } }
        while wanted != rendered?.request, !Task.isCancelled {
            if streaming, let nextFrame, nextFrame > .now {
                do { try await Task.sleep(until: nextFrame, clock: .continuous) } catch { return }
            }
            guard let request = wanted, request != rendered?.request, !Task.isCancelled else { return }
            let previous = rendered?.answer
            let prepared = await Task.detached(priority: .userInitiated) {
                DesktopPreparedAnswer(request.text, showsDestinations: request.showsDestinations, previous: previous)
            }.value
            guard !Task.isCancelled else { return }
            rendered = (request, prepared)
            nextFrame = ContinuousClock.now + .milliseconds(40)
        }
    }
}

struct DesktopPreparedAnswer: Sendable {
    let blocks: [DesktopAnswerBlock]
    var inline: [String: AttributedString] = [:]
    private let showsDestinations: Bool

    init(_ text: String, showsDestinations: Bool = false, previous: Self? = nil) {
        self.showsDestinations = showsDestinations
        blocks = DesktopAnswerBlock.parse(showsDestinations ? withoutDirectionControls(text) : text)
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        func prepare(_ raw: String) {
            guard inline[raw] == nil else { return }
            // Only carry forward blocks still in this answer, with the same link policy.
            if let previous, previous.showsDestinations == showsDestinations, let cached = previous.inline[raw] {
                inline[raw] = cached
                return
            }
            var value = (try? AttributedString(markdown: raw, options: options)) ?? AttributedString(raw)
            if showsDestinations { value = markdownShowingDestinations(value) }
            let links = value.runs.compactMap { run in run.link.map { (run.range, $0) } }
            for (range, url) in links {
                if ItemAddress.isFollowed(url) {
                    value[range].underlineStyle = .single
                } else {
                    // Like the portal, a link the app does not open reads as its own text, not as a dead link.
                    value[range].link = nil
                }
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
