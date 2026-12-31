// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Omnesis
import os
import SwiftUI

// Small pieces the library pages share: source identity for a document, friendly dates, avatars,
// highlighted snippets and plain failure sentences.

let desktopLibraryLog = Logger(subsystem: "dev.omnesis.desktop", category: "library")

// MARK: - Source identity

/// What a page needs to show a source: its name, its art and the provider's noun for one item.
/// ``DesktopSourceCatalog`` resolves it; every page reads it through the store.
struct DesktopSourceIdentity: Equatable {
    let type: String
    let name: String
    let art: DesktopIdentityArt
    var unitName: String?
}

extension DesktopStore {
    /// A document's or a row's source, by its id (a source instance id or `type:account`).
    func sourceIdentity(_ sourceId: String, sourceType: String? = nil) -> DesktopSourceIdentity {
        sourceArtwork.catalog.identity(sourceId: sourceId, sourceType: sourceType)
    }

    /// A source family, by its type.
    func sourceIdentity(type: String) -> DesktopSourceIdentity {
        sourceArtwork.catalog.identity(type: type)
    }
}

// MARK: - Dates

enum DesktopFriendlyDate {
    static func parse(_ iso: String?) -> Date? {
        guard let iso, !iso.isEmpty else { return nil }
        // List layout can ask for hundreds of dates in one pass. The value-style parser
        // avoids allocating one or two ICU formatters for each visible timestamp.
        let format = Date.ISO8601FormatStyle(includingFractionalSeconds: iso.contains("."))
        return (try? format.parse(iso)) ?? NotesTime.date(fromISO: iso)
    }

    static func date(milliseconds: Int64?) -> Date? {
        milliseconds.map { Date(timeIntervalSince1970: Double($0) / 1000) }
    }

    /// "Today, 14:05", "Yesterday", "Tuesday", "3 Mar", "3 Mar 2024".
    static func short(_ date: Date?, now: Date = Date()) -> String? {
        guard let date else { return nil }
        let calendar = Calendar.current
        if calendar.isDate(date, inSameDayAs: now) {
            return "Today, " + date.formatted(date: .omitted, time: .shortened)
        }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) {
            return "Yesterday"
        }
        if let days = calendar.dateComponents([.day], from: date, to: now).day, days >= 0, days < 7 {
            return date.formatted(.dateTime.weekday(.wide))
        }
        if calendar.component(.year, from: date) == calendar.component(.year, from: now) {
            return date.formatted(.dateTime.day().month(.abbreviated))
        }
        return date.formatted(.dateTime.day().month(.abbreviated).year())
    }

    /// "18 Dec 2026" for a day kept as "2026-12-18", and "Dec 2026" for a month kept as "2026-12".
    static func plainDay(_ day: String) -> String {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 2 || parts.count == 3 else { return day }
        // Midday, so that no clock change moves it to another day.
        let components = DateComponents(year: parts[0], month: parts[1], day: parts.count == 3 ? parts[2] : 15, hour: 12)
        guard let date = Calendar(identifier: .gregorian).date(from: components) else { return day }
        let month = Date.FormatStyle.dateTime.month(.abbreviated).year()
        return date.formatted(parts.count == 3 ? month.day() : month)
    }

    /// "just now", "5 minutes ago", "3 days ago".
    static func relative(_ date: Date?, now: Date = Date()) -> String? {
        guard let date else { return nil }
        if abs(now.timeIntervalSince(date)) < 60 { return "just now" }
        return RelativeDateTimeFormatter().localizedString(for: date, relativeTo: now)
    }

    /// "Today", "Yesterday" or a full date, for day headings.
    static func day(_ date: Date, now: Date = Date()) -> String {
        let calendar = Calendar.current
        if calendar.isDate(date, inSameDayAs: now) { return "Today" }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) {
            return "Yesterday"
        }
        return date.formatted(.dateTime.weekday(.wide).day().month(.wide))
    }
}

// MARK: - Avatars

/// A round avatar with a person's initials on a colour derived from their name.
struct DesktopAvatar: View {
    let name: String
    var size: CGFloat = 32
    var highlighted = false

    var body: some View {
        Text(Self.initials(name))
            .font(.system(size: size * 0.38, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(Self.color(name).gradient, in: Circle())
            .overlay(Circle().strokeBorder(highlighted ? DesktopTheme.accent : .clear, lineWidth: 2))
            .accessibilityHidden(true)
    }

    static func initials(_ name: String) -> String {
        let words = name.split(whereSeparator: { $0 == " " || $0 == "." || $0 == "@" || $0 == "_" }).filter { $0.first?.isLetter == true }
        let letters = words.prefix(2).compactMap(\.first).map { String($0).uppercased() }
        if letters.isEmpty { return name.first.map { String($0).uppercased() } ?? "?" }
        return letters.joined()
    }

    private static let palette: [(Double, Double, Double)] = [
        (0.30, 0.47, 0.78), (0.20, 0.55, 0.48), (0.63, 0.40, 0.20), (0.55, 0.36, 0.67),
        (0.71, 0.33, 0.40), (0.24, 0.52, 0.63), (0.48, 0.50, 0.24), (0.42, 0.42, 0.50),
    ]

    static func color(_ name: String) -> Color {
        let hash = name.unicodeScalars.reduce(UInt32(5381)) { ($0 &* 33) &+ $1.value }
        let value = palette[Int(hash % UInt32(palette.count))]
        return Color(.sRGB, red: value.0, green: value.1, blue: value.2)
    }
}

// MARK: - Highlighted text

enum DesktopHighlight {
    /// The query's words, without search operators, for highlighting matches in a snippet.
    static func terms(_ query: String) -> [String] {
        query.split(whereSeparator: \.isWhitespace).map(String.init)
            .filter { !$0.contains(":") }
            .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "\"'()*")) }
            .filter { $0.count >= 2 }
    }

    static func attributed(_ text: String, terms: [String]) -> AttributedString {
        var result = AttributedString(text)
        for term in terms {
            var searchRange = result.startIndex ..< result.endIndex
            while let found = result[searchRange].range(of: term, options: matchOptions) {
                result[found].inlinePresentationIntent = .stronglyEmphasized
                result[found].foregroundColor = DesktopTheme.ink
                result[found].backgroundColor = DesktopTheme.accent.opacity(0.16)
                searchRange = found.upperBound ..< result.endIndex
            }
        }
        return result
    }

    /// Some indexed chunks begin with a Markdown title and labelled fields above a divider.
    /// Prefer the body, keeping any field that explains a match absent from the body.
    static func snippet(_ text: String, terms: [String]) -> String {
        let lines = text.split(whereSeparator: \.isNewline).map {
            $0.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        }.filter { !$0.isEmpty }
        guard let first = lines.first, first.hasPrefix("# "), let divider = lines.firstIndex(of: "---"), divider > 1 else {
            return excerpt(lines.joined(separator: " "), terms: terms)
        }
        var fields = [String(first.dropFirst(2))]
        for line in lines[1 ..< divider] {
            let field = line.dropFirst(2)
            guard line.hasPrefix("**"), let end = field.range(of: ":**"), end.lowerBound > field.startIndex,
                  !field[..<end.lowerBound].contains("*") else {
                return excerpt(lines.joined(separator: " "), terms: terms)
            }
            fields.append("\(field[..<end.lowerBound]):\(field[end.upperBound...])")
        }
        let body = lines.dropFirst(divider + 1).joined(separator: " ")
        if body.isEmpty { return excerpt(fields.joined(separator: " · "), terms: terms) }
        let missing = terms.filter { body.range(of: $0, options: matchOptions) == nil }
        let matches = fields.filter { field in missing.contains { field.range(of: $0, options: matchOptions) != nil } }
        return excerpt((matches + [body]).joined(separator: " · "), terms: terms)
    }

    private static let matchOptions: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]

    /// Leave enough context for a two-line row, even for a match late in the chunk.
    private static func excerpt(_ text: String, terms: [String]) -> String {
        let phrase = terms.joined(separator: " ")
        let match = text.range(of: phrase, options: matchOptions)?.lowerBound ??
            terms.compactMap { text.range(of: $0, options: matchOptions)?.lowerBound }.min()
        var start = text.startIndex
        if let match, text.distance(from: start, to: match) > 60 {
            start = text.index(match, offsetBy: -36)
            if let space = text[..<start].suffix(16).lastIndex(of: " ") { start = text.index(after: space) }
        }
        let visible = text[start...].prefix(240)
        return (start == text.startIndex ? "" : "…") + String(visible) + (visible.endIndex == text.endIndex ? "" : "…")
    }
}

// MARK: - Failures

enum DesktopPlainFailure {
    /// One plain sentence for a failed request. The gateway's own human message is kept when it
    /// has one; everything else is logged and replaced by `fallback`.
    static func message(_ error: Error, fallback: String) -> String {
        desktopLibraryLog.error("Library request failed: \(String(describing: error), privacy: .private)")
        let slowDown = "Too many requests. Wait a little before trying again."
        if let gateway = error as? GatewayClient.Error {
            switch gateway {
            case .serverError(429, _): return slowDown
            case .serverError(507, _): return DesktopAPIError.libraryFull
            case .unauthorized: return "This Mac is no longer signed in to your library."
            case .forbidden: return "This Mac does not have permission to do that."
            default: break
            }
        }
        if case .refusal(let status, _, _)? = error as? DesktopAPIError {
            if status == 429 { return slowDown }
            if status == 507 { return error.localizedDescription }
            if status == 401 { return "This Mac is no longer signed in to your library." }
            if status == 403 { return "This Mac does not have permission to do that." }
        }
        if (error as? URLError) != nil { return "Your library can’t be reached right now." }
        return fallback
    }

    static func isCancellation(_ error: Error) -> Bool {
        error is CancellationError || (error as? URLError)?.code == .cancelled
    }
}

// MARK: - Small views

/// A pill-shaped toggle chip with a source icon, used for filters.
struct DesktopFilterChip: View {
    let title: String
    var art: DesktopIdentityArt?
    var symbol: String?
    let selected: Bool
    var removable = false
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if let art { DesktopIdentityIcon(art: art, size: 16) }
                else if let symbol { Image(systemName: symbol).font(.system(size: 11, weight: .semibold)).accessibilityHidden(true) }
                Text(title).font(DesktopDesignTokens.Typography.secondary.weight(.medium)).lineLimit(1)
                if removable {
                    Image(systemName: "xmark").font(.system(size: 9, weight: .semibold)).accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 10).frame(height: removable ? 24 : 28)
            .foregroundStyle(selected ? DesktopTheme.accent : DesktopTheme.ink)
            .background(selected ? DesktopTheme.accent.opacity(0.14) : hovered ? DesktopTheme.hover : DesktopTheme.elevated, in: Capsule())
            .overlay(Capsule().strokeBorder(selected ? DesktopTheme.accent.opacity(0.55) : DesktopTheme.border))
            .frame(height: 28)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
        .accessibilityLabel(title)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// A rounded search field that submits on Return.
struct DesktopSearchField: View {
    let prompt: String
    @Binding var text: String
    var focused: FocusState<Bool>.Binding
    var identifier: String
    let onSubmit: () -> Void

    var body: some View {
        HStack(spacing: DesktopDesignTokens.Space.small) {
            Image(systemName: "magnifyingglass").font(.system(size: 15, weight: .medium)).foregroundStyle(DesktopTheme.secondary)
                .accessibilityHidden(true)
            TextField(prompt, text: $text).textFieldStyle(.plain).font(DesktopDesignTokens.Typography.body)
                .focused(focused).onSubmit(onSubmit)
                .accessibilityLabel(prompt).accessibilityIdentifier(identifier)
            if !text.isEmpty {
                Button { text = "" } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(DesktopTheme.decorative)
                }.buttonStyle(.plain).accessibilityLabel("Clear")
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).frame(height: DesktopDesignTokens.Control.height)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium).strokeBorder(
            focused.wrappedValue ? DesktopTheme.accent.opacity(0.7) : DesktopTheme.border, lineWidth: focused.wrappedValue ? 2 : 1
        ))
    }
}

struct DesktopMoreIcon: View {
    var body: some View {
        Image(systemName: "ellipsis").frame(minWidth: 22, minHeight: 22).contentShape(Rectangle())
    }
}

/// A trailing "⋯" menu for a row.
struct DesktopRowMenu<Content: View>: View {
    let label: String
    @ViewBuilder var content: () -> Content

    var body: some View {
        Menu(content: content) {
            DesktopMoreIcon().font(.system(size: 15)).foregroundStyle(DesktopTheme.secondary)
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .accessibilityLabel(label)
    }
}

/// A one-sentence inline failure with an optional retry for an action the person started.
struct DesktopInlineFailure: View {
    let message: String
    var retryTitle: String?
    var retry: (() -> Void)?

    var body: some View {
        DesktopStatusCard(kind: .failed, title: message) {
            if let retryTitle, let retry { Button(retryTitle, action: retry).buttonStyle(DesktopButtonStyle()) }
        }
    }
}

/// A page that has nothing to show and that asking again would not change, with the way back.
struct DesktopPageUnavailable: View {
    @Environment(\.dismiss) private var dismiss
    let message: String

    var body: some View {
        DesktopStatusCard(kind: .attention, title: message) {
            Button("Go Back") { dismiss() }.buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("page-unavailable-back")
        }
    }
}

/// A command to run elsewhere exactly as it is, with a button that copies it.
struct DesktopCommandCard: View {
    let command: String
    let identifier: String

    var body: some View {
        HStack(spacing: DesktopDesignTokens.Space.regular) {
            Text(verbatim: command).font(.system(size: 17, design: .monospaced)).textSelection(.enabled)
                .accessibilityIdentifier(identifier)
            Spacer()
            DesktopCopyButton(title: "Copy Command", value: command)
        }
        .padding(DesktopDesignTokens.Space.regular)
        .omnesisCard()
    }
}

/// Copies `value` to the clipboard and shows a check for a moment.
struct DesktopCopyButton: View {
    let title: String
    let value: String
    /// Reads the value out with the title, for a place that offers several.
    var speaksValue = false
    /// Asks clipboard managers not to keep the value.
    var secret = false
    @State private var copied = false

    var body: some View {
        let label = copied ? "Copied" : title
        Button {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(value, forType: .string)
            if secret { NSPasteboard.general.setData(Data(), forType: .init("org.nspasteboard.ConcealedType")) }
            copied = true
            Task { try? await Task.sleep(for: .seconds(2))
                copied = false
            }
        } label: {
            Label(label, systemImage: copied ? "checkmark" : "doc.on.doc")
        }.buttonStyle(DesktopButtonStyle()).accessibilityLabel(speaksValue ? "\(label) \(value)" : label)
    }
}
