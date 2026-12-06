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

/// What a page needs to show a source: its name, its unit noun and its art, read from descriptors.
struct DesktopSourceIdentity: Equatable {
    let type: String
    let name: String
    let art: DesktopIdentityArt

    /// Resolves a document's `sourceId` (a source instance id or `type:account`) through the
    /// configured sources and their descriptors. Unknown sources keep a neutral symbol.
    static func resolve(sourceId: String, sources: [DesktopSource], descriptors: [DesktopDescriptor]) -> DesktopSourceIdentity {
        let type = sources.first(where: { $0.id == sourceId })?.type ?? sourceTypeOf(sourceId)
        return resolve(type: type, descriptors: descriptors)
    }

    static func resolve(type: String, descriptors: [DesktopDescriptor]) -> DesktopSourceIdentity {
        if let descriptor = descriptors.first(where: { $0.id == type }) {
            return DesktopSourceIdentity(type: type, name: descriptor.name, art: descriptor.art)
        }
        let readable = type.replacingOccurrences(of: "-", with: " ").replacingOccurrences(of: "_", with: " ")
        return DesktopSourceIdentity(type: type, name: readable.prefix(1).uppercased() + readable.dropFirst(), art: DesktopIdentityArt(symbol: "doc.text"))
    }
}

extension DesktopStore {
    func sourceIdentity(_ sourceId: String) -> DesktopSourceIdentity {
        DesktopSourceIdentity.resolve(sourceId: sourceId, sources: sources, descriptors: descriptors)
    }
}

// MARK: - Dates

enum DesktopFriendlyDate {
    static func parse(_ iso: String?) -> Date? {
        guard let iso, !iso.isEmpty else { return nil }
        return NotesTime.date(fromISO: iso)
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
            while let found = result[searchRange].range(of: term, options: [.caseInsensitive, .diacriticInsensitive]) {
                result[found].inlinePresentationIntent = .stronglyEmphasized
                result[found].foregroundColor = DesktopTheme.ink
                result[found].backgroundColor = DesktopTheme.accent.opacity(0.16)
                searchRange = found.upperBound ..< result.endIndex
            }
        }
        return result
    }

    /// Collapses whitespace so a snippet reads as one paragraph.
    static func snippet(_ text: String) -> String {
        text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
}

// MARK: - Failures

enum DesktopPlainFailure {
    /// One plain sentence for a failed request. The gateway's own human message is kept when it
    /// has one; everything else is logged and replaced by `fallback`.
    static func message(_ error: Error, fallback: String) -> String {
        desktopLibraryLog.error("Library request failed: \(String(describing: error), privacy: .private)")
        if let gateway = error as? GatewayClient.Error {
            switch gateway {
            case .unauthorized: return "This Mac is no longer signed in to your library."
            case .forbidden: return "This Mac does not have permission to do that."
            default: break
            }
        }
        if case .refusal(let status, _, _)? = error as? DesktopAPIError {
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
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if let art { DesktopIdentityIcon(art: art, size: 16) }
                else if let symbol { Image(systemName: symbol).font(.system(size: 11, weight: .semibold)).accessibilityHidden(true) }
                Text(title).font(DesktopDesignTokens.Typography.secondary.weight(.medium)).lineLimit(1)
            }
            .padding(.horizontal, 10).frame(height: 28)
            .foregroundStyle(selected ? DesktopTheme.accent : DesktopTheme.ink)
            .background(selected ? DesktopTheme.accent.opacity(0.14) : hovered ? DesktopTheme.hover : DesktopTheme.elevated, in: Capsule())
            .overlay(Capsule().strokeBorder(selected ? DesktopTheme.accent.opacity(0.55) : DesktopTheme.border))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
        .accessibilityLabel(title)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// A large rounded search field that submits on Return.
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
            TextField(prompt, text: $text).textFieldStyle(.plain).font(.system(size: 16))
                .focused(focused).onSubmit(onSubmit)
                .accessibilityLabel(prompt).accessibilityIdentifier(identifier)
            if !text.isEmpty {
                Button { text = "" } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(DesktopTheme.decorative)
                }.buttonStyle(.plain).accessibilityLabel("Clear")
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).frame(height: 40)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium).strokeBorder(
            focused.wrappedValue ? DesktopTheme.accent.opacity(0.7) : DesktopTheme.border, lineWidth: focused.wrappedValue ? 2 : 1
        ))
    }
}

/// A trailing "⋯" menu for a row.
struct DesktopRowMenu<Content: View>: View {
    let label: String
    @ViewBuilder var content: () -> Content

    var body: some View {
        Menu(content: content) {
            Image(systemName: "ellipsis.circle").font(.system(size: 15)).foregroundStyle(DesktopTheme.secondary)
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

/// Copies `value` to the clipboard and shows a check for a moment.
struct DesktopCopyButton: View {
    let title: String
    let value: String
    @State private var copied = false

    var body: some View {
        Button {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(value, forType: .string)
            copied = true
            Task { try? await Task.sleep(for: .seconds(2))
                copied = false
            }
        } label: {
            Label(copied ? "Copied" : title, systemImage: copied ? "checkmark" : "doc.on.doc")
        }.buttonStyle(DesktopButtonStyle())
    }
}
