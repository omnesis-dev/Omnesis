// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Draws a page of the app in a window once it says what it should, and keeps the picture of it.
@MainActor
enum DrawnPage {
    /// Draws a page once it says what it should, in light and dark.
    static func draw(
        _ page: some View, _ store: DesktopStore, _ name: String, width: CGFloat = 860, height: CGFloat = 820,
        until ready: @MainActor (NSView) throws -> Bool
    ) async throws {
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            let window = open(page, store, appearance, CGSize(width: width, height: height))
            defer { close(window) }
            let view = try XCTUnwrap(window.contentView)
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            try await wait(name) { try ready(view) }
            // The last picture is decoded after it was asked for.
            try await Task.sleep(for: .milliseconds(300))
            try write(view, name, appearance)
        }
    }

    /// Presses a button of a page and waits until that has had its effect.
    static func press(
        _ page: some View, _ store: DesktopStore, _ button: String, until settled: @MainActor () throws -> Bool
    ) async throws {
        let window = open(page, store, .aqua, CGSize(width: 860, height: 820))
        defer { close(window) }
        let view = try XCTUnwrap(window.contentView)
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try await wait(button) { (try? DesktopAccessibilityDriver.element(button, in: view)) != nil }
        try DesktopAccessibilityDriver.press(button, in: view)
        try await wait(button + " effect", settled)
    }

    /// Presses a button that asks first, checks what the question says, and answers it with the button titled
    /// `answer`. `settled` says when that answer has had its effect.
    static func confirm(
        _ page: some View, _ store: DesktopStore, _ name: String, press button: String, says text: String,
        answer: String = "Cancel", settled: @MainActor () throws -> Bool = { true }
    ) async throws {
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            let window = open(page, store, appearance, CGSize(width: 860, height: 820))
            defer { close(window) }
            let view = try XCTUnwrap(window.contentView)
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            try await wait(name) { (try? DesktopAccessibilityDriver.element(button, in: view)) != nil }
            try DesktopAccessibilityDriver.press(button, in: view)
            try await wait(name + " question") { window.attachedSheet != nil }
            let sheet = try XCTUnwrap(window.attachedSheet)
            let question = try XCTUnwrap(sheet.contentView)
            try await wait(name + " text") { words(question).contains(text) }
            try await Task.sleep(for: .milliseconds(300))
            try write(question, name, appearance)
            let choice = try XCTUnwrap(buttons(question).first { $0.title == answer }, "\(name) has no \(answer) button")
            choice.performClick(nil)
            try await wait(name + " answer") { try window.attachedSheet == nil && settled() }
        }
    }

    /// Presses a button that opens a sheet, checks what the sheet says, then presses `answers` in it, one after the
    /// other. The last one closes it, and `settled` says when that has had its effect.
    static func answer(
        _ page: some View, _ store: DesktopStore, _ name: String, press button: String, says texts: [String],
        answers: [String], settled: @MainActor () throws -> Bool = { true }
    ) async throws {
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            let window = open(page, store, appearance, CGSize(width: 860, height: 820))
            defer { close(window) }
            let view = try XCTUnwrap(window.contentView)
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            try await wait(name) { (try? DesktopAccessibilityDriver.element(button, in: view)) != nil }
            try DesktopAccessibilityDriver.press(button, in: view)
            try await wait(name + " sheet") { window.attachedSheet?.contentView != nil }
            let sheet = try XCTUnwrap(window.attachedSheet?.contentView)
            for text in texts {
                try await wait("\(name) “\(text)”") { try DesktopAccessibilityDriver.contains(text, in: sheet) }
            }
            for answer in answers {
                try await wait(answer) { (try? DesktopAccessibilityDriver.element(answer, in: sheet)) != nil }
                if answer == answers.last {
                    try await Task.sleep(for: .milliseconds(300))
                    try write(sheet, name, appearance)
                }
                try DesktopAccessibilityDriver.press(answer, in: sheet)
            }
            try await wait(name + " answer") { try window.attachedSheet == nil && settled() }
        }
    }

    private static func words(_ view: NSView) -> String {
        (((view as? NSTextField).map { [$0.stringValue] } ?? []) + view.subviews.map(words)).joined(separator: " ")
    }

    private static func buttons(_ view: NSView) -> [NSButton] {
        ((view as? NSButton).map { [$0] } ?? []) + view.subviews.flatMap(buttons)
    }

    private static func open(_ page: some View, _ store: DesktopStore, _ appearance: NSAppearance.Name, _ size: CGSize) -> NSWindow {
        let hosting = NSHostingView(rootView: NavigationStack { page }.environment(store)
            .frame(maxWidth: .infinity, maxHeight: .infinity).omnesisTheme()
            .environment(\.desktopAppearanceOverride, appearance == .aqua ? .light : .dark).background(DesktopTheme.canvas))
        hosting.sizingOptions = []
        hosting.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: appearance)
        window.contentView = hosting
        window.makeKeyAndOrderFront(nil)
        return window
    }

    /// Takes the page off its window, which ends the requests it repeats.
    private static func close(_ window: NSWindow) {
        window.contentView = nil
        window.close()
    }

    private static func wait(_ what: String, _ ready: @MainActor () throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(8)
        while try !ready() {
            guard ContinuousClock.now < deadline else { return XCTFail("\(what) did not appear") }
            try await Task.sleep(for: .milliseconds(100))
        }
    }

    private static func write(_ view: NSView, _ name: String, _ appearance: NSAppearance.Name) throws {
        let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        view.layoutSubtreeIfNeeded()
        let bitmap = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: bitmap)
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        try png.write(to: output.appendingPathComponent("\(name)-\(appearance.rawValue).png"))
    }
}
