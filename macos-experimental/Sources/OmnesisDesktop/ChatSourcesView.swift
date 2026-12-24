// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Omnesis
import SwiftUI
import UniformTypeIdentifiers

/// The conversation's citations as a timeline, the same one the portal and the phone apps show beside an
/// answer: the cited documents and records in date order under day headings, each on a rail tinted with its
/// source's colour, with the words quoted from it and the agent's note. Choosing a document opens it on its own
/// page.
struct DesktopChatSourcesView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(AgentCoordinator.self) private var engine
    @Environment(DesktopSourceArtwork.self) private var artwork
    @Environment(AskNavigation.self) private var navigation
    /// Closes sources the person opened; docked sources have none, as on the portal.
    let close: (() -> Void)?
    /// The small pictures of the cited documents that have one, and the documents already looked up.
    @State private var pictures: [String: DocumentPreview] = [:]
    @State private var asked: Set<String> = []

    var body: some View {
        let events = AgentTimelineBuilder.buildUnifiedTimeline(
            byDoc: engine.trailAnnotations.byDoc, records: engine.recordCitations
        )
        VStack(alignment: .leading, spacing: 0) {
            // Sources the person opened carry a heading and a close button; docked ones stand on their own.
            if let close {
                HStack {
                    Text("Sources").font(DesktopDesignTokens.Typography.body.weight(.semibold))
                        .accessibilityIdentifier("chat-sources-title").accessibilityAddTraits(.isHeader)
                    Spacer()
                    Button("Close sources", systemImage: "xmark", action: close).labelStyle(.iconOnly)
                        .buttonStyle(DesktopButtonStyle(iconOnly: true)).help("Close sources")
                        .accessibilityIdentifier("chat-sources-close")
                }.padding(.horizontal, DesktopDesignTokens.Space.regular).padding(.vertical, DesktopDesignTokens.Space.small)
            }
            ScrollView {
                if events.isEmpty {
                    Text("Documents an answer cites appear here.")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.tertiary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(DesktopDesignTokens.Space.regular)
                } else {
                    AskTimeline(
                        events: events, annotations: engine.trailAnnotations, accent: accent, open: open,
                        openSource: { store.openURL($0) },
                        pictures: pictures, context: store.apiContext
                    )
                        .padding(.top, close == nil ? DesktopDesignTokens.Space.regular : 0)
                        .padding(.leading, DesktopDesignTokens.Space.small)
                        .padding(.trailing, DesktopDesignTokens.Space.regular)
                        .padding(.bottom, DesktopDesignTokens.Space.regular)
                }
            }
        }
        .background(DesktopTheme.canvas)
        // Not tied to the view's task: a citation that arrives while a lookup runs must not cancel it.
        .onChange(of: Set(events.compactMap(\.doc?.documentId)), initial: true) { _, documentIds in
            store.apiContext?.run { context in await lookUp(documentIds, in: context) }
        }
    }

    /// Asks once for the pictures of the documents not seen before. The sources read well without them,
    /// so a lookup that failed is only repeated when the citations next change.
    private func lookUp(_ documentIds: Set<String>, in context: DesktopAPIContext) async {
        let missing = documentIds.subtracting(asked)
        guard !missing.isEmpty else { return }
        asked.formUnion(missing)
        do {
            let found = try await context.perform { api in
                try await SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
                    .documentPreviews(ids: missing.sorted())
            }
            pictures.merge(found) { _, new in new }
        } catch {
            asked.subtract(missing)
        }
    }

    private func accent(_ sourceId: String?) -> Color {
        guard let sourceId, let hex = artwork.art(sourceId: sourceId).color else { return DesktopTheme.decorative }
        return Color(desktopHex: hex) ?? DesktopTheme.decorative
    }

    private func open(_ event: AgentTrailEvent) {
        if let documentId = event.doc?.documentId {
            navigation.document = engine.trailAnnotations.byDoc[documentId]?.ref
                ?? engine.citations.first { $0.ref.documentId == documentId }?.ref
        } else if let record = event.record, let documentId = record.boundDocumentId {
            navigation.document = engine.trailAnnotations.byDoc[documentId]?.ref ?? AgentDocRef(
                documentId: documentId, sourceType: record.sourceType, sourceId: record.sourceId, title: record.title
            )
        }
    }
}

/// The rows of the citation timeline: a day heading wherever the day changes, then one card per cited
/// document or record.
struct AskTimeline: View {
    let events: [AgentTrailEvent]
    let annotations: AgentTrailAnnotations
    let accent: (String?) -> Color
    let open: (AgentTrailEvent) -> Void
    /// Opens a cited document in the app it came from.
    var openSource: (URL) -> Void = { NSWorkspace.shared.open($0) }
    /// The small pictures of the listed documents that have one.
    var pictures: [String: DocumentPreview] = [:]
    var context: DesktopAPIContext?

    private enum Row: Identifiable {
        case day(String?, accent: Color, next: Color)
        case event(AgentTrailEvent, accent: Color, next: Color)

        var id: String {
            switch self {
            case .day(let at, _, _): "day:\(AskTimelineFormat.dayKey(at))"
            case .event(let event, _, _): "event:\(event.eventId)"
            }
        }
    }

    private var rows: [Row] {
        // Each entry is an event, or the event whose day heading goes above it.
        var partial: [(event: AgentTrailEvent, heading: Bool, accent: Color)] = []
        var day: String?
        for event in events {
            let tint = accent(event.eventSourceId)
            let key = AskTimelineFormat.dayKey(event.at)
            if key != day {
                partial.append((event, true, tint))
                day = key
            }
            partial.append((event, false, tint))
        }
        return partial.enumerated().map { index, item in
            let next = index + 1 < partial.count ? partial[index + 1].accent : item.accent
            return item.heading ? .day(item.event.at, accent: item.accent, next: next)
                : .event(item.event, accent: item.accent, next: next)
        }
    }

    var body: some View {
        let rows = rows
        let authors = AskTimelineFormat.authorColors(annotations)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                let first = index == 0
                let last = index == rows.count - 1
                switch row {
                case .day(let at, let tint, let next):
                    Text(AskTimelineFormat.dayLabel(at))
                        .font(.system(size: 10, weight: .semibold)).tracking(0.6)
                        .foregroundStyle(DesktopTheme.tertiary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.top, first ? AskTimelineLayout.rowGap : 0).padding(.bottom, AskTimelineLayout.rowGap)
                        .padding(.leading, AskTimelineLayout.railWidth)
                        .background(alignment: .leading) { AskTimelineRail(accent: tint, next: next, first: first, last: last) }
                        .accessibilityAddTraits(.isHeader)
                case .event(let event, let tint, let next):
                    HStack(alignment: .top, spacing: 0) {
                        dot(event)
                        AskTimelineCard(
                            event: event,
                            annotations: event.doc.flatMap { annotations.byDoc[$0.documentId] },
                            picture: event.doc.flatMap { pictures[$0.documentId] },
                            context: context,
                            authorColors: authors,
                            open: { open(event) },
                            openSource: openSource
                        )
                    }
                    .padding(.bottom, AskTimelineLayout.rowGap)
                    .background(alignment: .leading) { AskTimelineRail(accent: tint, next: next, first: first, last: last) }
                }
            }
        }
    }

    private func dot(_ event: AgentTrailEvent) -> some View {
        ZStack {
            Circle().fill(DesktopTheme.canvas).frame(width: AskTimelineLayout.dot + 4, height: AskTimelineLayout.dot + 4)
            AskSourceIcon(
                sourceId: event.eventSourceId ?? "", sourceType: event.doc == nil ? event.record?.sourceType : nil,
                size: AskTimelineLayout.dot - 4
            )
        }
        .frame(width: AskTimelineLayout.railWidth, alignment: .center)
        .padding(.top, 2)
        .accessibilityHidden(true)
    }
}

private enum AskTimelineLayout {
    static let railWidth: CGFloat = 28
    static let dot: CGFloat = 19
    static let rowGap: CGFloat = 22
    static let railOpacity = 0.55
}

/// One stretch of the rail: the source's colour, blending into the next row's colour near its end, and fading
/// in and out at the two ends of the timeline.
private struct AskTimelineRail: View {
    let accent: Color
    let next: Color
    let first: Bool
    let last: Bool

    var body: some View {
        Rectangle()
            .fill(LinearGradient(stops: [
                .init(color: accent.opacity(AskTimelineLayout.railOpacity), location: 0),
                .init(color: accent.opacity(AskTimelineLayout.railOpacity), location: 0.85),
                .init(color: next.opacity(AskTimelineLayout.railOpacity), location: 1),
            ], startPoint: .top, endPoint: .bottom))
            .frame(width: 1.5)
            .mask(LinearGradient(stops: [
                .init(color: first ? .clear : .black, location: 0),
                .init(color: .black, location: first ? 0.22 : 0),
                .init(color: .black, location: last ? 0.78 : 1),
                .init(color: last ? .clear : .black, location: 1),
            ], startPoint: .top, endPoint: .bottom))
            .frame(width: AskTimelineLayout.railWidth)
            .accessibilityHidden(true)
    }
}

/// A cited document or record: its title, its time, the agent's note and the words quoted from it.
private struct AskTimelineCard: View {
    let event: AgentTrailEvent
    let annotations: AgentDocAnnotations?
    let picture: DocumentPreview?
    let context: DesktopAPIContext?
    let authorColors: [String: Color]
    let open: () -> Void
    let openSource: (URL) -> Void

    private var opens: Bool {
        event.doc != nil || event.record?.boundDocumentId != nil
    }

    private var identifier: String {
        "chat-document-" + (event.doc?.documentId ?? event.record?.boundDocumentId ?? event.eventId)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            // The open-in-source mark follows the title's last word, on its first line, as on the portal.
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                DesktopTitleWithOpenInSource(
                    url: AskSourceLink.openable(event.doc?.sourceUrl),
                    identifier: "chat-document-source-" + (event.doc?.documentId ?? event.eventId),
                    itemTitle: titleText,
                    open: openSource
                ) {
                    if opens {
                        Button(action: open) { title }.buttonStyle(.plain)
                            .help("Read this document").accessibilityIdentifier(identifier)
                    } else {
                        title
                    }
                }
                Spacer(minLength: 0)
            }
            let meta = [AskTimelineFormat.time(event.at), event.doc == nil ? event.record?.tableDisplayName : nil]
                .compactMap { $0 }.filter { !$0.isEmpty }
            if !meta.isEmpty {
                Text(meta.joined(separator: " · ")).font(.system(size: 11)).foregroundStyle(DesktopTheme.tertiary)
            }
            if let picture {
                let size = Self.pictureSize(picture)
                DesktopPreview(preview: picture, context: context, size: size) { image in
                    image.resizable().scaledToFill().frame(width: size.width, height: size.height)
                } fallback: { EmptyView() }
                    .clipShape(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control))
                    .accessibilityLabel("Preview of \(titleText)")
                    .padding(.top, 2)
            }
            if let fields = event.record?.keyFields, !fields.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(fields.enumerated()), id: \.offset) { _, field in
                        HStack(alignment: .top, spacing: 6) {
                            Text(field.label).font(.system(size: 11, weight: .medium)).foregroundStyle(DesktopTheme.tertiary)
                            Text(field.value ?? "—").font(.system(size: 11)).foregroundStyle(DesktopTheme.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }.padding(.top, 2)
            }
            if let annotations, annotations.note != nil || !annotations.quotes.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    if let note = annotations.note { AskTimelineNote(text: note, italic: true) }
                    ForEach(Array(annotations.quotes.enumerated()), id: \.offset) { _, entry in
                        AskTimelineQuote(
                            entry: entry,
                            conversation: event.doc?.documentType == "conversation",
                            authorColor: entry.quoteAuthor.flatMap { authorColors[$0] }
                        )
                    }
                }.padding(.top, 2)
            }
        }
        .padding(.horizontal, 8).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesktopTheme.surface, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
    }

    /// The picture at its own shape, no larger than a card of the narrowest sources column.
    private static func pictureSize(_ picture: DocumentPreview) -> CGSize {
        let bounds = CGSize(width: 200, height: 140)
        guard picture.width > 0, picture.height > 0 else { return bounds }
        let width = CGFloat(picture.width), height = CGFloat(picture.height)
        let scale = min(bounds.width / width, bounds.height / height)
        return CGSize(width: width * scale, height: height * scale)
    }

    private var title: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            if event.doc == nil {
                Image(systemName: "cylinder.split.1x2").font(.system(size: 11, weight: .medium))
                    .foregroundStyle(DesktopTheme.tertiary)
            } else if let type = fileType {
                // The space is kept while the system draws the icon, so the title does not move when it arrives.
                Group {
                    if let icon = DesktopSystemIcons.shared.image(.fileType(type)) {
                        Image(nsImage: icon).resizable()
                    } else {
                        Color.clear
                    }
                }
                .frame(width: 14, height: 14).alignmentGuide(.firstTextBaseline) { $0.height * 0.8 }
            }
            Text(titleText).font(.system(size: 13, weight: .semibold)).foregroundStyle(DesktopTheme.ink)
                .lineLimit(2).truncationMode(.middle).multilineTextAlignment(.leading)
        }.contentShape(Rectangle())
    }

    private var titleText: String {
        if let doc = event.doc { return doc.title.isEmpty ? "Untitled" : doc.title }
        if let record = event.record { return record.title.isEmpty ? record.tableDisplayName : record.title }
        return "Untitled"
    }

    /// The type whose icon marks a cited file or attachment.
    private var fileType: UTType? {
        guard let doc = event.doc, ["file", "attachment"].contains(doc.documentType ?? "") else { return nil }
        return doc.mimeType.flatMap { UTType(mimeType: $0) }
            ?? UTType(filenameExtension: (doc.title as NSString).pathExtension)
    }
}

/// The link a citation opens in the app it came from, when it has one. As on the portal, any scheme an
/// app can hand off counts (https, notion, things, message, …) except those that open no source: file,
/// data, javascript and about.
enum AskSourceLink {
    static func openable(_ value: String?) -> URL? {
        guard let value, !value.isEmpty,
              value.unicodeScalars.allSatisfy({ $0.value > 0x20 && $0.value != 0x7F }),
              let url = URL(string: value), let scheme = url.scheme?.lowercased(),
              scheme.first?.isLetter == true,
              !["file", "data", "javascript", "about"].contains(scheme),
              url.host != nil || !url.path.isEmpty || url.query != nil || url.absoluteString.count > scheme.count + 1
        else { return nil }
        return url
    }
}

/// The agent's note on a citation, marked with a small star.
private struct AskTimelineNote: View {
    let text: String
    var italic = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 3) {
            Image(systemName: "sparkle").font(.system(size: 8)).opacity(0.5)
            Text(text).font(.system(size: 11)).italic(italic).fixedSize(horizontal: false, vertical: true)
        }.foregroundStyle(DesktopTheme.tertiary)
    }
}

/// Words quoted from a citation: a barred passage, or a chat bubble when the citation is a conversation.
private struct AskTimelineQuote: View {
    let entry: AgentQuoteEntry
    let conversation: Bool
    let authorColor: Color?

    var body: some View {
        VStack(alignment: entry.quoteIsSelf && conversation ? .trailing : .leading, spacing: 2) {
            if conversation { bubble } else { barred }
            if let note = entry.note { AskTimelineNote(text: note) }
        }.frame(maxWidth: .infinity, alignment: entry.quoteIsSelf && conversation ? .trailing : .leading)
    }

    private var barred: some View {
        HStack(alignment: .top, spacing: 7) {
            Rectangle().fill(DesktopTheme.decorative.opacity(0.6)).frame(width: 3)
            VStack(alignment: .leading, spacing: 1) {
                Text(entry.quote).italic()
                if let author = entry.quoteAuthor { Text("— \(author)").italic() }
            }
            .font(.system(size: 11)).foregroundStyle(DesktopTheme.secondary).fixedSize(horizontal: false, vertical: true)
        }.fixedSize(horizontal: false, vertical: true)
    }

    private var bubble: some View {
        let mine = entry.quoteIsSelf
        return VStack(alignment: .leading, spacing: 2) {
            if let author = entry.quoteAuthor {
                Text(author).font(.system(size: 11, weight: .semibold)).foregroundStyle(authorColor ?? DesktopTheme.ink)
            }
            Text(entry.quote).font(.system(size: 11)).foregroundStyle(DesktopTheme.ink).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.leading, mine ? 10 : 10 + AskChatBubble.tail).padding(.trailing, mine ? 10 + AskChatBubble.tail : 10)
        .padding(.vertical, 6)
        .background(AskChatBubble(mine: mine).fill(mine ? DesktopTheme.accent.opacity(0.18) : DesktopTheme.selected))
    }
}

/// A rounded bubble with a small tail at its lower corner: on the left for someone else's words, on the right
/// for the person's own.
private struct AskChatBubble: Shape {
    static let tail: CGFloat = 6
    let mine: Bool

    func path(in rect: CGRect) -> Path {
        let path = leftTailed(in: rect)
        guard mine else { return path }
        return path.applying(CGAffineTransform(scaleX: -1, y: 1).translatedBy(x: -rect.width, y: 0))
    }

    private func leftTailed(in rect: CGRect) -> Path {
        let radius = min(14, rect.height / 2)
        let tail = Self.tail
        let left = rect.minX + tail
        let corner = CGPoint(x: left + radius, y: rect.maxY - radius)
        let midX = corner.x - radius * 0.7071
        let midY = corner.y + radius * 0.7071
        var path = Path()
        path.move(to: CGPoint(x: left + radius, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX - radius, y: rect.minY))
        path.addArc(
            center: CGPoint(x: rect.maxX - radius, y: rect.minY + radius),
            radius: radius,
            startAngle: .degrees(-90),
            endAngle: .degrees(0),
            clockwise: false
        )
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - radius))
        path.addArc(
            center: CGPoint(x: rect.maxX - radius, y: rect.maxY - radius),
            radius: radius,
            startAngle: .degrees(0),
            endAngle: .degrees(90),
            clockwise: false
        )
        path.addLine(to: CGPoint(x: left + radius, y: rect.maxY))
        path.addArc(center: corner, radius: radius, startAngle: .degrees(90), endAngle: .degrees(135), clockwise: false)
        let tip = CGPoint(x: rect.minX, y: midY + 1)
        path.addCurve(
            to: tip,
            control1: CGPoint(x: midX - tail * 0.4, y: midY + 0.5),
            control2: CGPoint(x: tip.x + tail * 0.15, y: tip.y + 0.3)
        )
        path.addCurve(
            to: CGPoint(x: left, y: rect.maxY - radius),
            control1: CGPoint(x: tip.x + tail * 0.15, y: tip.y - 0.5),
            control2: CGPoint(x: left - tail * 0.3, y: midY - 1)
        )
        path.addLine(to: CGPoint(x: left, y: rect.minY + radius))
        path.addArc(
            center: CGPoint(x: left + radius, y: rect.minY + radius),
            radius: radius,
            startAngle: .degrees(180),
            endAngle: .degrees(270),
            clockwise: false
        )
        path.closeSubpath()
        return path
    }
}

/// Day headings, times and quote-author colours, formatted as the portal and the phone apps format them.
enum AskTimelineFormat {
    /// The same author colours, in the same order, as the portal and the phone apps.
    private static let palette: [Color] = [
        0x7AAFCB, 0xC4A46C, 0xCB8A72, 0x8BB47A, 0xA78BBF, 0x6BBFAE, 0xBF8BA7, 0xA0A85C,
    ].map(color(hex:))

    private static func color(hex: Int) -> Color {
        let red = Double((hex >> 16) & 255) / 255
        let green = Double((hex >> 8) & 255) / 255
        let blue = Double(hex & 255) / 255
        return Color(.sRGB, red: red, green: green, blue: blue)
    }

    /// Gives each quoted author a colour in the order they first appear.
    static func authorColors(_ annotations: AgentTrailAnnotations) -> [String: Color] {
        var colors: [String: Color] = [:]
        for documentId in annotations.byDoc.keys.sorted() {
            for author in annotations.byDoc[documentId]?.quotes.compactMap(\.quoteAuthor) ?? []
                where !author.isEmpty && colors[author] == nil {
                colors[author] = palette[colors.count % palette.count]
            }
        }
        return colors
    }

    static func dayKey(_ iso: String?) -> String {
        iso.map { String($0.prefix(10)) } ?? ""
    }

    /// "MON · SEP 1, 2025".
    static func dayLabel(_ iso: String?) -> String {
        guard let date = date(iso) else { return "—" }
        return "\(format("EEE", date)) · \(format("MMM d, yyyy", date))".uppercased()
    }

    /// "08:00".
    static func time(_ iso: String?) -> String? {
        date(iso).map { format("HH:mm", $0) }
    }

    private static func format(_ pattern: String, _ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = pattern
        return formatter.string(from: date)
    }

    private static func date(_ iso: String?) -> Date? {
        guard let iso else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }
}
