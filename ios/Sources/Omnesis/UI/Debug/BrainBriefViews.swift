// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What each morning brief said, day by day.
struct BrainMorningBriefView: View {
    @Environment(AppStore.self) private var store
    @State var brief = DebugLoader<Brain.MorningBrief>()
    /// Nil is the latest brief, whichever day it was for.
    @State var day: String?
    @Environment(\.openAgentConversation) private var openConversation

    private var shownDay: String? {
        day ?? brief.value?.sent?.day.filled
    }

    var body: some View {
        DebugScreen(title: DebugText.morningBrief, refresh: { await load(clear: false) }, content: {
            dayBar
            DebugLoaded(load: brief, what: "load the morning brief", retry: { await load(clear: false) }, content: {
                if let brief = brief.value { content(brief) }
            })
        })
        .loadOnce(brief) { await load(clear: false) }
        .onChange(of: day) { Task { await load(clear: true) } }
    }

    private func load(clear: Bool) async {
        await brief.load(clear: clear) { try await store.debug { try await $0.morningBrief(day: day) } }
    }

    /// Moves from the day on screen. The latest brief stands for the day it was sent for.
    private func shift(_ days: Int) {
        day = BriefDay.moved(shownDay ?? BriefDay.text(Date()), by: days)
    }

    private var dayBar: some View {
        HStack {
            Button { shift(-1) } label: { Image(systemName: "chevron.backward").frame(width: 44, height: 44) }
                .accessibilityLabel(DebugText.previous)
            Text(shownDay.map(DebugFormat.day(text:)) ?? DebugText.latest)
                .scaledFont(size: 15, weight: .medium)
                .foregroundStyle(Theme.textPrimary)
                .frame(maxWidth: .infinity)
            Button { shift(1) } label: { Image(systemName: "chevron.forward").frame(width: 44, height: 44) }
                .accessibilityLabel(DebugText.next)
                .disabled(day == nil)
            Button(DebugText.latest) { day = nil }.disabled(day == nil)
        }
    }

    @ViewBuilder
    private func content(_ brief: Brain.MorningBrief) -> some View {
        if let sent = brief.sent {
            DebugCard {
                Fact(DebugText.obsShipped, DebugFormat.instant(sent.sentAt))
                if let conversation = sent.conversationId?.filled, let openConversation {
                    Button(DebugText.openConversation) { openConversation(conversation) }.buttonStyle(.bordered)
                }
            }
            if brief.items.isEmpty { EmptyNote(DebugText.briefNoItems) }
        } else {
            Secondary(day.map { DebugText.noBriefDay(DebugFormat.day(text: $0)) } ?? DebugText.noBrief)
            if !brief.items.isEmpty { Secondary(DebugText.briefWaiting) }
        }
        ForEach(Array(brief.items.enumerated()), id: \.offset) { _, item in
            let rank = DebugFormat.number(item.rank)
            if let observation = item.observation {
                DebugLink(route: .observation(observation.id)) {
                    DebugCard { CardTitle("\(rank). \(observation.summary)", chevron: true) { StateText.pill(observation.state) } }
                }
            } else {
                // An observation the gateway has removed has no page to open.
                DebugCard { CardTitle("\(rank). \(item.observationId)") }
            }
        }
    }
}

/// The observations urgent enough that the gateway would have pushed them the same day.
struct BrainWouldPushView: View {
    @Environment(AppStore.self) private var store
    @State var entries = DebugLoader<[Brain.WouldPush]>()

    var body: some View {
        DebugScreen(title: DebugText.wouldPush, refresh: load) {
            DebugLoaded(load: entries, what: "load what would have been pushed", retry: load, content: {
                let entries = entries.value ?? []
                Secondary(DebugText.wouldPushHint)
                if entries.isEmpty { EmptyNote(DebugText.noWouldPush) }
                ForEach(entries) { entry in
                    DebugLink(route: .observation(entry.id)) { card(entry) }
                }
            })
        }
        .loadOnce(entries, load)
    }

    private func load() async {
        await entries.load { try await store.debug { try await $0.wouldPush() } }
    }

    private func card(_ entry: Brain.WouldPush) -> some View {
        DebugCard {
            CardTitle(entry.summary, chevron: true) { StateText.pill(entry.state) }
            Fact(DebugText.wouldPushAt, DebugFormat.instant(entry.wouldPushAt))
            if let shipped = entry.shippedAt { Fact(DebugText.obsShipped, DebugFormat.instant(shipped)) }
            if let until = entry.relevantUntil { Fact(DebugText.relevantUntil, DebugFormat.instant(until)) }
        }
    }
}
#endif
