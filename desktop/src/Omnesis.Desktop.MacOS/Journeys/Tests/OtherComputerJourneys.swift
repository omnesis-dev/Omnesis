// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

/// Another computer of the owner keeps the library.
final class OtherComputerJourneys: Journey {
    override func prepare() throws {
        try around.ask("keepLibrary")
    }

    func testCollectForTheLibraryOfAnotherComputerThenStop() throws {
        try join(collecting: true)
        try settle()
        try addNotes()
        try find(.greenhouse)
        XCTAssertTrue(try around.holds(Written.greenhouse.word), "The other computer does not have what this Mac collected")
        // What other computers collected is there too.
        try find(.minutes)
        picture("found")

        try open("settings")
        try click("settings-collecting")
        try see("collecting-on")
        try click("collecting-stop")
        try see("collecting-data-keep", within: Self.work)
        picture("stopping")
        try click("collecting-confirm-stop")
        // The window starts over without its collector, which closes the page that stopped it.
        try see(button("This Mac only uses your library"), within: Self.work)
        try open("sources")
        try see("sources-uses-library-only")
        picture("stopped")
        try find(.greenhouse)
    }

    func testOnlyUseTheLibraryOfAnotherComputerThenLeaveIt() throws {
        try join(collecting: false)
        try find(.minutes)
        try click(result(.minutes))
        try see(text(Written.minutes.word))
        picture("document")

        try open("ask")
        try write("When is the regatta?", in: element("chat-input"))
        try click("chat-send")
        try see(text("The regatta is on the second Saturday of June."), within: Self.work)
        picture("answer")

        try open("sources")
        try see("sources-uses-library-only")
        gone(element("add-source"))
        picture("sources")

        try eraseOmnesis()
        try see(element(startingWith: "removal-outcome-message"), within: Self.work)
        picture("left")
        XCTAssertTrue(try around.holds(Written.minutes.word), "The library on the other computer lost its document")
    }

    /// From a Mac that never ran Omnesis to the open library of the other computer.
    private func join(collecting: Bool) throws {
        try click("find-library", within: Self.work)
        try click(collecting ? "join-collect" : "join-use-only")
        picture("choice")
        try click("join-sign-in")
        try signIn()
        try click(element(startingWith: "runtime-prompt-choice-"), within: Self.work)
        try signIn()
        try compareCodes()
        if collecting {
            try signIn()
            try see(text("Check the collection code"), within: Self.work)
            try compareCodes()
        }
        try see("sidebar-place-search", within: Self.work)
        picture("library")
    }

    private func signIn() throws {
        try allowPage()
        try around.ask("signIn")
    }

    /// The library lets this Mac in after its owner compared the code on both computers.
    private func compareCodes() throws {
        let code = try said(see("comparison-code", within: Self.work))
        picture("code-\(code)")
        try around.ask("approve", code)
        try click("runtime-prompt-approve")
        gone(text(code), within: Self.work)
    }
}
