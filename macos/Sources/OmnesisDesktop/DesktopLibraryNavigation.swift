// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// A library page opened by value. Documents and people link to each other, so the reader can go
/// document → person → document → … to any depth, as in the portal.
enum DesktopLibraryRoute: Hashable {
    case document(DesktopDocumentSelection)
    case person(DesktopPersonSelection)
    /// Choosing who else a person is; closes together with that person's page once merged.
    case merge(DesktopPersonSelection)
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
        .onChange(of: place) {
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
        page.desktopPushedPage(inFront: navigator?.path.last == route) { navigator?.back(from: route) }
    }

    @ViewBuilder private var page: some View {
        switch route {
        case .document(let selection):
            DesktopDocumentView(selection: selection, context: store.apiContext)
        case .person(let selection):
            DesktopPersonView(selection: selection, context: store.apiContext)
        case .merge(let selection):
            DesktopMergePickerView(person: selection, context: store.apiContext) {
                navigator?.close(.person(selection))
            }
        }
    }
}
