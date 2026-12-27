// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import XCTest

/// What is around the Mac: the owner's browser with their passkey, and their other computer. Each
/// question goes to `scripts/desktop/macos-journeys.mts`, which started the tests.
struct Around {
    private struct Answer<Value: Decodable>: Decodable {
        let value: Value?
        let error: String?
    }

    struct Refusal: Error, CustomStringConvertible {
        let description: String
    }

    /// What the application needs in its environment to meet this journey's surroundings.
    func arrive(_ journey: String) throws -> [String: String] {
        try answer("arrive", journey) ?? [:]
    }

    func ask(_ question: String, _ value: String = "") throws {
        let _: Bool? = try answer(question, value)
    }

    /// The folder of notes on this Mac.
    func notes() throws -> String {
        try answer("notes") ?? ""
    }

    /// Whether the library on the other computer has a document with this word.
    func holds(_ word: String) throws -> Bool {
        try answer("holds", word) ?? false
    }

    func keep(_ picture: Data, as name: String, of journey: String) throws {
        _ = try send("picture/\(journey)/\(name)", picture)
    }

    private func answer<Value: Decodable>(_ question: String, _ value: String = "") throws -> Value? {
        let answer = try JSONDecoder().decode(Answer<Value>.self, from: send(question, Data(value.utf8)))
        if let error = answer.error { throw Refusal(description: "\(question): \(error)") }
        return answer.value
    }

    private func send(_ path: String, _ body: Data) throws -> Data {
        let address = try XCTUnwrap(ProcessInfo.processInfo.environment["JOURNEYS_AROUND"], "Run scripts/desktop/macos-journeys.mts.")
        var request = try URLRequest(url: XCTUnwrap(URL(string: "\(address)/\(path)")), timeoutInterval: 300)
        request.httpMethod = "POST"
        request.httpBody = body
        let answered = XCTestExpectation(description: path)
        var received: Result<Data, Error>?
        URLSession.shared.dataTask(with: request) { data, _, error in
            received = data.map(Result.success) ?? .failure(error ?? Refusal(description: "No answer"))
            answered.fulfill()
        }.resume()
        _ = XCTWaiter.wait(for: [answered], timeout: 310)
        return try XCTUnwrap(received, "\(path) got no answer").get()
    }
}
