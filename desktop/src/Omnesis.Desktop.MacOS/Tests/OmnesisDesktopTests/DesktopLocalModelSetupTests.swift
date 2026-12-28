// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// The private models the library sets up on its own: read with the overview, shown as progress or
/// as the reason there is none, and never in the way of the owner's own choice.
@MainActor
final class DesktopLocalModelSetupTests: XCTestCase {
    private static let mb = 1_000_000

    /// An overview with nothing assigned, a voice model 640 MB into its 1.6 GB download, and no
    /// private model for reading images.
    private static func read(transcriberAssigned: Bool = false) throws -> DesktopModelsRead {
        let voice = #"{"providerId":"local","providerLabel":"On this Mac","modelName":"Fictional Voice","available":true,"#
            + #""configured":true}"#
        let displays = transcriberAssigned ? #"{"transcriber":"# + voice + "}" : "{}"
        let json = """
        {
          "assignmentDisplays": \(displays),
          "capabilities": [
            {"role":"ocr","title":"Images","description":"Reads images.","icon":"image"},
            {"role":"transcriber","title":"Voice","description":"Transcribes voice.","icon":"mic"}
          ],
          "inference": {"backends": {}, "assignments": {}, "allowRemoteInference": false},
          "catalog": [],
          "installed": [],
          "activeDownloads": [{
            "downloadId":"d1","modelId":"fictional-voice","filename":"fictional-voice.bin","startedAt":"2026-01-01T00:00:00Z",
            "progress":{"downloadedBytes":\(640 * mb),"totalBytes":\(1600 * mb),"speedBytesPerSec":0,"etaMs":-1}
          }],
          "localSetup": {
            "transcriber": {"state":"downloading","modelId":"fictional-voice","name":"Fictional Voice","sizeBytes":\(1600 * mb)},
            "ocr": {"state":"unavailable","reason":"No private model can do this on this computer yet."}
          }
        }
        """
        return try JSONDecoder().decode(DesktopModelsRead.self, from: Data(json.utf8))
    }

    private static func model(_ read: DesktopModelsRead) -> DesktopAISettingsModel {
        DesktopAISettingsModel(context: nil, overview: read.overview, localSetup: read.localSetup)
    }

    private func render(_ view: some View, name: String, validate: @escaping (NSView) throws -> Void) async throws {
        try await DesktopSnapshotRenderer.render(
            NavigationStack { view }.environment(DesktopStore.preview()),
            name: "local-model-setup-" + name, size: CGSize(width: 860, height: 700), validate: validate
        )
    }

    func testProgressReadsAsBytesDoneOfTheWholeModel() throws {
        let read = try Self.read()
        let model = Self.model(read)
        let done = DesktopLocalModelSetup.bytes(640 * Self.mb)
        let total = DesktopLocalModelSetup.bytes(1600 * Self.mb)
        XCTAssertEqual(model.setupLine(for: "transcriber")?.line, "Setting up · \(done) of \(total)")
        XCTAssertEqual(done, ByteCountFormatter.string(fromByteCount: 640_000_000, countStyle: .file))
        XCTAssertEqual(model.setupLine(for: "ocr")?.line, "No private model can do this on this computer yet.")
        XCTAssertEqual(model.setupLine(for: "ocr")?.setup.settingUp, false)

        // Before the first progress arrives, the size the library planned is the total.
        let starting = DesktopLocalModelSetup(state: .downloading, modelId: "other", name: "Other", sizeBytes: 1600 * Self.mb)
        XCTAssertEqual(
            starting.line(downloads: read.overview.activeDownloads),
            "Setting up · \(DesktopLocalModelSetup.bytes(0)) of \(total)"
        )
        XCTAssertEqual(
            DesktopLocalModelSetup(state: .failed, name: "Fictional Voice").line(downloads: []),
            "Setting up Fictional Voice · tries again shortly"
        )
    }

    func testAModelTheOwnerAssignedHidesTheSetup() throws {
        let model = try Self.model(Self.read(transcriberAssigned: true))
        XCTAssertNil(model.setupLine(for: "transcriber"))
    }

    func testAnOlderLibraryWithoutSetupStillLoadsTheOverview() throws {
        let json = #"{"assignmentDisplays":{},"capabilities":[],"inference":{"backends":{},"assignments":{}},"catalog":[],"installed":[],"#
            + #""localSetup":{"ocr":{"state":"future"}}}"#
        let read = try JSONDecoder().decode(DesktopModelsRead.self, from: Data(json.utf8))
        XCTAssertTrue(read.localSetup.isEmpty)
    }

    func testRowsShowTheDownloadAndWhyThereIsNone() async throws {
        let read = try Self.read()
        let model = Self.model(read)
        let rows = VStack {
            ForEach(read.overview.capabilities, id: \.role) { capability in
                DesktopAICapabilityRow(capability: capability, overview: read.overview, setup: model.setupLine(for: capability.role)) {}
            }
        }
        try await render(rows, name: "rows") { view in
            let voice = try DesktopAccessibilityDriver.element("model-capability-transcriber", in: view)
            XCTAssertEqual(voice.accessibilityRole(), .button)
            let setup = try XCTUnwrap(model.setupLine(for: "transcriber")?.line)
            XCTAssertEqual(voice.accessibilityTextValue(), "Setting up, " + setup)
            let images = try DesktopAccessibilityDriver.element("model-capability-ocr", in: view)
            XCTAssertEqual(images.accessibilityTextValue(), "Not set up, No private model can do this on this computer yet.")
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Setting up", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("No private model can do this on this computer yet.", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Not set up", in: view))
        }
    }

    func testThePageShowsTheSetupAndTheOwnerCanStillTurnItOff() async throws {
        let model = try Self.model(Self.read())
        try await render(DesktopModelCapabilityPage(role: "transcriber", model: model), name: "page") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis is setting up Fictional Voice", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("model-choice-transcriber-none", in: view))
            XCTAssertNil(try? DesktopAccessibilityDriver.element("model-choices-empty-transcriber", in: view))
        }
    }
}
