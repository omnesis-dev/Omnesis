// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

@available(iOS 17.0, *)
extension PreviewSnapshotTests {
    func testOutsideAIServicesSwitch() {
        for name in ["on", "off", "failed"] {
            let page = Form {
                OutsideAIServicesSection(allowed: name == "on", services: ["OpenAI"], previewFailed: name == "failed") { _ in }
            }
            .groupedPage()
            snapshot(page, name: "111z-outside-ai-\(name)", size: CGSize(width: 393, height: 320))
        }
    }

    func testAllowingOutsideAIServicesNamesThem() {
        let page = Form {
            OutsideAIServicesSection(allowed: false, services: ["OpenAI", "OpenRouter"], previewAsking: true) { _ in }
        }
        .groupedPage()
        snapshotPresented(page, name: "111z-outside-ai-question")
    }

    func testOutsideAIServicesOnTheModelsPage() {
        let page = NavigationStack {
            ModelsContent(overview: DecisionPreviewData.localOverview()).navigationTitle("Models")
        }
        snapshot(page.environment(AppStore.preview()), name: "111z-outside-ai-models-page", size: CGSize(width: 393, height: 1700))
    }
}
