// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// A library page opened by value. Documents and people link to each other, so the reader can go
/// document → person → document → … to any depth, as in the portal.
enum DesktopLibraryRoute: Hashable {
    case document(DesktopDocumentSelection)
    case person(DesktopPersonSelection)
    /// Choosing who else a person is; closes once merged, back to that person's page, which then
    /// waits for the merge to show.
    case merge(DesktopPersonSelection)
    /// A place's own page, such as a source's page or an editor opened via a binding.
    case place(DesktopPlacePage)
}

/// A page a place builds itself. Two are the same page when their ids match.
struct DesktopPlacePage: Hashable {
    let id: String
    let didPop: (() -> Void)?
    let build: () -> AnyView

    init(id: String, didPop: (() -> Void)? = nil, build: @escaping () -> AnyView) {
        self.id = id
        self.didPop = didPop
        self.build = build
    }

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id }
    func hash(into hasher: inout Hasher) { hasher.combine(id) }
}

/// The pages pushed in the content area, as one list of values. Every library page opens the next
/// one through `open(_:)`, and only `DesktopLibraryStack` turns a value into a page, so no page
/// declares a destination of its own inside another pushed page.
@MainActor @Observable
final class DesktopLibraryNavigator {
    var path: [DesktopLibraryRoute] = []

    init(path: [DesktopLibraryRoute] = []) {
        self.path = path
    }

    func open(_ route: DesktopLibraryRoute) {
        path.append(route)
    }

    /// Goes back from `route` when it is the page in front; a page further down never closes the
    /// pages above it this way.
    func back(from route: DesktopLibraryRoute) {
        if path.last == route { path.removeLast() }
    }

    /// Closes the topmost page for `route` and every page opened on top of it.
    func close(_ route: DesktopLibraryRoute) {
        if let index = path.lastIndex(of: route) { path.removeSubrange(index...) }
    }

    /// A bound page uses the same value path as documents and people. Registration of a
    /// second navigationDestination(isPresented:) in a pushed page can loop in SwiftUI's
    /// NavigationStackChildren layout on macOS. Build once, when the binding becomes true.
    func present(id: AnyHashable, binding: Binding<Bool>, build: () -> AnyView) {
        guard binding.wrappedValue else { return closePresented(id: id) }
        guard presentedIndex(id: id) == nil else { return }
        let key = "presented-\(id)"
        let page = build()
        open(.place(DesktopPlacePage(id: key, didPop: {
            if binding.wrappedValue { binding.wrappedValue = false }
        }) { page }))
    }

    func isPresented(id: AnyHashable) -> Bool {
        presentedIndex(id: id) != nil
    }

    private func presentedIndex(id: AnyHashable) -> Int? {
        path.firstIndex {
            if case .place(let page) = $0 { return page.id == "presented-\(id)" }
            return false
        }
    }

    func closePresented(id: AnyHashable) {
        if let index = presentedIndex(id: id) { path.removeSubrange(index...) }
    }

    /// Closes a presented page together with the page that opened it, back to the one before both.
    func closeWithOpener(id: AnyHashable) -> Bool {
        guard let index = presentedIndex(id: id), index > 0 else { return false }
        path.removeSubrange((index - 1)...)
        return true
    }

    /// The system Back button, dismiss(), keyboard shortcuts, and a sidebar change can all
    /// shorten the path. Reconcile removed bindings after the path transaction, deepest first.
    func reconcilePoppedPages(from previous: [DesktopLibraryRoute]) {
        for route in previous.reversed() {
            guard case .place(let page) = route, let didPop = page.didPop, !path.contains(route) else { continue }
            didPop()
        }
    }

    func isInFront(_ route: DesktopLibraryRoute) -> Bool {
        path.last == route
    }
}

private struct DesktopLibraryNavigatorKey: EnvironmentKey {
    static let defaultValue: DesktopLibraryNavigator? = nil
}

extension EnvironmentValues {
    var desktopLibraryNavigator: DesktopLibraryNavigator? {
        get { self[DesktopLibraryNavigatorKey.self] }
        set { self[DesktopLibraryNavigatorKey.self] = newValue }
    }
}

/// Place the navigator above the split view. A destination in its detail column can be
/// hosted outside the stack's own environment. All pages must share this window's navigator,
/// including the pages opened via a binding from another pushed page.
struct DesktopLibrarySplit<Sidebar: View, Detail: View>: View {
    @State private var navigator = DesktopLibraryNavigator()
    @State private var columns = NavigationSplitViewVisibility.all
    let place: AnyHashable
    @ViewBuilder var sidebar: () -> Sidebar
    @ViewBuilder var detail: () -> Detail

    var body: some View {
        NavigationSplitView(columnVisibility: $columns) {
            sidebar()
        } detail: {
            DesktopLibraryStack(place: place, navigator: navigator, root: detail)
        }
        .navigationSplitViewStyle(.balanced)
        .environment(\.desktopLibraryNavigator, navigator)
    }
}

/// The content area's navigation stack. Library pages are pushed by value and built here, once,
/// for every depth. When `place` changes (another sidebar place), the pushed pages close at once.
struct DesktopLibraryStack<Root: View>: View {
    @State private var navigator: DesktopLibraryNavigator
    private let place: AnyHashable?
    private let root: Root

    @MainActor init(place: AnyHashable? = nil, navigator: DesktopLibraryNavigator? = nil, @ViewBuilder root: () -> Root) {
        _navigator = State(initialValue: navigator ?? DesktopLibraryNavigator())
        self.place = place
        self.root = root()
    }

    var body: some View {
        NavigationStack(path: $navigator.path) {
            root.navigationDestination(for: DesktopLibraryRoute.self) { route in
                // Set on the page itself: in the split view's detail column a pushed page does not
                // inherit the environment set around the stack.
                DesktopLibraryPage(route: route).environment(\.desktopLibraryNavigator, navigator)
            }
        }
        .environment(\.desktopLibraryNavigator, navigator)
        .onChange(of: navigator.path) { previous, _ in navigator.reconcilePoppedPages(from: previous) }
        .onChange(of: place) {
            // Writing the path when nothing is pushed would still count as a change to it, and the stack would
            // answer in the same frame as the sidebar.
            guard !navigator.path.isEmpty else { return }
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { navigator.path.removeAll() }
        }
    }
}

/// One pushed library page, with the same Back keys as every other pushed page.
private struct DesktopLibraryPage: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.desktopLibraryNavigator) private var navigator
    let route: DesktopLibraryRoute

    var body: some View {
        page.desktopPushedPage(inFront: navigator?.isInFront(route) ?? true) { navigator?.back(from: route) }
    }

    @ViewBuilder private var page: some View {
        switch route {
        case .document(let selection):
            // Two consecutive readers have the same view type. Keep their loaded records,
            // scroll positions and toolbar commands scoped to their own selections.
            DesktopDocumentView(selection: selection, context: store.apiContext).id(selection)
        case .person(let selection):
            DesktopPersonView(selection: selection, context: store.apiContext)
        case .merge(let selection):
            DesktopMergePickerView(person: selection, context: store.apiContext) { otherId in
                navigator?.close(.merge(selection))
                NotificationCenter.default.post(
                    name: .desktopPeopleMerged, object: DesktopPeopleMerge(personId: selection.id, otherId: otherId)
                )
            }
        case .place(let page):
            page.build()
        }
    }
}

/// Keep the place the person came from on the stack, including any draft or search.
struct DesktopSourceSetupAction: View {
    static let useOnlyMessage = "Add sources on the computer that keeps your library, or choose to collect from this Mac too."

    @Environment(DesktopStore.self) private var store
    @Environment(\.desktopLibraryNavigator) private var navigator

    var body: some View {
        let useOnly = store.state.usesLibraryOnly
        Button(useOnly ? "Collect from This Mac" : "Add a Source") {
            guard let navigator else {
                store.destination = .sources
                return
            }
            let store = store
            navigator.open(.place(DesktopPlacePage(id: useOnly ? "collect-here" : "add-source") {
                if useOnly { return AnyView(DesktopCollectingView().environment(store)) }
                return AnyView(DesktopAddSourcePage().environment(store))
            }))
        }
        .buttonStyle(DesktopButtonStyle(primary: true))
        .accessibilityIdentifier("library-source-setup")
    }
}
