// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// The browser a sign-in opens in, over the app.
@MainActor
protocol SignInBrowser: AnyObject {
    /// Shows `url` until it ends at an `omnesis:` address, which is returned,
    /// or until the person or `close()` ends it.
    func open(_ url: URL) async -> URL?
    func close()
}

/// One sign-in's time in the browser: opens its pages, and has what comes back
/// before the browser closes.
@MainActor
@Observable
final class SignInVisit {
    enum Phase: Equatable {
        case notOpened
        case open
        /// The person closed the page. The sign-in goes on, and can still come
        /// back from another browser on this phone.
        case closed
        /// The sign-in came back.
        case back
    }

    private(set) var phase: Phase

    /// Called once, with a code or a refusal.
    @ObservationIgnored var onReturn: (SignInReturn) -> Void = { _ in }
    @ObservationIgnored private let browser: SignInBrowser
    @ObservationIgnored private var route: SignInRoute?
    @ObservationIgnored private var catcher: SignInCatcher?
    /// The last listener giving its address back.
    @ObservationIgnored private var closing: Task<Void, Never>?
    /// Counts the pages, so that nothing meant for one reaches the next.
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private var wasInBackground = false
    @ObservationIgnored private var isBusy = false
    @ObservationIgnored private var isOver = false

    init(browser: SignInBrowser, phase: Phase = .notOpened) {
        self.browser = browser
        self.phase = phase
    }

    /// Opens the sign-in, once the app is ready for its return. Answers false
    /// when the address it returns to is taken on this phone.
    func open(_ route: SignInRoute) async -> Bool {
        guard !isBusy, !isOver, phase != .back, phase != .open else { return true }
        let turn = turn
        isBusy = true
        defer { if turn == self.turn { isBusy = false } }
        self.route = route
        guard await listen() else { return false }
        guard !isOver, turn == self.turn else { return true }
        phase = .open
        Task { [weak self, browser] in
            guard let self, phase == .open, !isOver, turn == self.turn else { return }
            let end = await browser.open(route.opening)
            guard turn == self.turn else { return }
            if let end { receive(end, on: route) }
            if phase == .open { phase = .closed }
        }
        return true
    }

    private func listen() async -> Bool {
        guard case .caught(_, let plan) = route else { return true }
        let turn = turn
        let last = catcher
        catcher = nil
        await last?.close()
        await closing?.value
        guard !isOver, phase != .back, turn == self.turn else { return true }
        let pages = SignInCatcher.Pages(
            done: .init(title: AddSourceCopy.pageDoneTitle, text: AddSourceCopy.pageDone),
            refused: .init(title: AddSourceCopy.pageRefusedTitle, text: AddSourceCopy.pageRefused)
        )
        let next = await SignInCatcher.listen(for: plan, pages: pages) { [weak self] back in
            Task { @MainActor in
                guard let self, turn == self.turn else { return }
                self.take(back)
            }
        }
        guard !isOver, turn == self.turn else {
            await next?.close()
            return true
        }
        catcher = next
        return next != nil
    }

    func enterBackground() {
        wasInBackground = true
    }

    /// iOS takes the listening sockets of a suspended app away without saying
    /// so, and the page may still be about to come back.
    func enterForeground() async {
        guard wasInBackground else { return }
        wasInBackground = false
        guard catcher != nil, !isBusy else { return }
        let turn = turn
        isBusy = true
        defer { if turn == self.turn { isBusy = false } }
        _ = await listen()
    }

    /// Takes the address the sign-in page opens this app with.
    func receive(_ address: URL, on route: SignInRoute) {
        guard case .throughPage(_, let state) = route else { return }
        take(SignInReturn(appAddress: address, state: state))
    }

    private func take(_ back: SignInReturn) {
        guard back != .ignored, phase != .back, !isOver else { return }
        phase = .back
        letGo()
        onReturn(back)
    }

    /// Closes the page and stops waiting for it, ready for the sign-in's next one.
    func reset() {
        guard !isOver else { return }
        turn += 1
        isBusy = false
        phase = .notOpened
        route = nil
        letGo()
    }

    /// Closes the page and stops waiting, for good.
    func end() {
        isOver = true
        if phase == .open { phase = .closed }
        letGo()
    }

    private func letGo() {
        browser.close()
        guard let catcher else { return }
        self.catcher = nil
        closing = Task { await catcher.close() }
    }
}
