// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Every place to type in is a visible box of one height, and a short value gets a short one.
@MainActor
final class DesktopFieldTests: XCTestCase {
    private final class Sizes { var of: [String: CGSize] = [:] }

    private struct Fields: View {
        let sizes: Sizes
        @State private var text = "An invented value"
        @State private var code = "12h"
        @State private var empty = ""

        var body: some View {
            VStack(alignment: .leading, spacing: 14) {
                measured("empty", TextField("Type a name", text: $empty).desktopField())
                measured("typed", TextField("Name", text: $text).desktopField().accessibilityIdentifier("field-typed"))
                measured("secret", SecureField("Code", text: $text).desktopField())
                measured("short", TextField("Every", text: $code).desktopField(short: true))
                measured("invalid", TextField("Every", text: $code).desktopField(invalid: true, short: true))
                measured("disabled", TextField("Name", text: $text).desktopField().disabled(true))
                measured("large", TextField("Name", text: $text).desktopField().controlSize(.large))
                measured("contrast", TextField("Name", text: $text).desktopField().environment(\.desktopContrast, .increased))
                measured("area", TextEditor(text: $text).desktopTextArea().frame(height: 60))
            }
            .padding(20)
            .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
            .padding(20)
        }

        private func measured(_ name: String, _ field: some View) -> some View {
            field.onGeometryChange(for: CGSize.self) { $0.size } action: { sizes.of[name] = $0 }
        }
    }

    func testFieldsShareOneHeightAndOnlyAShortValueIsNarrow() async throws {
        let sizes = Sizes()
        try await DesktopSnapshotRenderer.render(Fields(sizes: sizes), name: "fields", size: CGSize(width: 520, height: 520)) { _ in
            for name in ["empty", "typed", "secret", "short", "invalid", "disabled", "large", "contrast"] {
                XCTAssertEqual(try XCTUnwrap(sizes.of[name]).height, DesktopDesignTokens.Control.fieldHeight, accuracy: 0.5, name)
            }
            for name in ["empty", "typed", "secret", "disabled", "area"] {
                XCTAssertEqual(try XCTUnwrap(sizes.of[name]).width, 440, accuracy: 0.5, "\(name) fills its card")
            }
            for name in ["short", "invalid"] {
                XCTAssertEqual(try XCTUnwrap(sizes.of[name]).width, DesktopDesignTokens.Control.shortFieldWidth, accuracy: 0.5, name)
            }
        }
    }

    func testTheEdgeOfAFieldIsSeenOnACardAndOnThePage() throws {
        for name in [NSAppearance.Name.aqua, .darkAqua] {
            let appearance = try XCTUnwrap(NSAppearance(named: name))
            for surface in [DesktopTheme.elevated, DesktopTheme.surface, DesktopTheme.canvas] {
                XCTAssertGreaterThanOrEqual(try contrast(DesktopTheme.fieldBorder, on: surface, appearance), 2, name.rawValue)
                XCTAssertGreaterThanOrEqual(try contrast(DesktopTheme.strongBorder, on: surface, appearance), 3, name.rawValue)
            }
        }
    }

    func testTheDeclarationOfASettingSaysWhetherItsValueIsShort() throws {
        let fields = try JSONDecoder().decode([SourceSettingField].self, from: Data(#"""
        [{"name":"every","kind":"string","label":"Sync every","owner":"omnesis","maxLength":12},
         {"name":"size","kind":"number","label":"Size","owner":"omnesis"},
         {"name":"note","kind":"string","label":"Note","owner":"source"},
         {"name":"title","kind":"string","label":"Title","owner":"source","maxLength":80},
         {"name":"code","kind":"secret","label":"Code","owner":"source","maxLength":8},
         {"name":"folder","kind":"path","label":"Folder","owner":"source"}]
        """#.utf8))
        XCTAssertEqual(fields.filter(\.takesShortValue).map(\.name), ["every", "size"])

        let descriptor = try JSONDecoder().decode(DesktopDescriptor.self, from: Data(#"""
        {"id":"notes","name":"Notes","description":"Invented notes","hasAuthFlow":false,"hasDiscover":false,
         "params":[{"name":"depth","label":"Depth","type":"string"},{"name":"tag","label":"Tag","type":"string"},
                   {"name":"folder","label":"Folder","type":"path"}],
         "settings":[{"name":"depth","kind":"number"},{"name":"folder","kind":"path"}]}
        """#.utf8))
        XCTAssertEqual(descriptor.params?.filter(descriptor.takesShortValue).map(\.name), ["depth"])
    }

    private func contrast(_ front: Color, on back: Color, _ appearance: NSAppearance) throws -> Double {
        let colors = try [front, back].map { color in
            var native: NSColor?
            appearance.performAsCurrentDrawingAppearance { native = NSColor(color).usingColorSpace(.sRGB) }
            return try XCTUnwrap(native)
        }
        let alpha = colors[0].alphaComponent
        func luminance(_ red: CGFloat, _ green: CGFloat, _ blue: CGFloat) -> Double {
            let linear = [red, green, blue].map { $0 <= 0.04045 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
            return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
        }
        func mixed(_ channel: KeyPath<NSColor, CGFloat>) -> CGFloat {
            colors[0][keyPath: channel] * alpha + colors[1][keyPath: channel] * (1 - alpha)
        }
        let a = luminance(mixed(\.redComponent), mixed(\.greenComponent), mixed(\.blueComponent))
        let b = luminance(colors[1].redComponent, colors[1].greenComponent, colors[1].blueComponent)
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }
}
