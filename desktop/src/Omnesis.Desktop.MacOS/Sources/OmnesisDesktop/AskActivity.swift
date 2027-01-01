// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

private struct AskAnswerTextFollowsKey: EnvironmentKey { static let defaultValue = false }
private struct AskActivityFrozenKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    /// True when answer text already follows this activity, so it leaves quickly.
    var askAnswerTextFollows: Bool {
        get { self[AskAnswerTextFollowsKey.self] }
        set { self[AskAnswerTextFollowsKey.self] = newValue }
    }

    /// Holds activity rows still on their first item. Used by previews and rendered checks.
    var askActivityFrozen: Bool {
        get { self[AskActivityFrozenKey.self] }
        set { self[AskActivityFrozenKey.self] = newValue }
    }
}

/// One line an activity rolls through: a document with its source icon, a person, a row of figures.
struct AskActivityLine: Identifiable, Equatable {
    let id: Int
    var sourceId: String?
    var sourceType: String?
    var documentId: String?
    var symbol: String?
    let text: String
}

/// What a tool call shows while it runs. Reads the shared tool table; knows no source by name.
enum AskActivityContent {
    static let maximumLines = 12

    /// What a step is called. One from a newer library, which this version has no words for, reads as its name.
    static func title(_ tool: String) -> String {
        guard AgentToolCards.card(for: tool) == nil else { return AgentToolCards.label(for: tool) }
        let words = tool.replacingOccurrences(of: "_", with: " ").trimmingCharacters(in: .whitespaces)
        return words.prefix(1).uppercased() + words.dropFirst()
    }

    /// What a step works on, in the person's words where there are any. Identifiers and settings tell them nothing.
    static func argument(_ call: AgentToolCall) -> String {
        if let object = call.args.value as? [String: Any] {
            for key in ["query", "question", "url", "title", "sql", "name"] {
                if let value = object[key] as? String {
                    let words = value.split(whereSeparator: \.isWhitespace).joined(separator: " ")
                    if !words.isEmpty { return String(words.prefix(200)) }
                }
            }
        }
        let summary = call.argsSummary.split(whereSeparator: \.isWhitespace)
            .filter { !$0.contains("=") }.joined(separator: " ")
        let identifier = summary.count >= 16 && summary.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "-_,".contains($0)) }
            || summary.count >= 8 && summary.allSatisfy { $0.isHexDigit || $0 == "-" || $0 == "," }
        return identifier || summary.hasPrefix("{") || summary.hasPrefix("[") ? "" : String(summary.prefix(200))
    }

    static func failed(_ call: AgentToolCall) -> Bool {
        if case .error = call.result { return true }
        return false
    }

    /// The one source a search was limited to, from its source filter or a `source:` term in its query.
    static func scopedSource(_ call: AgentToolCall) -> String? {
        guard let object = call.args.value as? [String: Any] else { return nil }
        if let filters = object["filters"] as? [String: Any], let ids = filters["sourceIds"] as? [Any] {
            let named = ids.compactMap { $0 as? String }.filter { !$0.isEmpty }
            if named.count == 1 { return named[0] }
            if !named.isEmpty { return nil }
        }
        guard let query = object["query"] as? String else { return nil }
        let scoped = Set(query.split(separator: " ").compactMap { term -> String? in
            guard term.lowercased().hasPrefix("source:") else { return nil }
            let value = term.dropFirst("source:".count).trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
            return value.isEmpty ? nil : value
        })
        return scoped.count == 1 ? scoped.first : nil
    }

    static func lines(_ call: AgentToolCall) -> [AskActivityLine] {
        guard let result = call.result else { return [] }
        if call.tool == "knowledge_recall" {
            return agentRecallRows(result).enumerated().map { index, row in
                AskActivityLine(
                    id: index, sourceId: row.ref?.sourceId, sourceType: row.ref?.sourceType,
                    documentId: row.ref?.documentId, text: row.text
                )
            }
        }
        var lines: [AskActivityLine] = []
        func add(_ text: String?, sourceId: String? = nil, sourceType: String? = nil, documentId: String? = nil, symbol: String? = nil) {
            guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
                  lines.count < maximumLines else { return }
            lines.append(AskActivityLine(
                id: lines.count, sourceId: sourceId, sourceType: sourceType, documentId: documentId, symbol: symbol, text: text
            ))
        }
        switch result {
        case .searchResults(_, _, _, let results):
            for ref in results {
                add(ref.title ?? ref.snippet, sourceId: ref.sourceId, sourceType: ref.sourceType, documentId: ref.documentId)
            }
        case .document, .documentBatch:
            // A wiki read answers with the batch shape, even for one page.
            let items = if case .documentBatch(let items) = result { items } else { [result] }
            for case .document(let ref, _, _) in items {
                add(ref.title, sourceId: ref.sourceId, sourceType: ref.sourceType, documentId: ref.documentId)
            }
            for line in (agentDocumentRead(result)?.content ?? "").split(separator: "\n").prefix(10) {
                add(String(line), symbol: "text.alignleft")
            }
        case .documentByUrl(_, _, let ref):
            if let ref { add(ref.title, sourceId: ref.sourceId, sourceType: ref.sourceType, documentId: ref.documentId) }
        case .sqlRows(_, _, let rows, _, _, _, _, _):
            for row in rows {
                add(row.map(cell).joined(separator: " · "), symbol: "tablecells")
            }
        case .personResults(_, _, let people):
            for person in people {
                add(person.displayName, symbol: "person.crop.circle")
            }
        case .eventTrailBuilt(_, let events, _, _):
            for event in events {
                if let doc = event.doc {
                    add(doc.title, sourceId: doc.sourceId, documentId: doc.documentId)
                } else {
                    add(event.record?.title, symbol: "tablecells")
                }
            }
        case .loopsSearched(_, _, let loops):
            for loop in loops {
                add(loop.title, symbol: "checklist")
            }
        case .loopFetched(let loop):
            add(loop?.title, symbol: "checklist")
        default:
            break
        }
        return lines
    }

    private static func cell(_ value: JSONAny) -> String {
        switch value.value {
        case let text as String: text
        case let number as Double: number.rounded() == number ? String(Int(number)) : String(format: "%.2f", number)
        case let number as Int: String(number)
        case let flag as Bool: flag ? "Yes" : "No"
        case is NSNull: "—"
        default: String(describing: value.value)
        }
    }
}

/// A tool the agent is using, shown while it works: what it does, then each result rolling past with its
/// source icon. Once its results have shown it fades away and lets the answer continue, as on the phones.
struct AskActivityCard: View {
    @Environment(AgentCoordinator.self) private var engine
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.askAnswerTextFollows) private var answerTextFollows
    @Environment(\.askActivityFrozen) private var frozen
    let call: AgentToolCall
    /// The gate this card releases when it leaves; a batch's children release their parent.
    var gateId: String?

    @State private var currentIndex: Int?
    @State private var dismissed = false
    @State private var startedAt: Date?
    @State private var flushed = false

    private struct LifecycleKey: Hashable {
        let ready: Bool
        let expedited: Bool
        let postText: Bool
    }

    private var lines: [AskActivityLine] {
        AskActivityContent.lines(call)
    }

    private var iconColor: Color {
        guard AgentToolCards.card(for: call.tool)?.icon == "brain" else { return DesktopTheme.accent }
        return colorScheme == .dark ? .white : .black
    }

    private var key: LifecycleKey {
        LifecycleKey(
            ready: call.result != nil,
            expedited: answerTextFollows || !call.pendingTail.isEmpty,
            postText: answerTextFollows || agentEphemeralHasPendingAnswerText(call.pendingTail)
        )
    }

    var body: some View {
        Group {
            if !dismissed || frozen { content.preference(key: AskActivityVisible.self, value: true).transition(.opacity) }
        }
        .task(id: key) { await run() }
    }

    private var content: some View {
        // Keep the rail, header and rolling slot aligned with the portal's .agent-ephemeral.
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: AgentToolCards.symbol(for: call.tool))
                    .font(.system(size: 11, weight: .medium)).foregroundStyle(iconColor)
                    .frame(width: 14)
                Text(AskActivityContent.title(call.tool)).font(.system(size: 11, weight: .semibold))
                    .layoutPriority(1)
                    .foregroundStyle(DesktopTheme.secondary)
                if let scoped = AskActivityContent.scopedSource(call) {
                    AskSourceIcon(sourceId: scoped, size: 14)
                }
                let argument = AskActivityContent.argument(call)
                if !argument.isEmpty {
                    Text(argument).font(.system(size: 11, design: .monospaced)).foregroundStyle(DesktopTheme.tertiary)
                        .lineLimit(1).truncationMode(.tail)
                }
                Spacer(minLength: 0)
                if call.result == nil { AskActivitySpinner() }
                if AskActivityContent.failed(call) {
                    Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 10)).foregroundStyle(DesktopTheme.warning)
                        .help("This step didn’t work. Omnesis carried on without it.")
                }
            }
            if call.result != nil, !lines.isEmpty {
                AskRollingSlot(lines: lines, index: frozen ? (currentIndex ?? 0) : currentIndex)
            }
        }
        .padding(.vertical, 4)
        .padding(.leading, 10)
        .overlay(alignment: .leading) { Rectangle().fill(DesktopTheme.accent.opacity(0.5)).frame(width: 2) }
        .documentPictures(for: lines.compactMap(\.documentId))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("ask-tool-activity")
        .accessibilityLabel(Text(
            "\(AskActivityContent.title(call.tool)) \(AskActivityContent.argument(call))\(AskActivityContent.failed(call) ? ", didn’t work" : "")"
        ))
    }

    private func run() async {
        guard call.result != nil, !frozen, !dismissed else { return }
        if startedAt == nil { startedAt = Date() }
        if answerTextFollows || !call.pendingTail.isEmpty {
            await expedite()
            return
        }
        let count = lines.count
        if count == 0 {
            do { try await Task.sleep(nanoseconds: agentEphemeralHoldNs + agentEphemeralRevealIntervalNs) } catch { return }
            await leave()
            return
        }
        for index in ((currentIndex ?? -1) + 1) ..< count {
            withAnimation(.linear(duration: agentEphemeralRevealIntervalSeconds)) { currentIndex = index }
            do { try await Task.sleep(nanoseconds: agentEphemeralRevealIntervalNs) } catch { return }
        }
        do { try await Task.sleep(nanoseconds: agentEphemeralHoldNs) } catch { return }
        await leave()
    }

    private func expedite() async {
        let postText = answerTextFollows || agentEphemeralHasPendingAnswerText(call.pendingTail)
        let minimum = postText ? agentEphemeralPostTextMinVisibleSeconds : agentEphemeralMinVisibleSeconds
        let remaining = max(0, minimum - (startedAt.map { Date().timeIntervalSince($0) } ?? 0))
        if remaining > 0 {
            do { try await Task.sleep(nanoseconds: UInt64(remaining * 1_000_000_000)) } catch { return }
        }
        await leave(postText: postText)
    }

    private func leave(postText: Bool = false) async {
        guard !dismissed else { return }
        let fade = postText ? agentEphemeralPostTextFadeSeconds : agentEphemeralFadeSeconds
        withAnimation(.easeOut(duration: fade)) { dismissed = true }
        guard !flushed else { return }
        flushed = true
        // Release the gate even if this task is cancelled mid-fade; parked answer text waits on it.
        try? await Task.sleep(nanoseconds: UInt64(fade * 1_000_000_000))
        await engine.flushEphemeralTail(toolCallId: gateId ?? call.toolCallId)
    }
}

private struct AskActivitySpinner: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.askActivityFrozen) private var frozen

    var body: some View {
        TimelineView(.animation(paused: reduceMotion || frozen)) { context in
            let phase = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 0.8) / 0.8
            Circle().stroke(DesktopTheme.accent.opacity(0.25), lineWidth: 1.5)
                .overlay(Circle().trim(from: 0, to: 0.25).stroke(DesktopTheme.accent, lineWidth: 1.5)
                    .rotationEffect(.degrees(reduceMotion || frozen ? -135 : phase * 360)))
        }
        .frame(width: 10, height: 10)
        .accessibilityHidden(true)
    }
}

/// One line tall; each result slides up into view in turn.
private struct AskRollingSlot: View {
    let lines: [AskActivityLine]
    let index: Int?
    private let height: CGFloat = 18

    var body: some View {
        VStack(spacing: 0) {
            ForEach(lines) { line in
                HStack(spacing: 6) {
                    if let sourceId = line.sourceId {
                        DesktopDocumentIcon(documentId: line.documentId, size: 14, pictureSize: 17) {
                            AskSourceIcon(sourceId: sourceId, sourceType: line.sourceType, size: 14)
                        }
                    } else if let symbol = line.symbol {
                        Image(systemName: symbol).font(.system(size: 10)).foregroundStyle(DesktopTheme.tertiary).frame(width: 14)
                    }
                    Text(line.text).font(.system(size: 11)).foregroundStyle(DesktopTheme.secondary)
                        .lineLimit(1).truncationMode(.tail)
                    Spacer(minLength: 0)
                }.frame(height: height)
            }
        }
        .offset(y: index.map { -CGFloat($0) * height } ?? height)
        .frame(height: height, alignment: .top)
        .clipped()
        .accessibilityHidden(true)
    }
}

/// A batch of searches or document reads: one card per item, each running its own course.
struct AskBatchActivity: View {
    let call: AgentToolCall

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(agentBatchChildCalls(for: call)) { child in
                AskActivityCard(call: child, gateId: call.toolCallId)
            }
        }
    }
}

/// A tool result can still be rolling past after the gateway has marked the call complete.
struct AskActivityVisible: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) {
        value = nextValue() || value
    }
}
