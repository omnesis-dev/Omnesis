// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

/// This Mac keeps its owner's library.
final class LibraryJourneys: Journey {
    func testCreateALibraryCollectAFolderAndFindItsNote() throws {
        try createLibrary()
        try addNotes()
        try find(.greenhouse)
        picture("found")
        try click(result(.greenhouse))
        try see("chat-document-title")
        try see(text(Written.greenhouse.word))
        picture("document")

        try quitAndOpen()
        try find(.greenhouse)
        picture("after-opening-again")
    }

    func testLookAroundTheLibraryRemoveASourceThenEraseEverything() throws {
        try createLibrary()
        try tellOmnesis()
        try lookAround()
        try addNotes()
        try pauseAndResumeNotes()
        // What was collected stays while a source is paused, and goes when it is removed.
        try find(.greenhouse)
        try removeNotes()

        try eraseOmnesis()
        try see(element(startingWith: "removal-outcome-message"), within: Self.work)
        try see(text("Omnesis has stopped on this Mac"))
        picture("erased")
    }

    private func tellOmnesis() throws {
        let told = "The canoe is stored at the boathouse until April."
        try open("tell-omnesis")
        try write(told, in: element("notes-composer"))
        try click("notes-save")
        try see(text(told))
        picture("note")
    }

    private func lookAround() throws {
        try open("devices")
        try click("devices-connect")
        try see(element(startingWith: "connect-device-"))
        picture("connect-a-device")

        try open("assistants")
        try click("assistant-policies")
        try see(text("Before an answer leaves your library"))
        picture("policies")
        try open("audit")
        try see(text("What assistants asked, read and watched, and what left your library."))
        picture("audit")

        try open("settings")
        try see(text("Your library is connected"))
        try see("settings-storage")
        picture("settings-general")
        for (tab, shown) in [
            ("ai", "Standing instructions"), ("backups", "Saved backups and exports"), ("storage", "Size limit"),
            ("memory", "Memory limits"), ("privacy", "External AI services"),
        ] {
            try click("settings-tab-\(tab)")
            try see(text(shown))
            picture("settings-\(tab)")
        }
        try click("settings-tab-updates")
        try see("update-status")
        picture("settings-updates")
    }

    private func pauseAndResumeNotes() throws {
        try open("sources")
        try click(source)
        try click("source-settings-pause")
        try see("source-settings-resume")
        picture("paused")
        try click("source-settings-resume")
        try see("source-settings-pause")
        gone(element("source-settings-resume"))
    }

    private func removeNotes() throws {
        try open("sources")
        try click(source)
        try click("source-settings-remove")
        try agree("Remove")
        try see("source-settings-removed", within: Self.work)
        picture("removed")
        try open("search")
        try write(Written.greenhouse.word, in: element("library-search-input"))
        try click("library-search-submit")
        try see(text("No results for"))
    }

    private func createLibrary() throws {
        try click("create-library", within: Self.work)
        try see("library-location")
        picture("where")
        try click("use-this-mac")
        try click("account-terms", within: Self.work)
        try click("connect-account")
        try see("account-step-detail", within: Self.work)
        try allowPage()
        picture("account")
        try around.ask("createAccount")
        try see("sidebar-place-search", within: Self.work)
        try settle()
    }
}
