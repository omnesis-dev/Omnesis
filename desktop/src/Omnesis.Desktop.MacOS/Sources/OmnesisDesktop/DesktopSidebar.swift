// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

extension DesktopState {
    var remoteLibraryLabel: String? {
        guard mode == "joined" else { return nil }
        let name = homeName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return name.isEmpty ? "Library on another computer" : "Remote library · \(name)"
    }
}

/// One selectable row of the sidebar: a place, or a saved conversation under Ask.
enum DesktopSidebarItem: Hashable {
    case place(DesktopStore.Destination)
    case conversation(String)
}

/// The sidebar's selection, derived from the route and never stored on its own: the place in front, or the
/// conversation open on Ask. Choosing a row turns into one change of route.
enum DesktopSidebarSelection {
    /// What choosing a row does.
    enum Effect: Equatable {
        case none
        /// Shows another place.
        case show(DesktopStore.Destination)
        /// Starts a new conversation on Ask.
        case newConversation
        /// Opens a saved conversation on Ask.
        case open(String)
    }

    /// The row shown as selected for this route. A missing place reads as Ask, so the window always has one.
    static func current(destination: DesktopStore.Destination?, conversation: String?) -> DesktopSidebarItem {
        let place = destination ?? .ask
        if place == .ask, let conversation { return .conversation(conversation) }
        return .place(place)
    }

    /// What choosing `item` does from this route. Choosing nothing (a click between rows) or the row already
    /// selected changes nothing; Ask starts a new conversation when one is open, as the portal's Ask does.
    static func effect(
        of item: DesktopSidebarItem?,
        destination: DesktopStore.Destination?,
        conversation: String?
    ) -> Effect {
        guard let item else { return .none }
        let place = destination ?? .ask
        switch item {
        case .place(.ask):
            if place == .ask { return conversation == nil ? .none : .newConversation }
            return conversation == nil ? .show(.ask) : .newConversation
        case .place(let chosen):
            return chosen == place ? .none : .show(chosen)
        case .conversation(let id):
            return place == .ask && id == conversation ? .none : .open(id)
        }
    }
}

/// The library window's sidebar: the places, then the saved conversations, newest first with pinned ones on top,
/// searchable and loading more as the list scrolls, as the portal's sidebar lists them.
struct DesktopSidebar: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var query = ""
    @State private var deleting: ConversationSummary?
    @State private var hoveredConversation: String?

    private var chat: DesktopChat {
        store.askChat(for: store.apiContext)
    }

    private var engine: AgentCoordinator {
        chat.engine
    }

    private var places: [DesktopStore.Destination] {
        DesktopStore.Destination.allCases.filter { $0 != .approvals || store.approvals.count > 0 }
    }

    private var selection: Binding<DesktopSidebarItem?> {
        Binding(
            get: { DesktopSidebarSelection.current(destination: store.destination, conversation: chat.selectedConversationId) },
            set: { choose($0) }
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            HStack(spacing: DesktopDesignTokens.Space.small) {
                DesktopBlueMark(size: 35)
                VStack(alignment: .leading, spacing: 2) {
                    Text("OMNESIS").tracking(1.2).font(DesktopDesignTokens.Typography.body.weight(.semibold))
                        .accessibilityIdentifier("library-brand-title")
                    if let label = store.state.remoteLibraryLabel {
                        Label("Remote library", systemImage: "network")
                            .font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.secondary)
                            .accessibilityLabel(label).help(label)
                    } else {
                        Text("PERSONAL INDEX").tracking(0.8).font(.system(size: 10, weight: .medium))
                            .foregroundStyle(DesktopTheme.tertiary)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 19).padding(.top, 18).padding(.bottom, 10)
            ScrollViewReader { scroll in
                List(selection: selection) {
                    ForEach(places) { item in placeRow(item) }
                    conversations
                }.listStyle(.plain).scrollContentBackground(.hidden)
                    .padding(.horizontal, 9)
                    .accessibilityIdentifier("library-sidebar")
                    .onChange(of: places.first) {
                        // The list keeps its place when a row appears above the others, which hides that row.
                        guard places.first == .approvals else { return }
                        Task { scroll.scrollTo(DesktopStore.Destination.approvals, anchor: .top) }
                    }
            }
            DesktopSidebarStatus()
        }
        .frame(maxHeight: .infinity)
        .task(id: store.apiContextEpoch) {
            guard let context = store.apiContext, context.isCurrent else { return }
            chat.bind(context.api, context: context)
        }
        .task(id: DesktopConversationQuery(text: query, revision: chat.attachRevision)) {
            // Wait for typing to settle before asking the library.
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            await engine.searchConversations(query)
        }
        .task(id: [chat.historyRevision, chat.attachRevision]) {
            // Every answer can rename or reorder conversations; a slow refresh also catches other devices.
            while !Task.isCancelled {
                await engine.refreshConversations()
                try? await Task.sleep(for: .seconds(30))
            }
        }
        .task(id: chat.attachRevision) {
            while !Task.isCancelled {
                if let context = store.apiContext { await chat.checkAnswering(in: context) }
                try? await Task.sleep(for: DesktopAnswering.interval)
            }
        }
        .onChange(of: scenePhase) { if scenePhase == .active { Task { await engine.refreshConversations() } } }
        .confirmationDialog(
            "Delete “\(deleting.map(Self.title) ?? "this conversation")”?",
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            presenting: deleting
        ) { conversation in
            Button("Delete", role: .destructive) { delete(conversation) }
                .accessibilityIdentifier("sidebar-conversation-delete-confirm")
        } message: { _ in
            Text("This conversation is deleted from your library on every device.")
        }
    }

    private func placeRow(_ item: DesktopStore.Destination) -> some View {
        let selected = selection.wrappedValue == .place(item)
        return DesktopSidebarLabel(title: item.rawValue, symbol: item.symbol, selected: selected)
            .badge(item == .approvals ? store.approvals.count : 0)
            .frame(minHeight: 36).tag(DesktopSidebarItem.place(item))
            .background { highlight(selected) }
            .listRowInsets(EdgeInsets(top: 1, leading: 0, bottom: 1, trailing: 0))
            .listRowSeparator(.hidden)
            .accessibilityIdentifier(item == .approvals ? "sidebar-approvals" : "sidebar-place-" + item.rawValue.lowercased().replacingOccurrences(of: " ", with: "-"))
    }

    private func highlight(_ selected: Bool) -> some View {
        RoundedRectangle(cornerRadius: 7)
            .fill(selected ? DesktopTheme.selected : Color.clear)
            .background(SidebarSelectionStyle())
    }

    // MARK: Conversations

    private var conversations: some View {
        Section {
            Divider().selectionDisabled().accessibilityHidden(true)
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").font(.system(size: 11)).foregroundStyle(DesktopTheme.tertiary)
                    .accessibilityHidden(true)
                TextField("Search conversations", text: $query).textFieldStyle(.plain)
                    .font(DesktopDesignTokens.Typography.secondary)
                    .onExitCommand { query = "" }
                    .accessibilityLabel("Search conversations")
                    .accessibilityIdentifier("sidebar-conversations-search")
                if !query.isEmpty {
                    Button { query = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(DesktopTheme.decorative)
                    }.buttonStyle(.plain).accessibilityLabel("Clear search")
                }
            }
            .padding(.horizontal, 9).frame(minHeight: DesktopDesignTokens.Control.height)
            .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 4, trailing: 0))
            .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium).strokeBorder(DesktopTheme.border))
            .selectionDisabled()
            .listRowSeparator(.hidden)
            if engine.conversationActionError != nil {
                Text("That change couldn’t be saved. Try again.").font(DesktopDesignTokens.Typography.metadata)
                    .foregroundStyle(DesktopTheme.danger).selectionDisabled()
                    .accessibilityIdentifier("sidebar-conversations-failure")
            }
            if engine.conversations.isEmpty && engine.conversationsLoading {
                DesktopLoadingRows(count: 3, style: .compact).selectionDisabled()
            } else if engine.conversations.isEmpty {
                Text(emptyText).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                    .selectionDisabled().listRowSeparator(.hidden)
                    .accessibilityIdentifier("sidebar-conversations-empty")
            }
            ForEach(engine.conversations) { conversation in
                conversationRow(conversation)
            }
            pager
        }
    }

    private var emptyText: String {
        if engine.conversationsError != nil { return "History unavailable" }
        return engine.conversationQuery == nil ? "No conversations yet" : "No matches"
    }

    @ViewBuilder private var pager: some View {
        if engine.conversationsPagingError != nil {
            Button("Load Older Conversations") { Task { await engine.loadMoreConversations() } }
                .buttonStyle(.borderless).font(DesktopDesignTokens.Typography.metadata).selectionDisabled()
        } else if engine.conversationsNextCursor != nil {
            DesktopActivityIndicator().controlSize(.small).frame(maxWidth: .infinity).selectionDisabled()
                .onAppear { Task { await engine.loadMoreConversations() } }
                .accessibilityLabel("Loading older conversations")
        }
    }

    static func title(_ conversation: ConversationSummary) -> String {
        conversation.title.isEmpty ? "New conversation" : conversation.title
    }

    private func conversationRow(_ conversation: ConversationSummary) -> some View {
        // The conversation on screen has been read, so it drops its dot at once.
        let unread = conversation.unread && chat.selectedConversationId != conversation.sessionId
        let working = engine.conversationActionsInFlight.contains(conversation.sessionId)
        return HStack(spacing: 6) {
            if unread {
                Circle().fill(DesktopTheme.accent).frame(width: 6, height: 6).accessibilityLabel("Unread")
            }
            if conversation.pinned {
                Image(systemName: "pin.fill").font(.system(size: 9)).foregroundStyle(DesktopTheme.tertiary)
                    .accessibilityLabel("Pinned")
            }
            Text(Self.title(conversation))
                .font(unread ? DesktopDesignTokens.Typography.metadata.weight(.semibold) : DesktopDesignTokens.Typography.metadata)
                .foregroundStyle(unread || chat.selectedConversationId == conversation.sessionId ? DesktopTheme.ink : DesktopTheme.secondary)
                .lineLimit(1)
            Spacer(minLength: 4)
            if chat.answering.conversations.contains(conversation.sessionId) {
                // The mark Ask shows while it works; the usual three dots would read as the row's menu.
                AskActivityIndicator(label: nil, size: 14).accessibilityLabel("Answering")
            }
            if working { DesktopActivityIndicator().controlSize(.mini).accessibilityLabel("Saving") }
            else if hoveredConversation == conversation.sessionId || chat.selectedConversationId == conversation.sessionId {
                Menu { conversationActions(conversation) } label: { DesktopMoreIcon() }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .accessibilityLabel("Actions for \(Self.title(conversation))")
                    .accessibilityIdentifier("sidebar-conversation-actions-" + conversation.sessionId)
            }
        }
        .onHover { inside in
            if inside { hoveredConversation = conversation.sessionId }
            else if hoveredConversation == conversation.sessionId { hoveredConversation = nil }
        }
        .help(Self.title(conversation))
        .padding(.horizontal, 8)
        .frame(minHeight: 28)
        .background { highlight(chat.selectedConversationId == conversation.sessionId && store.destination == .ask) }
        .tag(DesktopSidebarItem.conversation(conversation.sessionId))
        .listRowInsets(EdgeInsets(top: 0, leading: 5, bottom: 0, trailing: 5))
        .listRowSeparator(.hidden)
        .accessibilityIdentifier("sidebar-conversation-" + conversation.sessionId)
        .contextMenu { conversationActions(conversation) }
    }

    @ViewBuilder private func conversationActions(_ conversation: ConversationSummary) -> some View {
        let working = engine.conversationActionsInFlight.contains(conversation.sessionId)
        Button(conversation.pinned ? "Unpin" : "Pin", systemImage: conversation.pinned ? "pin.slash" : "pin") {
            Task { await engine.togglePin(id: conversation.sessionId, pinned: !conversation.pinned) }
        }.disabled(working)
        // The morning brief's conversation cannot be deleted, so it offers no Delete.
        if conversation.isDeletable {
            Button("Delete…", systemImage: "trash", role: .destructive) { deleting = conversation }.disabled(working)
        }
    }

    // MARK: Choosing

    private func choose(_ item: DesktopSidebarItem?) {
        let effect = DesktopSidebarSelection.effect(
            of: item, destination: store.destination, conversation: chat.selectedConversationId
        )
        switch effect {
        case .none: break
        case .show(.approvals): store.approvals.openWaiting()
        case .show(let place): store.destination = place
        case .newConversation:
            store.destination = .ask
            DesktopActionRouter.shared.enqueue(question: nil)
        case .open(let id):
            store.destination = .ask
            chat.show(conversation: id, in: store.apiContext)
        }
    }

    private func delete(_ conversation: ConversationSummary) {
        let open = conversation.sessionId == chat.selectedConversationId || conversation.sessionId == chat.sessionId
        Task {
            await engine.deleteConversation(id: conversation.sessionId)
            if open, engine.conversationActionError == nil { DesktopActionRouter.shared.enqueue(question: nil) }
        }
    }
}

/// The conversation search a sidebar runs: its words, for one library connection.
private struct DesktopConversationQuery: Equatable {
    let text: String
    let revision: Int
}

/// The library's state as a coloured dot and two or three words; when something needs the person it opens Setup.
struct DesktopSidebarStatus: View {
    @Environment(DesktopStore.self) private var store

    var body: some View {
        let status = DesktopLibraryStatus.of(store)
        if status.kind != .ready { indicator(status) }
    }

    private func indicator(_ status: DesktopLibraryStatus) -> some View {
        Button { if status.needsPerson { store.destination = .setup } } label: {
            HStack(spacing: DesktopDesignTokens.Space.small) {
                Circle().fill(status.kind.color).frame(width: 8, height: 8).accessibilityHidden(true)
                Text(status.label).font(DesktopDesignTokens.Typography.metadata.weight(.medium))
                    .foregroundStyle(status.needsPerson ? DesktopTheme.ink : DesktopTheme.secondary)
                Spacer(minLength: 0)
                if status.needsPerson {
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(DesktopTheme.decorative).accessibilityHidden(true)
                }
            }
            .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, DesktopDesignTokens.Space.small)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .allowsHitTesting(status.needsPerson)
        .padding(.horizontal, DesktopDesignTokens.Space.xSmall).padding(.bottom, DesktopDesignTokens.Space.small)
        .accessibilityLabel(Text("Status: \(status.label)"))
        .accessibilityIdentifier("sidebar-status")
    }
}

/// Only the highlight is custom. The table still owns selection, focus and accessibility.
private struct SidebarSelectionStyle: NSViewRepresentable {
    final class Anchor: NSView {
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            (enclosingScrollView?.documentView as? NSTableView)?.selectionHighlightStyle = .none
        }
    }

    func makeNSView(context: Context) -> Anchor { Anchor() }
    func updateNSView(_ view: Anchor, context: Context) {}
}
