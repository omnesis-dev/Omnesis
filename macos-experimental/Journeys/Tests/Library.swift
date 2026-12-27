// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

/// What the journeys find in a library, as `packages/desktop-ui/journeys/elsewhere.ts` writes it.
struct Written {
    let title: String
    let word: String

    /// The only note in the folder of notes on this Mac.
    static let greenhouse = Self(title: "Greenhouse plan", word: "marigolds")
    /// The only document of the library on the other computer.
    static let minutes = Self(title: "Boat club minutes", word: "regatta")
}

/// What an owner does in an open library, whichever computer keeps it.
extension Journey {
    /// The folder of notes in the list of sources.
    var source: XCUIElement {
        element(startingWith: "source-row-obsidian-notes")
    }

    func result(_ written: Written) -> XCUIElement {
        element(startingWith: "search-document-", saying: written.title)
    }

    /// Searches until the library has it: a collector reads a folder some time after it was added.
    func find(_ written: Written) throws {
        try open("search")
        try write(written.word, in: element("library-search-input"))
        let latest = Date(timeIntervalSinceNow: Self.work)
        repeat {
            try click("library-search-submit")
        } while !result(written).waitForExistence(timeout: 5) && Date() < latest
        try see(result(written))
    }

    /// Waits until the application knows this Mac's collector, which starts some time after the library
    /// opened. The window starts over at that moment and closes the page that was open.
    func settle() throws {
        try open("devices")
        try see(text("This Mac"), within: Self.work)
        picture("devices")
        try open("setup")
        try see(text("You’re all set"), within: Self.work)
        picture("setup")
    }

    /// Adds the folder of notes.
    func addNotes() throws {
        let folder = try around.notes()
        try open("sources")
        // With no source yet, the page itself offers to add one.
        try click(app.buttons.matching(NSPredicate(format: "identifier IN {'add-source', 'add-source-empty'}")).firstMatch)
        try write("obsidian", in: element("add-source-search"))
        // The collector says what it can read once it has started.
        try click("add-source-obsidian-notes", within: Self.work)
        try write(folder, in: app.textFields["Vault path"])
        picture("folder")
        try click("source-setup-continue")
        // The connection of this Mac's collector moves to the home network soon after it started. A source
        // added at that moment is refused, and the page asks to try again (#2319).
        for _ in 1 ... 2 where !element("source-setup-added").waitForExistence(timeout: Self.appears) {
            if text("Couldn’t connect").exists { try click("source-setup-continue") }
        }
        try see("source-setup-added", within: Self.work)
        picture("added")
        try click(app.buttons["Done"].firstMatch)
        // The page to add another one stays in front of the list.
        try click(app.toolbars.buttons["Back"].firstMatch)
        try see(source)
        picture("sources")
    }

    /// Removes Omnesis with what it kept on this Mac.
    func eraseOmnesis() throws {
        try open("settings")
        // Settings opens on the tab that was last looked at.
        try click("settings-tab-general")
        try click("settings-remove")
        try click("remove-erase-data")
        try click("removal-confirm")
        try agree("Erase and Remove")
    }

    /// Answers the question that Omnesis asks before it does something for good.
    func agree(_ answer: String) throws {
        let button = try see(app.sheets.buttons[answer].firstMatch, within: Self.work)
        picture("question-\(answer)")
        button.click()
    }

    func quitAndOpen() throws {
        app.typeKey("q", modifierFlags: .command)
        XCTAssertTrue(app.wait(for: .notRunning, timeout: Self.appears), "Omnesis did not quit")
        app.launch()
        try see("sidebar-place-search", within: Self.work)
    }
}
