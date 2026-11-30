// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Decoding the confidential-inference signals of `GET /admin/models` and the
/// recent-models route — on presets, backends and model displays — from
/// gateways that send them and gateways that predate them, and carrying them
/// to the picker's backends and options.
final class ConfidentialInferenceDecodingTests: XCTestCase {
    private let overviewJSON = #"""
    {"assignmentDisplays":{
       "agent":{"providerId":"tinfoil","providerLabel":"Tinfoil","modelName":"deepseek-v4-1-flash",
                "available":true,"configured":true,"confidential":true},
       "embedder":{"providerId":"local","providerLabel":"Local","modelName":"nomic-embed-text",
                   "available":true,"configured":true}},
     "capabilities":[],
     "inference":{"backends":{
       "tinfoil":{"type":"http","status":"ok","url":"https://inference.example.com",
                  "models":["deepseek-v4-1-flash"],"modelRoles":{"deepseek-v4-1-flash":["agent"]},
                  "confidential":{"provider":"tinfoil","state":"verified","enclaveUrl":"https://enclave.example.com"}},
       "vllm":{"type":"http","status":"ok","url":"http://example.local:8000",
               "models":["llama-example"],"modelRoles":{"llama-example":["agent"]}}},
       "assignments":{}},
     "catalog":[],"installed":[],
     "presets":[
       {"id":"tinfoil","name":"Tinfoil","defaultUrl":"https://inference.example.com",
        "confidential":{"provider":"tinfoil","configRepo":"example-org/confidential-config"}},
       {"id":"groq","name":"Groq","defaultUrl":"https://api.example.org"}],
     "decisionProviders":[
       {"id":"sealed","name":"Sealed Decisions","capabilities":["decision"],
        "decision":{"url":"https://decide.example.com/v1/decisions","keyRequired":true,"models":[]},
        "confidential":{"provider":"tinfoil"}}]}
    """#

    private func overview() throws -> ModelsOverview {
        try JSONDecoder().decode(ModelsOverview.self, from: Data(overviewJSON.utf8))
    }

    func testPresetsCarryTheirConfidentialObjectWhenPresent() throws {
        let overview = try overview()
        let tinfoil = try XCTUnwrap(overview.presets.first { $0.id == "tinfoil" })
        XCTAssertTrue(tinfoil.isConfidential)
        XCTAssertEqual(
            tinfoil.confidential,
            ConfidentialInferenceInfo(provider: "tinfoil", configRepo: "example-org/confidential-config")
        )
        let groq = try XCTUnwrap(overview.presets.first { $0.id == "groq" })
        XCTAssertFalse(groq.isConfidential)
        XCTAssertNil(groq.confidential)
        XCTAssertEqual(overview.decisionProviders.first?.isConfidential, true)
    }

    func testBackendsCarryTheirConfidentialStatusWhenPresent() throws {
        let backends = try overview().inference.backends
        let tinfoil = try XCTUnwrap(backends["tinfoil"])
        XCTAssertTrue(tinfoil.isConfidential)
        XCTAssertEqual(tinfoil.confidential?.provider, "tinfoil")
        XCTAssertEqual(tinfoil.confidential?.state, "verified")
        XCTAssertEqual(tinfoil.confidential?.enclaveUrl, "https://enclave.example.com")
        XCTAssertFalse(try XCTUnwrap(backends["vllm"]).isConfidential)
    }

    func testModelDisplaysAreConfidentialOnlyWhenMarked() throws {
        let displays = try overview().assignmentDisplays
        XCTAssertEqual(displays["agent"]?.confidential, true)
        XCTAssertEqual(displays["embedder"]?.confidential, false, "absent means not confidential")
    }

    func testAModelDisplayFromAnOlderGatewayDecodes() throws {
        let display = try JSONDecoder().decode(ModelDisplay.self, from: Data(#"""
        {"providerId":"openai","providerLabel":"OpenAI","modelName":"gpt-example","available":true,"configured":true}
        """#.utf8))
        XCTAssertEqual(
            display,
            ModelDisplay(providerId: "openai", providerLabel: "OpenAI", modelName: "gpt-example", available: true, configured: true)
        )
        XCTAssertFalse(display.confidential)
    }

    func testRecentEntriesAreConfidentialOnlyWhenMarked() throws {
        let response = try JSONDecoder().decode(RecentModelsResponse.self, from: Data(#"""
        {"capability":"agent","entries":[
          {"assignment":"tinfoil/deepseek-v4-1-flash","providerId":"tinfoil","providerLabel":"Tinfoil",
           "modelName":"deepseek-v4-1-flash","confidential":true,
           "apply":{"type":"assign","value":"tinfoil/deepseek-v4-1-flash"}},
          {"assignment":"vllm/llama-example","providerId":"vllm","providerLabel":"vllm",
           "modelName":"llama-example","apply":{"type":"assign","value":"vllm/llama-example"}}]}
        """#.utf8))
        XCTAssertEqual(response.entries.map(\.isConfidential), [true, false])
        let options = response.entries.compactMap {
            ModelManagement.recentPickerOption(capabilityRole: "agent", entry: $0)
        }
        XCTAssertEqual(options.map(\.confidential), [true, false])
    }

    func testThePickerMarksTheConfidentialBackendAndItsModels() throws {
        let overview = try overview()
        let backends = ModelManagement.pickerBackends(capabilityRole: "agent", overview: overview)
        XCTAssertEqual(
            Dictionary(uniqueKeysWithValues: backends.map { ($0.providerId, $0.confidential) }),
            ["tinfoil": true, "vllm": false]
        )
        let options = ModelManagement.pickerOptions(capabilityRole: "agent", overview: overview)
        XCTAssertEqual(
            Dictionary(uniqueKeysWithValues: options.map { ($0.id, $0.confidential) }),
            ["tinfoil/deepseek-v4-1-flash": true, "vllm/llama-example": false]
        )
    }
}
