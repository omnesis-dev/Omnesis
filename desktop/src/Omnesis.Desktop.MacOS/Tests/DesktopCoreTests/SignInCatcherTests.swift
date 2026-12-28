// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Darwin
@testable import DesktopCore
import XCTest

/// Real sockets on this Mac's loopback addresses, spoken to as a browser would.
final class SignInCatcherTests: XCTestCase {
    private let pages = DesktopSignInCatcher.Pages(
        done: DesktopSignInPage(title: "Signed in", text: "Return to <Omnesis> & \"finish\"."),
        refused: DesktopSignInPage(title: "Not signed in", text: "Return to Omnesis.")
    )

    func testTheRedirectIsAnsweredOnBothAddressesAndHandedOver() async throws {
        let plan = try plan()
        for address in ["127.0.0.1", "::1"] {
            let started = await DesktopSignInCatcher.start(plan: plan, pages: pages)
            let catcher = try XCTUnwrap(started, "The address is free again after the previous sign-in on it")
            let answer = try send(
                "GET /cb?code=4%2F0Ab&state=s-1&scope=read+write HTTP/1.1\r\nHost: localhost:\(plan.port)\r\n\r\n",
                address,
                plan.port
            )
            XCTAssertTrue(answer.hasPrefix("HTTP/1.1 200 OK\r\n"), answer)
            for header in [
                "Cache-Control: no-store", "Referrer-Policy: no-referrer",
                "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'",
            ] {
                XCTAssertTrue(answer.contains("\r\n\(header)\r\n"), header)
            }
            XCTAssertTrue(answer.contains("Return to &#60;Omnesis&#62; &#38; &#34;finish&#34;."))
            XCTAssertFalse(answer.contains("0Ab"), "The page never carries the code")
            XCTAssertFalse(answer.contains("<script"))
            let result = await catcher.result()
            XCTAssertEqual(result, .code("4/0Ab", scope: "read write"))
            catcher.close()
        }
    }

    func testUnrelatedRequestsAreRefusedAndListeningGoesOn() async throws {
        let plan = try plan()
        let started = await DesktopSignInCatcher.start(plan: plan, pages: pages)
        let catcher = try XCTUnwrap(started)
        defer { catcher.close() }
        let host = "Host: localhost:\(plan.port)\r\n"
        for request in [
            "GET /favicon.ico HTTP/1.1\r\n\(host)\r\n",
            "GET /cb?code=stolen&state=another HTTP/1.1\r\n\(host)\r\n",
            "POST /cb?code=stolen&state=s-1 HTTP/1.1\r\n\(host)\r\n",
            "GET /cb?code=stolen&state=s-1 HTTP/1.1\r\nHost: attacker.example.com:\(plan.port)\r\n\r\n",
            "GET /cb?code=stolen&state=s-1 HTTP/1.1\r\n\(host)Host: attacker.example.com\r\n\r\n",
            "GET /cb?code=stolen&state=s-1 HTTP/1.1\r\n\r\n",
        ] {
            let answer = try send(request, "127.0.0.1", plan.port)
            XCTAssertTrue(answer.hasPrefix("HTTP/1.1 404 Not Found\r\n"), "\(request) got \(answer)")
        }
        let oversized = "GET /cb HTTP/1.1\r\n\(host)X-Filler: \(String(repeating: "a", count: 20000))\r\n\r\n"
        XCTAssertEqual(try send(oversized, "127.0.0.1", plan.port), "", "An oversized request is dropped")
        let refusal = try send("GET /cb?error=access_denied&state=s-1 HTTP/1.1\r\n\(host)\r\n", "127.0.0.1", plan.port)
        XCTAssertTrue(refusal.contains("Not signed in"))
        let result = await catcher.result()
        XCTAssertEqual(result, .refused(denied: true))
    }

    func testARequestThatArrivesInPiecesIsRead() async throws {
        let plan = try plan()
        let started = await DesktopSignInCatcher.start(plan: plan, pages: pages)
        let catcher = try XCTUnwrap(started)
        defer { catcher.close() }
        let descriptor = try connect("127.0.0.1", plan.port)
        defer { Darwin.close(descriptor) }
        for piece in ["GET /cb?code=abc&sta", "te=s-1 HTTP/1.1\r\nHost: localhost:\(plan.port)\r", "\n\r\n"] {
            XCTAssertEqual(write(descriptor, piece, piece.utf8.count), piece.utf8.count)
            try await Task.sleep(for: .milliseconds(100))
        }
        let result = await catcher.result()
        XCTAssertEqual(result, .code("abc", scope: nil))
    }

    /// A collector on this Mac listens for its own sign-in on one of the two addresses.
    func testATakenAddressHoldsNothing() async throws {
        for (taken, other) in [("127.0.0.1", "::1"), ("::1", "127.0.0.1")] {
            let plan = try plan()
            let holder = try listen(taken, plan.port)
            let started = await DesktopSignInCatcher.start(plan: plan, pages: pages)
            XCTAssertNil(started, "\(taken) is taken")
            Darwin.close(holder)
            try await Task.sleep(for: .milliseconds(200))
            XCTAssertThrowsError(try connect(other, plan.port), "\(other) must have been let go")
        }
    }

    func testClosingAndRunningOutOfTimeEndTheWaitAndFreeTheAddress() async throws {
        let plan = try plan()
        let first = await DesktopSignInCatcher.start(plan: plan, pages: pages)
        try XCTUnwrap(first).close()
        let closed = await first?.result()
        XCTAssertNil(closed)
        let second = await DesktopSignInCatcher.start(plan: plan, pages: pages, lifetime: 0.3)
        let expired = try await XCTUnwrap(second, "A cancelled sign-in can start again at once").result()
        XCTAssertNil(expired)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertThrowsError(try connect("127.0.0.1", plan.port))
    }

    /// Someone who cancels and tries again does not wait for the system to let go of the address.
    func testTheAddressIsThereForTheNextSignInAtOnce() async throws {
        let plan = try plan()
        for attempt in 1 ... 100 {
            let started = await DesktopSignInCatcher.start(plan: plan, pages: pages)
            try XCTUnwrap(started, "Attempt \(attempt) found the address taken").close()
        }
    }

    func testDroppingTheCatcherFreesTheAddress() async throws {
        let plan = try plan()
        var catcher = await DesktopSignInCatcher.start(plan: plan, pages: pages)
        weak var dropped = catcher
        XCTAssertNotNil(catcher)
        catcher = nil
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertNil(dropped)
        XCTAssertThrowsError(try connect("127.0.0.1", plan.port))
    }

    // MARK: - Sockets

    private struct SocketFailure: Error { let code: Int32 }

    /// A port nothing on this Mac listens on.
    private func plan() throws -> DesktopSignInPlan {
        let probe = try listen("127.0.0.1", 0)
        defer { Darwin.close(probe) }
        var address = sockaddr_in()
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(probe, $0, &length) }
        }
        return DesktopSignInPlan(host: "localhost", port: UInt16(bigEndian: address.sin_port), path: "/cb", state: "s-1")
    }

    private func listen(_ address: String, _ port: UInt16) throws -> Int32 {
        try open(address, port) { descriptor, name, length in
            var reuse: Int32 = 1
            setsockopt(descriptor, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))
            return Darwin.bind(descriptor, name, length) == 0 ? Darwin.listen(descriptor, 4) : -1
        }
    }

    private func connect(_ address: String, _ port: UInt16) throws -> Int32 {
        try open(address, port) { Darwin.connect($0, $1, $2) }
    }

    private func open(
        _ address: String, _ port: UInt16, _ use: (Int32, UnsafePointer<sockaddr>, socklen_t) -> Int32
    ) throws
        -> Int32 {
        var hints = addrinfo()
        hints.ai_flags = AI_NUMERICHOST
        hints.ai_socktype = SOCK_STREAM
        var found: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(address, String(port), &hints, &found) == 0, let info = found else { throw SocketFailure(code: errno) }
        defer { freeaddrinfo(found) }
        let descriptor = socket(info.pointee.ai_family, SOCK_STREAM, 0)
        guard descriptor >= 0 else { throw SocketFailure(code: errno) }
        guard use(descriptor, info.pointee.ai_addr, info.pointee.ai_addrlen) == 0 else {
            let code = errno
            Darwin.close(descriptor)
            throw SocketFailure(code: code)
        }
        var timeout = timeval(tv_sec: 15, tv_usec: 0)
        setsockopt(descriptor, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        var noSignal: Int32 = 1
        setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &noSignal, socklen_t(MemoryLayout<Int32>.size))
        return descriptor
    }

    /// Everything the listener answers to `request` before it closes the connection.
    private func send(_ request: String, _ address: String, _ port: UInt16) throws -> String {
        let descriptor = try connect(address, port)
        defer { Darwin.close(descriptor) }
        _ = write(descriptor, request, request.utf8.count)
        var answer = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while case let count = Darwin.read(descriptor, &buffer, buffer.count), count > 0 {
            answer.append(contentsOf: buffer[..<count])
        }
        return String(decoding: answer, as: UTF8.self)
    }
}
