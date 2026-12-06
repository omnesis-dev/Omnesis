// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// The actual AI tab and API-key page in an owned fitted viewport; not the Settings scene or a live provider.
@MainActor
final class DesktopModelsLayoutTests: XCTestCase {
    private func descendants(_ view: NSView) -> [NSView] {
        [view] + view.subviews.flatMap { descendants($0) }
    }

    private func assertContained(_ frame: NSRect, in viewport: NSRect) {
        XCTAssertTrue([frame.minX, frame.minY, frame.width, frame.height].allSatisfy(\.isFinite))
        XCTAssertGreaterThan(frame.width, 0)
        XCTAssertGreaterThan(frame.height, 0)
        XCTAssertTrue(viewport.insetBy(dx: -1, dy: -1).contains(frame), "The complete native control must fit the actual viewport")
    }

    private func store() throws -> DesktopStore {
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: Data(
            #"{"url":"https://gateway.example.com","token":"fixture-only"}"#.utf8
        ))
        store.api = try DesktopAPI(connection: connection)
        return store
    }

    private static let overview = ModelsOverview(
        assignmentDisplays: [:],
        capabilities: [
            CapabilityMeta(role: "agent", title: "Questions and answers", description: "The model that answers when you ask Omnesis.", icon: "chat"),
            CapabilityMeta(role: "embedder", title: "Search", description: "Find related information in your library.", icon: "search"),
        ],
        inference: InferenceOverview(backends: [:], assignments: [:]),
        catalog: [],
        installed: [],
        presets: [
            ProviderPreset(
                id: "openai", name: "OpenAI", modelsDevId: "openai", defaultUrl: "https://api.example.com/v1",
                knownModels: ["fictional-large", "fictional-small"]
            ),
            ProviderPreset(id: "fictional-cloud", name: "Fictional Cloud", defaultUrl: "https://cloud.example.org/v1"),
        ]
    )

    func testFreshAndRestoredAITabsSayWhatIsMissingAndKeepEveryRowReachableInBothContrastEnvironments() async throws {
        var completed = 0
        for restored in [false, true] {
            for increasedContrast in [false, true] {
                let store = try store()
                store.reviewModelsAfterRestore = restored
                let context = try XCTUnwrap(store.apiContext)
                let name = "models-tab-fitted-" + (restored ? "restored" : "fresh") + (increasedContrast ? "-increased" : "-standard")
                let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
                do {
                    try await DesktopSnapshotRenderer.renderVisibleWindow(
                        NavigationStack {
                            DesktopModelsView(initialOverview: Self.overview, loadModels: false, context: context)
                        }
                        .environment(store).environment(\.desktopContrast, increasedContrast ? .increased : .standard),
                        name: name, size: CGSize(width: 720, height: 600)
                    ) { hosting in
                        let window = try XCTUnwrap(hosting.window)
                        XCTAssertTrue(try DesktopAccessibilityDriver.contains("Choose an AI model to get answers", in: hosting))
                        XCTAssertEqual(try DesktopAccessibilityDriver.contains("kept after restoring", in: hosting), restored)
                        XCTAssertNotNil(try? DesktopAccessibilityDriver.element("ai-provider-preset-openai", in: hosting))
                        XCTAssertNotNil(try? DesktopAccessibilityDriver.element("ai-provider-more", in: hosting))
                        let secure = self.descendants(hosting).compactMap { $0 as? NSSecureTextField }.filter {
                            $0.window === window && !$0.isHiddenOrHasHiddenAncestor
                        }
                        XCTAssertTrue(secure.isEmpty, "Keys are entered on a service's own page, never on the AI tab")
                        try await DesktopSnapshotRenderer.captureOwnedWindow(
                            window, output: output, name: name + "-top",
                            appearance: try XCTUnwrap(window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua])),
                            requireActive: true
                        )
                        let scrolls = self.descendants(hosting).compactMap { $0 as? NSScrollView }.filter {
                            $0.window === window && !$0.isHiddenOrHasHiddenAncestor
                        }
                        XCTAssertEqual(scrolls.count, 1, "The AI tab must have one actual native scrolling surface")
                        let scroll = try XCTUnwrap(scrolls.first)
                        let document = try XCTUnwrap(scroll.documentView)
                        let original = scroll.contentView.bounds.origin
                        let overflow = document.bounds.height - scroll.contentView.bounds.height
                        if overflow > 1 {
                            let bottom = document.isFlipped ? document.bounds.maxY - scroll.contentView.bounds.height : document.bounds.minY
                            scroll.contentView.scroll(to: NSPoint(x: original.x, y: bottom))
                            scroll.reflectScrolledClipView(scroll.contentView)
                            try await Task.sleep(for: .milliseconds(100))
                            XCTAssertNotEqual(scroll.contentView.bounds.origin.y, original.y)
                        }
                        let viewport = window.convertToScreen(scroll.contentView.convert(scroll.contentView.bounds, to: nil))
                        let instructions = try DesktopAccessibilityDriver.element("ai-instructions", in: hosting)
                        XCTAssertTrue(instructions.isAccessibilityEnabled())
                        self.assertContained(instructions.accessibilityFrame(), in: viewport)
                        XCTAssertTrue(store.apiContext === context && context.isCurrent)
                        XCTAssertEqual(store.reviewModelsAfterRestore, restored)
                        XCTAssertNil(store.failure)
                        completed += 1
                    }
                } catch {
                    context.invalidate()
                    await context.drain()
                    throw error
                }
                context.invalidate()
                await context.drain()
            }
        }
        XCTAssertEqual(completed, 8, "Every appearance, restore state and local contrast environment must execute")
    }

    func testKeyPageHasOneSecureFieldTheRecommendedModelAndOneConnectButtonAtFittedSize() async throws {
        let store = try store()
        let context = try XCTUnwrap(store.apiContext)
        let model = DesktopAISettingsModel(context: context, overview: Self.overview)
        let provider = DesktopAIProvider(
            kind: .preset(id: "openai"), name: "OpenAI", detail: "OpenAI API key", brandId: "openai", symbol: "key.fill"
        )
        var completed = 0
        do {
            try await DesktopSnapshotRenderer.render(
                NavigationStack {
                    DesktopAIKeyPage(
                        provider: provider, target: .preset("openai"), model: model,
                        initialKey: "not-a-real-key", initialProblem: "OpenAI didn’t accept that key. Check it and try again."
                    )
                }
                .environment(store),
                name: "models-key-page-fitted", size: CGSize(width: 720, height: 600)
            ) { hosting in
                let window = try XCTUnwrap(hosting.window)
                let fields = self.descendants(hosting).compactMap { $0 as? NSSecureTextField }.filter {
                    $0.window === window && !$0.isHiddenOrHasHiddenAncestor
                }
                XCTAssertEqual(fields.count, 1, "The API key must be one real native secure input")
                let key = try XCTUnwrap(fields.first)
                XCTAssertTrue(key.isEnabled)
                self.assertContained(window.convertToScreen(key.convert(key.bounds, to: nil)), in: window.frame)
                let picker = try DesktopAccessibilityDriver.element("ai-key-model-openai", in: hosting)
                XCTAssertTrue(picker.isAccessibilityEnabled())
                XCTAssertTrue(picker.accessibilityTextValue()?.contains("fictional-large (recommended)") == true)
                self.assertContained(picker.accessibilityFrame(), in: window.frame)
                let connect = try DesktopAccessibilityDriver.element("model-credential-save-openai", in: hosting)
                XCTAssertTrue(connect.isAccessibilityEnabled())
                self.assertContained(connect.accessibilityFrame(), in: window.frame)
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("didn’t accept that key", in: hosting))
                XCTAssertTrue(store.apiContext === context && context.isCurrent)
                completed += 1
            }
        } catch {
            context.invalidate()
            await context.drain()
            throw error
        }
        context.invalidate()
        await context.drain()
        XCTAssertEqual(completed, 2, "Both appearances must observe the real key page")
    }
}
