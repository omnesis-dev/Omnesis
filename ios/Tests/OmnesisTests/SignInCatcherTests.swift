// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Network
@testable import Omnesis
import XCTest

/// The listener, over real sockets.
final class SignInCatcherTests: XCTestCase {
    private final class Returns: @unchecked Sendable {
        private let lock = NSLock()
        private var values: [SignInReturn] = []

        func add(_ value: SignInReturn) {
            lock.withLock { values.append(value) }
        }

        var all: [SignInReturn] {
            lock.withLock { values }
        }
    }

    private let returns = Returns()
    private let pages = SignInCatcher.Pages(
        done: .init(title: "Back <now>", text: "Done"), refused: .init(title: "No", text: "Nothing")
    )

    private func plan(host: String = "localhost") throws -> SignInCatchPlan {
        // A port nobody holds: bound for a moment, then let go.
        let socket = try XCTUnwrap(LoopbackSocket(port: 0))
        defer { socket.close() }
        return SignInCatchPlan(host: host, port: socket.port, path: "/cb", state: "s-1")
    }

    private func listen(_ plan: SignInCatchPlan, lifetime: TimeInterval = 60) async -> SignInCatcher? {
        await SignInCatcher.listen(for: plan, pages: pages, lifetime: lifetime) { [returns] in returns.add($0) }
    }

    private func get(_ target: String, _ plan: SignInCatchPlan, over address: NWEndpoint.Host = .ipv4(.loopback)) async -> String {
        await send("GET \(target) HTTP/1.1\r\nHost: \(plan.host):\(plan.port)\r\n\r\n", to: plan.port, over: address)
    }

    /// What the listener answers to `request`, or nothing when it hangs up.
    private func send(_ request: String, to port: UInt16, over address: NWEndpoint.Host = .ipv4(.loopback)) async -> String {
        let connection = NWConnection(host: address, port: NWEndpoint.Port(integerLiteral: port), using: .tcp)
        defer { connection.cancel() }
        connection.start(queue: .global())
        connection.send(content: Data(request.utf8), completion: .contentProcessed { _ in })
        var answer = Data()
        while true {
            let (data, isOver): (Data?, Bool) = await withCheckedContinuation { next in
                connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, isOver, error in
                    next.resume(returning: (data, isOver || error != nil))
                }
            }
            answer += data ?? Data()
            if isOver { return String(bytes: answer, encoding: .utf8) ?? "" }
        }
    }

    func testOnlyThisSignInsRedirectIsTakenAndOnlyOnce() async throws {
        let plan = try plan()
        let listening = await listen(plan)
        let catcher = try XCTUnwrap(listening)
        for target in ["/favicon.ico", "/cb", "/cb?code=x&state=other", "/other?code=x&state=s-1"] {
            let answer = await get(target, plan)
            XCTAssertTrue(answer.hasPrefix("HTTP/1.1 404"), target)
        }
        let foreign = await send("GET /cb?code=x&state=s-1 HTTP/1.1\r\nHost: evil.example.com\r\n\r\n", to: plan.port)
        XCTAssertTrue(foreign.hasPrefix("HTTP/1.1 404"))
        let twice = await send(
            "GET /cb?code=x&state=s-1 HTTP/1.1\r\nHost: localhost:\(plan.port)\r\nHost: evil.example.com\r\n\r\n", to: plan.port
        )
        XCTAssertTrue(twice.hasPrefix("HTTP/1.1 404"))
        XCTAssertEqual(returns.all, [])

        let answer = await get("/cb?code=4%2Fab&state=s-1&scope=read", plan, over: .ipv6(.loopback))
        XCTAssertTrue(answer.hasPrefix("HTTP/1.1 200"))
        for header in ["Cache-Control: no-store", "Referrer-Policy: no-referrer", "Content-Security-Policy: default-src 'none'"] {
            XCTAssertTrue(answer.contains(header), header)
        }
        XCTAssertTrue(answer.contains("Back &#60;now&#62;"))
        XCTAssertFalse(answer.contains("4/ab") || answer.contains("4%2Fab"))
        _ = await get("/cb?code=again&state=s-1", plan)
        XCTAssertEqual(returns.all, [.code("4/ab", scope: "read")])
        await catcher.close()
    }

    func testATakenAddressIsLeftAlone() async throws {
        for isIPv6 in [false, true] {
            let plan = try plan()
            let holder = try XCTUnwrap(LoopbackSocket(port: plan.port, isIPv6: isIPv6))
            let catcher = await listen(plan)
            XCTAssertNil(catcher, "IPv6: \(isIPv6)")
            // Nothing is held on the other address either.
            let other = LoopbackSocket(port: plan.port, isIPv6: !isIPv6)
            XCTAssertNotNil(other, "IPv6: \(isIPv6)")
            other?.close()
            holder.close()
        }
    }

    func testTheSameAddressListensAgainAtOnce() async throws {
        let plan = try plan()
        for round in 1 ... 5 {
            let listening = await listen(plan)
            let catcher = try XCTUnwrap(listening, "round \(round)")
            let answer = await get("/cb?error=access_denied&state=s-1", plan)
            XCTAssertTrue(answer.hasPrefix("HTTP/1.1 200"))
            await catcher.close()
        }
        XCTAssertEqual(returns.all, Array(repeating: .refused(denied: true), count: 5))
    }

    func testASpareConnectionEndsWithItsSignIn() async throws {
        let plan = try plan()
        let listening = await listen(plan)
        let catcher = try XCTUnwrap(listening)
        let spare = NWConnection(host: .ipv4(.loopback), port: NWEndpoint.Port(integerLiteral: plan.port), using: .tcp)
        defer { spare.cancel() }
        let hungUp = expectation(description: "the spare connection is closed")
        let connected = expectation(description: "the spare connection is open")
        spare.stateUpdateHandler = { if case .ready = $0 { connected.fulfill() } }
        spare.start(queue: .global())
        spare.receive(minimumIncompleteLength: 1, maximumLength: 1) { _, _, _, _ in hungUp.fulfill() }
        await fulfillment(of: [connected], timeout: 5)
        // Answered after the spare one was taken.
        _ = await get("/favicon.ico", plan)
        await catcher.close()
        await fulfillment(of: [hungUp], timeout: 3)
    }

    func testWhatIsNotPlainHttpIsHungUpOn() async throws {
        let plan = try plan()
        let listening = await listen(plan)
        let catcher = try XCTUnwrap(listening)
        let started = Date()
        let hello = await send("\u{16}\u{03}\u{01}", to: plan.port)
        XCTAssertEqual(hello, "")
        let endless = await send("GET /" + String(repeating: "a", count: 20000), to: plan.port)
        XCTAssertEqual(endless, "")
        XCTAssertLessThan(Date().timeIntervalSince(started), 5)
        await catcher.close()
    }

    func testListeningEndsWithItsLifetime() async throws {
        let plan = try plan()
        let catcher = await listen(plan, lifetime: 0.2)
        XCTAssertNotNil(catcher)
        for _ in 0 ..< 50 {
            if let socket = LoopbackSocket(port: plan.port) { return socket.close() }
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTFail("the address was never let go")
    }
}

/// A plain listening socket, as another app would hold one.
private final class LoopbackSocket {
    let port: UInt16
    private let descriptor: Int32

    init?(port: UInt16, isIPv6: Bool = false) {
        descriptor = socket(isIPv6 ? AF_INET6 : AF_INET, SOCK_STREAM, 0)
        var storage = sockaddr_storage()
        let size: socklen_t
        if isIPv6 {
            var on: Int32 = 1
            setsockopt(descriptor, IPPROTO_IPV6, IPV6_V6ONLY, &on, socklen_t(MemoryLayout<Int32>.size))
            size = socklen_t(MemoryLayout<sockaddr_in6>.size)
            withUnsafeMutableBytes(of: &storage) { bytes in
                let address = bytes.bindMemory(to: sockaddr_in6.self).baseAddress!
                address.pointee.sin6_len = UInt8(size)
                address.pointee.sin6_family = sa_family_t(AF_INET6)
                address.pointee.sin6_port = port.bigEndian
                address.pointee.sin6_addr = in6addr_loopback
            }
        } else {
            size = socklen_t(MemoryLayout<sockaddr_in>.size)
            withUnsafeMutableBytes(of: &storage) { bytes in
                let address = bytes.bindMemory(to: sockaddr_in.self).baseAddress!
                address.pointee.sin_len = UInt8(size)
                address.pointee.sin_family = sa_family_t(AF_INET)
                address.pointee.sin_port = port.bigEndian
                address.pointee.sin_addr.s_addr = in_addr_t(INADDR_LOOPBACK).bigEndian
            }
        }
        var bound = socklen_t(MemoryLayout<sockaddr_storage>.size)
        let descriptor = descriptor
        let isListening = withUnsafeMutableBytes(of: &storage) { bytes -> Bool in
            let address = bytes.bindMemory(to: sockaddr.self).baseAddress!
            return bind(descriptor, address, size) == 0 && Darwin.listen(descriptor, 4) == 0
                && getsockname(descriptor, address, &bound) == 0
        }
        guard isListening else {
            Darwin.close(descriptor)
            return nil
        }
        // The port sits at the same place in both kinds of address.
        self.port = withUnsafeBytes(of: &storage) { UInt16(bigEndian: $0.load(fromByteOffset: 2, as: UInt16.self)) }
    }

    func close() {
        Darwin.close(descriptor)
    }
}
