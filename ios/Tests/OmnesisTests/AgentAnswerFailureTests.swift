// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Why an answer failed, told by its cause, and what puts it right.
@available(iOS 17.0, *)
final class AgentAnswerFailureTests: XCTestCase {
    func testAFailedAnswerReadsPlainlyWhateverTheLibraryOrProviderSaid() {
        func shown(_ code: String?, _ message: String = "Fictional detail", status: Int? = nil) -> AgentAnswerFailure {
            AgentAnswerFailure(code: code, message: message, provider: status.map { AgentProviderFailureDetail(status: $0) })
        }
        XCTAssertEqual(shown("model_unavailable").message, "Your AI model can’t answer this conversation.")
        XCTAssertEqual(shown("model_unavailable").remedy, .model)
        XCTAssertEqual(
            shown("context_window_exceeded").message,
            "This conversation is too long for your AI model. Start a new conversation to continue."
        )
        XCTAssertEqual(shown("http_api_error").message, "Your AI model’s service didn’t answer. Try again, or choose another model.")
        XCTAssertNil(shown("http_api_error").remedy)
        for code in [nil, "", "invented_failure"] {
            XCTAssertEqual(shown(code).message, "Omnesis couldn’t finish this answer. Try asking again.")
        }
    }

    func testAServicesOwnRefusalSaysWhatPutsItRight() {
        func shown(_ status: Int) -> AgentAnswerFailure {
            AgentAnswerFailure(
                code: "http_api_error",
                message: "The service refused (HTTP \(status)).",
                provider: AgentProviderFailureDetail(status: status, code: "INVENTED", param: "model", requestId: "req-1")
            )
        }
        XCTAssertEqual(shown(401).remedy, .service)
        XCTAssertEqual(shown(401).message, shown(403).message)
        XCTAssertTrue(shown(402).message.contains("out of credit"))
        XCTAssertEqual(shown(404).remedy, .model)
        XCTAssertTrue(shown(429).message.contains("too many requests"))
        XCTAssertNil(shown(429).remedy)
        XCTAssertEqual(
            shown(404).details,
            "The service refused (HTTP 404). · http_api_error · HTTP 404 · INVENTED · param=model · request req-1"
        )
        // An answer read back from history has only its message.
        let past = AgentAnswerFailure(code: nil, message: "The service refused (HTTP 402).", provider: nil)
        XCTAssertEqual(past.message, shown(402).message)
    }

    func testAUsedUpOrSignedOutAccountIsNamedWhateverStatusItCameWith() {
        func shown(_ code: String, status: Int? = nil, provider: String? = nil, type: String? = nil) -> AgentAnswerFailure {
            AgentAnswerFailure(
                code: code,
                message: "Fictional detail",
                provider: AgentProviderFailureDetail(status: status, type: type, code: provider)
            )
        }
        for spent in [
            shown("http_api_error", status: 429, provider: "insufficient_quota"),
            shown("http_api_error", status: 429, type: "insufficient_quota"),
        ] {
            XCTAssertTrue(spent.message.contains("out of credit"), spent.message)
            XCTAssertEqual(spent.remedy, .service)
        }
        for code in ["anthropic_usage_limited", "codex_usage_limited", "claude_code_usage_limited"] {
            for status in [nil, 404, 429] {
                let limited = shown(code, status: status)
                XCTAssertEqual(
                    limited.message, "Your AI service has reached its usage limit. Try again later, or choose another model."
                )
                XCTAssertNil(limited.remedy)
            }
        }
        for code in ["codex_not_authenticated", "claude_code_not_authenticated"] {
            XCTAssertTrue(shown(code).message.contains("didn’t accept its key or sign-in"))
            XCTAssertEqual(shown(code).remedy, .service)
        }
        XCTAssertEqual(
            shown("http_request_error").message,
            "Omnesis couldn’t reach your AI model. Check your internet connection, or the computer it runs on, then ask again."
        )
    }
}
