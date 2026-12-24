// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The app's primary navigation menu: the layer that sits *under* the app and
/// is revealed when `MenuRevealContainer` slides the app aside. It drives the
/// active `HomeTab` and lists prior agent sessions beneath the menu rows.
///
/// Layout (top → bottom):
///   - Header: the "Omnesis" wordmark.
///   - Navigation rows: Search, Tasks when the gateway offers it, Notes
///     with an immediate-capture microphone, Sources, People, and gated destinations.
///   - Conversations list: prior agent sessions with the active one
///     highlighted.
///   - A bar held across the bottom carrying the two actions that are never a
///     destination — start a new conversation, and open Settings.
///
/// The two bottom actions are deliberately *not* rows. Everything in the
/// scrolling list answers "where do I want to be"; these answer "do the thing"
/// and "change how the app behaves", and both need to stay reachable however
/// far the conversation history has been scrolled. The list scrolls under the
/// bar and rests clear of it, since the bar is a safe-area inset.
///
/// The drawer names destinations and marks the ones that need attention with a
/// trailing amber triangle; it never carries a sentence of diagnostics. What is
/// broken, and the repair, belong to the surface that owns the subject — a
/// model that cannot run is stated and fixed on Settings → Models.
///
/// It owns no gestures and no offset of its own: revealing it, and the drag
/// that does so, belong to `MenuRevealContainer`. `isOpen` is here so the
/// drawer can refresh what it shows as it comes into view, and dismiss itself
/// once a row has been chosen.
@available(iOS 17.0, *)
struct MainMenuDrawer: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openCapture) private var openCapture
    @Environment(\.menuPresentation) private var presentation
    @Binding var isOpen: Bool
    @Binding var selection: HomeTab
    let onOpenSettings: () -> Void
    var onSelectDestination: (() -> Void)?
    @State private var showPendingNotes: Bool = false
    @State private var warningClock = Date()
    @State private var warningDeadlineTask: Task<Void, Never>?

    /// Whether the menu is in view: opened as a drawer, or standing as a
    /// docked sidebar, which is never "opened" at all.
    private var isShowing: Bool {
        isOpen || presentation.showsSidebar
    }

    var body: some View {
        panel
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.bgDrawer.ignoresSafeArea())
            .sheet(isPresented: $showPendingNotes) {
                PendingNotesDiagnosticSheet()
                    .environment(store)
                    .omnesisColorScheme()
            }
            // Refresh drawer state each time it opens — the same refresh-on-open
            // cadence for both surfaces the drawer shows, no live push:
            //   - The Tasks count. The store's refresh zeroes it against a
            //     gateway that does not serve Tasks.
            //   - The Privacy badge. A held answer expires, so the count has to
            //     be read afresh rather than carried from whenever the Privacy
            //     screen was last visited.
            //   - The conversation list. The agent SSE feed is scoped to the
            //     active session's transcript, so a conversation created or
            //     advanced on another device never pushes to us; re-fetching on
            //     open is how the list picks up cross-device activity without a
            //     full relaunch.
            //
            // A docked sidebar is in view all the time, so it refreshes when
            // it appears and again whenever the user moves to another
            // section, the moment a drawer would have been opened.
            .onChange(of: isShowing) { _, nowOpen in
                if nowOpen {
                    refreshOnShow()
                } else {
                    warningDeadlineTask?.cancel()
                }
            }
            .onAppear {
                if presentation.showsSidebar { refreshOnShow() }
            }
            .onChange(of: selection) { _, _ in
                if presentation.showsSidebar { refreshOnShow() }
            }
            .task(id: isShowing) {
                guard isShowing else { return }
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(15)) } catch { return }
                    await store.refreshGatewayStats()
                }
            }
            .onChange(of: store.notes.pending) { _, _ in
                scheduleWarningDeadline()
            }
            .onDisappear { warningDeadlineTask?.cancel() }
            // The drawer is built once, under the app, before `/status` has
            // said whether Tasks exists; read the count as soon as it does.
            .task(id: store.tasksAvailable) {
                if store.tasksAvailable { await store.refreshTasksTodayCount() }
            }
    }

    private var panel: some View {
        // One scroll context spans the whole menu: header → navigation rows
        // → "Conversations" → prior sessions. With a long history, scrolling
        // lifts the navigation rows off-screen so the full viewport can show
        // conversations. Only the action bar is pinned, because its two
        // actions have to stay reachable at any scroll position.
        ScrollView {
            VStack(spacing: 0) {
                header
                menuSection
                conversationsHeader
                AgentConversationsList(isShowing: isShowing || presentation.showsSidebar, onSelect: { item in
                    AutomationTouchLog.menuAction("menu.conversation")
                    // Always return to the Agent surface before resuming
                    // — taps from non-Agent sections (e.g. Search) would
                    // otherwise load the conversation in the background
                    // without bringing its transcript on-screen.
                    select(.agent)
                    Task { await store.agent.resumeConversation(id: item.sessionId) }
                })
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await store.agent.refreshConversations() }
        // The bar is an inset, not an overlay: the list scrolls *under* it but
        // comes to rest clear of it, and the room it needs is measured from
        // the bar itself. A hand-kept constant would drift the moment the
        // bar's padding changed, and would be wrong outright at large Dynamic
        // Type, leaving the last conversation stranded behind it.
        .safeAreaInset(edge: .bottom, spacing: 0) { actionBar }
    }

    private var header: some View {
        HStack {
            Text("Omnesis")
                .scaledFont(size: 22, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
            Spacer()
        }
        .padding(.horizontal, Theme.Spacing.md)
        .padding(.top, Theme.Spacing.sm)
        .padding(.bottom, Theme.Spacing.md)
    }

    /// The two actions that are not destinations, held across the bottom of
    /// the menu so neither scrolls away: open Settings, and start a fresh
    /// conversation. Settings is a quiet round target on the leading side;
    /// Ask is the app's one primary action, carries the accent fill, and sits
    /// trailing — under the thumb, and on the side the app itself is on.
    private var actionBar: some View {
        HStack(spacing: Theme.Spacing.md) {
            Button {
                AutomationTouchLog.menuAction("menu.settings")
                onOpenSettings()
            } label: {
                Image(systemName: "gearshape")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(Theme.textPrimary)
                    .frame(width: Theme.tapTarget, height: Theme.tapTarget)
                    .background(Circle().fill(Theme.bgSecondary))
                    .contentShape(Circle())
                    .overlay(alignment: .topTrailing) {
                        if store.statusSnapshot?.modelHealth?.needsAttention == true {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(Theme.warning)
                                .accessibilityHidden(true)
                        }
                    }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(store.statusSnapshot?.modelHealth?.needsAttention == true
                ? "Settings, models need attention" : "Settings")
            .accessibilityIdentifier("menu.settings")

            Spacer(minLength: 0)

            Button {
                AutomationTouchLog.menuAction("menu.newConversation")
                store.agent.newConversation()
                select(.agent)
            } label: {
                HStack(spacing: Theme.Spacing.sm) {
                    Image(systemName: "square.and.pencil")
                        .font(.system(size: 16, weight: .semibold))
                    Text("Ask")
                        .scaledFont(size: 16, weight: .semibold)
                }
                .foregroundStyle(.white)
                .padding(.horizontal, Theme.Spacing.lg)
                .padding(.vertical, Theme.Spacing.md)
                .background(Capsule().fill(Theme.accent))
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("New conversation")
        }
        .padding(.horizontal, Theme.Spacing.md)
        .padding(.top, Theme.Spacing.sm)
        .padding(.bottom, Theme.Spacing.md)
        // The bar absorbs taps across its whole footprint, including the gap
        // between the two buttons. Without this the gap is not hit-testable
        // and a tap there lands on whatever conversation row happens to be
        // scrolled behind the fade, which the user can barely see.
        .contentShape(Rectangle())
        // The list scrolls *under* the bar rather than stopping at it, so the
        // fade is what keeps the last row legible as it passes behind. It
        // reaches above the bar's own box, and past the home indicator below.
        //
        // The ramp runs the full height of that box rather than finishing
        // half way down it: completing early leaves a flat slab from the
        // buttons' waistline to the bottom of the screen, and the eye reads
        // that hard line as the edge of the menu. It also stops short of
        // opaque, so a row passing behind the very bottom is still faintly
        // there instead of being cut off mid-word.
        .background(
            LinearGradient(
                stops: [
                    .init(color: Theme.bgDrawer.opacity(0), location: 0.0),
                    .init(color: Theme.bgDrawer.opacity(0.55), location: 0.45),
                    .init(color: Theme.bgDrawer.opacity(0.82), location: 1.0),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .padding(.top, -Theme.Spacing.xl)
            .ignoresSafeArea(edges: .bottom)
            .allowsHitTesting(false)
        )
    }

    /// Navigation destinations form one continuous list — every row here is a
    /// place to go, which is why starting a conversation is not among them and
    /// lives on the action bar instead. Experimental gating hides some rows
    /// unless the mode is active.
    private var menuSection: some View {
        VStack(spacing: 0) {
            row(id: "search", icon: "magnifyingglass", label: "Search", isActive: selection == .search) {
                select(.search)
            }
            // Lab gates come from the paired gateway.
            if store.tasksAvailable {
                row(
                    id: "tasks",
                    icon: "checklist",
                    label: TaskJournal.menuLabel(todayCount: store.tasksTodayCount),
                    isActive: selection == .tasks
                ) {
                    select(.tasks)
                }
            }

            notesRow
            row(id: "sources", icon: "square.grid.2x2", label: "Sources", isActive: selection == .sources) {
                select(.sources)
            }
            row(id: "people", icon: "person.2", label: "People", isActive: selection == .people) {
                select(.people)
            }
            // Privacy is a standard control surface, not an experimental one:
            // an integration asking a question can require an owner decision
            // in ordinary operation, and the badge is how the owner learns a
            // decision is waiting without opening the screen.
            row(
                id: "audit",
                icon: "checkmark.shield",
                label: "Audit",
                isActive: selection == .privacy,
                badge: store.privacyPendingCount,
                badgeDescription: "decisions waiting for you"
            ) {
                select(.privacy)
            }

            if store.watchesEnabled {
                row(
                    id: "watches",
                    // An eye rather than a bell: a watch is a standing question
                    // about the corpus, and most of them never notify at all.
                    icon: "eye",
                    label: "Watches",
                    isActive: selection == .watches
                ) {
                    select(.watches)
                }
            }

            if store.recordingsEnabled {
                row(
                    id: "recordings",
                    icon: "waveform",
                    label: "Recordings",
                    isActive: selection == .recordings
                ) {
                    select(.recordings)
                }
            }
        }
    }

    /// History, immediate capture and exceptional queue recovery are sibling targets.
    private var notesRow: some View {
        let warningCount = store.notes.warnedPending(now: warningClock).count
        return row(
            id: "notes",
            icon: "note.text",
            label: "Notes",
            isActive: selection == .notes,
            warning: warningCount > 0
                ? RowWarning(
                    label: "\(warningCount) unsent \(warningCount == 1 ? "note" : "notes"). "
                        + "Show delivery details",
                    onTap: { showPendingNotes = true }
                )
                : nil,
            trailingAction: RowAction(id: "tellOmnesis", icon: "mic.fill", label: "Tell Omnesis") {
                close()
                openCapture?()
            }
        ) {
            select(.notes)
        }
    }

    private func refreshOnShow() {
        Task { await store.refreshGatewayStats() }
        Task { await store.refreshTasksTodayCount() }
        Task { await store.refreshPrivacyPendingCount() }
        Task { await store.agent.refreshConversations() }
        // Siri and Watch capture can enqueue through separate store instances
        // while the app is alive. Disk is the queue authority, so refresh
        // before deciding whether the warning triangle belongs in the drawer.
        Task { await store.notes.refreshPending() }
        scheduleWarningDeadline()
    }

    /// Redraw exactly when the oldest quiet note crosses the five-minute
    /// threshold. Queue changes reschedule this one-shot task, so there is
    /// no polling timer and no stale warning after delivery/discard.
    private func scheduleWarningDeadline() {
        warningDeadlineTask?.cancel()
        let now = Date()
        warningClock = now
        guard isShowing, let deadline = store.notes.nextWarningDeadline(now: now) else { return }
        let delay = max(0, deadline.timeIntervalSince(now))
        warningDeadlineTask = Task {
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            guard !Task.isCancelled else { return }
            warningClock = Date()
        }
    }

    private var conversationsHeader: some View {
        HStack {
            Text("Conversations")
                .scaledFont(size: 14, weight: .medium)
                .foregroundStyle(Theme.textMuted)
            Spacer()
        }
        .padding(.horizontal, Theme.Spacing.md)
        .padding(.top, Theme.Spacing.lg)
        .padding(.bottom, Theme.Spacing.sm)
    }

    /// One navigation row. `warning` is the drawer's single way to say "this
    /// destination needs attention", and never a sentence of diagnostics.
    private func row(
        id: String,
        icon: String,
        label: String,
        isActive: Bool,
        badge: Int = 0,
        badgeDescription: String = MenuBadge.unreadDescription,
        warning: RowWarning? = nil,
        trailingAction: RowAction? = nil,
        action: @escaping () -> Void
    )
        -> some View {
        HStack(spacing: 0) {
            Button {
                AutomationTouchLog.menuAction("menu.\(id)")
                action()
            } label: {
                HStack(spacing: 14) {
                    Image(systemName: icon)
                        .font(.system(size: 18))
                        .foregroundStyle(isActive ? Theme.accent : Theme.textPrimary)
                        .frame(width: 22)
                    Text(label)
                        .scaledFont(size: 18, weight: isActive ? .semibold : .regular)
                        .foregroundStyle(Theme.textPrimary)
                    Spacer()
                    if badge > 0 {
                        MenuBadge(count: badge, describing: badgeDescription)
                    }
                    if let warning, warning.onTap == nil {
                        warningGlyph
                            .accessibilityLabel(warning.label)
                    }
                }
                .padding(.leading, Theme.Spacing.md)
                // A warning row ends in a 48pt glyph block, whichever shape the
                // triangle takes, so the two align down the trailing edge when
                // both are on screen. Rows without one pad to the margin.
                .padding(.trailing, warning == nil && trailingAction == nil ? Theme.Spacing.md : 0)
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("menu.\(id)")

            if let warning, let onTap = warning.onTap {
                Button(action: onTap) {
                    // Its own target, so it takes the full 48pt touch height
                    // the row's padded label already spans.
                    warningGlyph
                        .frame(height: 48)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(warning.label)
            }
            if let trailingAction {
                Button {
                    AutomationTouchLog.menuAction("menu.\(trailingAction.id)")
                    trailingAction.onTap()
                } label: {
                    Image(systemName: trailingAction.icon)
                        .font(.system(size: 17, weight: .medium))
                        .foregroundStyle(Theme.accent)
                        .frame(width: 34, height: 34)
                        .background(Theme.accent.opacity(0.1), in: RoundedRectangle(cornerRadius: Theme.Radius.large))
                        .frame(width: 48, height: 48)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(trailingAction.label)
                .accessibilityIdentifier("menu.\(trailingAction.id)")
            }
        }
        .background(isActive ? Theme.accent.opacity(0.14) : Color.clear)
    }

    struct RowAction {
        let id: String
        let icon: String
        let label: String
        let onTap: () -> Void
    }

    /// A row's attention marker: an amber triangle at the trailing edge, sized
    /// so both shapes line up. `onTap` gives it its own target for the one case
    /// where it leads somewhere the row does not — unsent notes open delivery
    /// details while the Notes title still opens history. Left nil, the row is a
    /// single target whose own action is the repair route.
    ///
    /// The label is not optional: an unlabelled triangle is a visible warning
    /// that VoiceOver cannot announce.
    struct RowWarning {
        let label: String
        var onTap: (() -> Void)?
    }

    /// The marker itself. Fixed **width** only: a 48pt block at the trailing
    /// edge centres the triangle identically in both shapes, so the two line up
    /// when marked rows and the Notes microphone are on screen together. Height is
    /// left to the row, which would otherwise grow to 48pt of glyph plus its
    /// own vertical padding and sit taller than every unmarked row.
    private var warningGlyph: some View {
        Image(systemName: "exclamationmark.triangle.fill")
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(Theme.warning)
            .frame(width: 48)
    }

    private func select(_ tab: HomeTab) {
        onSelectDestination?()
        selection = tab
        close()
    }

    private func close() {
        withAnimation(MenuReveal.openCloseAnimation) { isOpen = false }
    }
}

/// Small notification-style count pill for a drawer row. In-app only — this is
/// opt-in attention on a surface the user already opened, never an OS app-icon
/// badge or a push. Caps at `99+` so a large backlog never widens the row.
@available(iOS 17.0, *)
private struct MenuBadge: View {
    /// What the number counts, spoken after it. The pill itself is a bare
    /// digit, so without this VoiceOver announces a number and nothing else.
    static let unreadDescription = "unread"

    let count: Int
    var describing: String = unreadDescription

    var body: some View {
        Text(count > 99 ? "99+" : "\(count)")
            .scaledFont(size: 13, weight: .semibold)
            .monospacedDigit()
            .foregroundStyle(.white)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(Capsule().fill(Theme.accent))
            .accessibilityLabel("\(count) \(describing)")
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("MainMenuDrawer — open, agent selected") {
    @Previewable @State var isOpen = true
    @Previewable @State var selection: HomeTab = .agent
    return ZStack(alignment: .leading) {
        Theme.bgDrawer.ignoresSafeArea()
        MainMenuDrawer(isOpen: $isOpen, selection: $selection, onOpenSettings: {})
            .frame(width: MenuReveal.menuWidth(forContainerWidth: 393), alignment: .leading)
            .environment(AppStore.preview(agentPreview: PreviewMocks.agentConversationsRich))
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("MainMenuDrawer — open, sources selected") {
    @Previewable @State var isOpen = true
    @Previewable @State var selection: HomeTab = .sources
    return ZStack(alignment: .leading) {
        Theme.bgDrawer.ignoresSafeArea()
        MainMenuDrawer(isOpen: $isOpen, selection: $selection, onOpenSettings: {})
            .frame(width: MenuReveal.menuWidth(forContainerWidth: 393), alignment: .leading)
            .environment(AppStore.preview(agentPreview: PreviewMocks.agentConversationsRich))
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("MainMenuDrawer - experimental entries shown") {
    @Previewable @State var isOpen = true
    @Previewable @State var selection: HomeTab = .agent
    return ZStack(alignment: .leading) {
        Theme.bgDrawer.ignoresSafeArea()
        MainMenuDrawer(isOpen: $isOpen, selection: $selection, onOpenSettings: {})
            .frame(width: MenuReveal.menuWidth(forContainerWidth: 393), alignment: .leading)
            .environment(AppStore.preview(
                statusSnapshot: PreviewMocks.statusSnapshotExperimental,
                agentPreview: PreviewMocks.agentConversationsRich
            ))
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("MainMenuDrawer — Tasks for today") {
    @Previewable @State var isOpen = true
    @Previewable @State var selection: HomeTab = .agent
    return ZStack(alignment: .leading) {
        Theme.bgDrawer.ignoresSafeArea()
        MainMenuDrawer(isOpen: $isOpen, selection: $selection, onOpenSettings: {})
            .frame(width: MenuReveal.menuWidth(forContainerWidth: 393), alignment: .leading)
            .environment(AppStore.preview(
                statusSnapshot: PreviewMocks.statusSnapshotTasks,
                tasksTodayCount: 4,
                agentPreview: PreviewMocks.agentConversationsWithMorningBrief
            ))
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("MainMenuDrawer — Privacy decisions waiting") {
    @Previewable @State var isOpen = true
    @Previewable @State var selection: HomeTab = .agent
    return ZStack(alignment: .leading) {
        Theme.bgDrawer.ignoresSafeArea()
        MainMenuDrawer(isOpen: $isOpen, selection: $selection, onOpenSettings: {})
            .frame(width: MenuReveal.menuWidth(forContainerWidth: 393), alignment: .leading)
            .environment(AppStore.preview(
                privacyPendingCount: 2,
                agentPreview: PreviewMocks.agentConversationsRich
            ))
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("MainMenuDrawer — empty conversations") {
    @Previewable @State var isOpen = true
    @Previewable @State var selection: HomeTab = .agent
    return ZStack(alignment: .leading) {
        Theme.bgDrawer.ignoresSafeArea()
        MainMenuDrawer(isOpen: $isOpen, selection: $selection, onOpenSettings: {})
            .frame(width: MenuReveal.menuWidth(forContainerWidth: 393), alignment: .leading)
            .environment(AppStore.preview(agentPreview: .init()))
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("Menu — Models warning") {
    MainMenuDrawer(isOpen: .constant(true), selection: .constant(.agent), onOpenSettings: {})
        .frame(width: MenuReveal.menuWidth(forContainerWidth: 393))
        .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotModelHealth))
        .preferredColorScheme(.dark)
}

#endif
#endif
