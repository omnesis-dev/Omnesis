// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import UIKit
import XCTest

/// Every filled button, and whether its label can be read on its fill.
extension PreviewSnapshotTests {
    private static var label: Text {
        Text(verbatim: "Save").font(.system(size: 30, weight: .heavy))
    }

    private static var wideLabel: some View {
        label.frame(maxWidth: .infinity, minHeight: 60)
    }

    private static let styles: [(name: String, button: AnyView)] = [
        ("Prominent", AnyView(Button {} label: { wideLabel }.buttonStyle(.prominent).tint(Theme.accent))),
        ("System tint", AnyView(Button {} label: { wideLabel }.buttonStyle(.prominent))),
        ("Access", AnyView(Button {} label: { label }.buttonStyle(AccessPrimaryButtonStyle()))),
        ("Grouped", AnyView(Button {} label: { label }.buttonStyle(GroupedConfirmButtonStyle()))),
        ("Grouped, destructive", AnyView(Button {} label: { label }.buttonStyle(GroupedConfirmButtonStyle(destructive: true)))),
        ("Phone setup", AnyView(Button {} label: { label }.buttonStyle(PhoneSetupPrimaryButtonStyle()))),
        ("Task pill", AnyView(Button {} label: { label }.buttonStyle(TaskPillButtonStyle(prominent: true)))),
    ]

    private func assertTextOnFilledColorsIsReadable() {
        for scheme in [UIUserInterfaceStyle.light, .dark] {
            for fill in [Theme.accent, Theme.success, Theme.danger, Theme.warning] {
                XCTAssertGreaterThanOrEqual(contrast(channels(Theme.onAccent, scheme), channels(fill, scheme)), 4.5)
            }
        }
        XCTAssertEqual(channels(Theme.onAccent, .light), [1, 1, 1])
    }

    /// Reads the drawn pixels, so a style that ignores the label's colour, or takes the page's, fails too.
    private func assertFilledButtonLabelsAreReadable() throws {
        for (name, button) in Self.styles {
            let onPage = button.foregroundStyle(Theme.textPrimary)
            let pixels = try pixelsInTheMiddle(of: onPage, .dark)
            let fill = try XCTUnwrap(Dictionary(grouping: pixels) { $0 }.max { $0.value.count < $1.value.count }?.key)
            let best = pixels.map { contrast($0, fill) }.max() ?? 0
            XCTAssertGreaterThanOrEqual(best, 4.5, "\(name): the label on its fill")
            let light = try pixelsInTheMiddle(of: onPage, .light)
            XCTAssertTrue(light.contains { $0.allSatisfy { $0 > 0.98 } }, "\(name): white in the light theme")
        }
    }

    /// The system's own filled style writes white on every tint; `.prominent` stands in for it.
    private func assertTheAppUsesItsOwnFilledStyle() throws {
        let tests = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let sources = tests.appendingPathComponent("../../Sources/Omnesis").standardizedFileURL
        let files = try XCTUnwrap(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil))
        var read = 0
        for case let file as URL in files where file.pathExtension == "swift" && file.lastPathComponent != "ProminentButtonStyle.swift" {
            read += 1
            let source = try String(contentsOf: file, encoding: .utf8)
            for raw in [".borderedProminent", "BorderedProminentButtonStyle", ".glassProminent"] {
                XCTAssertFalse(source.contains(raw), "\(file.lastPathComponent) uses \(raw)")
            }
        }
        XCTAssertGreaterThan(read, 100)
    }

    func testFilledButtonStates() throws {
        assertTextOnFilledColorsIsReadable()
        try assertFilledButtonLabelsAreReadable()
        try assertTheAppUsesItsOwnFilledStyle()
        snapshot(
            VStack(spacing: Theme.Spacing.md) {
                ForEach(Self.styles, id: \.name) { style in
                    HStack(spacing: Theme.Spacing.md) {
                        style.button
                        style.button.disabled(true)
                    }
                }
                Button {} label: { ProgressView().frame(maxWidth: .infinity) }
                    .buttonStyle(.prominent)
                    .tint(Theme.accent)
                    .disabled(true)
                Button {} label: { PhoneSetupBusyLabel(text: PhoneSetupBusyLabel.waitingForIOS) }
                    .buttonStyle(PhoneSetupPrimaryButtonStyle())
            }
            .padding(Theme.Spacing.lg)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.bgPrimary),
            name: "20v-filled-buttons"
        )
    }

    /// The colours of a region that lies wholly on the button, so the page behind it is never counted.
    private func pixelsInTheMiddle(of button: some View, _ style: UIUserInterfaceStyle) throws -> [[CGFloat]] {
        let size = CGSize(width: 240, height: 100)
        let page = button.frame(width: size.width, height: size.height).environment(\.colorScheme, style == .dark ? .dark : .light)
        let host = UIHostingController(rootView: page)
        host.overrideUserInterfaceStyle = style
        host.safeAreaRegions = []
        host.view.frame = CGRect(origin: .zero, size: size)
        host.view.layoutIfNeeded()
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.preferredRange = .standard
        let image = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
        }
        let middle = CGRect(x: 90, y: 38, width: 60, height: 24)
        let cropped = try XCTUnwrap(image.cgImage?.cropping(to: middle))
        let width = Int(middle.width), height = Int(middle.height)
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        let context = try XCTUnwrap(CGContext(
            data: &bytes,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.draw(cropped, in: CGRect(x: 0, y: 0, width: width, height: height))
        return stride(from: 0, to: bytes.count, by: 4).map { start in
            bytes[start ..< start + 3].map { CGFloat($0) / 255 }
        }
    }
}
