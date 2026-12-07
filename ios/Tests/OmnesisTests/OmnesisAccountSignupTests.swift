// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The relay's sign-up policy on the Omnesis account screen: how the gateway's `signup` decodes,
/// which ways to connect it leaves, and how a create the relay refused reads.
final class OmnesisAccountSignupTests: XCTestCase {
    static let closedNote = "Omnesis accounts are closed for now. Check omnesis.dev for news on when they'll reopen."

    // MARK: - Decoding

    func testInviteOnlyAndClosedAreReadAsTheGatewaySendsThem() throws {
        XCTAssertEqual(try SignupFixture.decode(signup: #"{"inviteOnly":true}"#).signupAccess, .inviteOnly)
        XCTAssertEqual(try SignupFixture.decode(signup: #"{"closed":true}"#).signupAccess, .closed)
        XCTAssertEqual(try SignupFixture.decode(signup: #"{"inviteOnly":true,"closed":true}"#).signupAccess, .closed)
    }

    func testAbsentMalformedOrUnknownSignUpReadsAsOpenAndTheStatusStillDecodes() throws {
        for signup in [nil, "null", "{}", #""closed""#, "true", "[]", #"{"closed":"true"}"#, #"{"waitlist":true}"#] {
            let status = try SignupFixture.decode(signup: signup)
            XCTAssertEqual(status.signupAccess, .open, signup ?? "absent")
            XCTAssertEqual(status.phase, .notConnected, signup ?? "absent")
        }
    }

    // MARK: - Choices

    func testOnlyAnOpenRelayOffersCreate() {
        XCTAssertTrue(CloudRelaySignupAccess.open.offersCreate)
        XCTAssertFalse(CloudRelaySignupAccess.inviteOnly.offersCreate)
        XCTAssertFalse(CloudRelaySignupAccess.closed.offersCreate)
        XCTAssertNil(CloudRelaySignup.note(.open))
        XCTAssertEqual(CloudRelaySignup.note(.closed), Self.closedNote)
        XCTAssertEqual(
            CloudRelaySignup.note(.inviteOnly),
            "Omnesis accounts are invite-only for now: creating one needs an invite link. "
                + "To create one with your invite, open the portal on your gateway."
        )
    }

    func testARefusedCreateSaysMoreThanTheStatusReadBeforeIt() throws {
        let open = try SignupFixture.decode()
        XCTAssertEqual(open.signupAccess(refusal: "signup-closed"), .closed)
        XCTAssertEqual(open.signupAccess(refusal: "invite-invalid"), .inviteOnly)
        XCTAssertEqual(open.signupAccess(refusal: "operation-in-progress"), .open)
        XCTAssertEqual(try SignupFixture.decode(signup: #"{"closed":true}"#).signupAccess(refusal: "invite-used"), .closed)
    }

    func testAConnectTheRelayRefusedToCreateAnAccountForBringsTheChoiceBack() throws {
        let closed = try SignupFixture.decode(connect: #"{"state":"failed","error":"signup-closed"}"#)
        XCTAssertEqual(closed.phase, .failed)
        XCTAssertTrue(closed.choosingConnect)
        XCTAssertEqual(closed.signupAccess(refusal: nil), .closed)
        XCTAssertFalse(CloudRelayPresentation.troubled(closed))
        XCTAssertEqual(CloudRelayPresentation.hero(closed).title, "Do you already have an Omnesis account?")

        let invite = try SignupFixture.decode(connect: #"{"state":"failed","error":"invite-expired"}"#)
        XCTAssertTrue(invite.choosingConnect)
        XCTAssertEqual(invite.signupAccess(refusal: nil), .inviteOnly)
        XCTAssertEqual(CloudRelayPresentation.hero(invite).title, "Enroll this gateway in your Omnesis Account")

        // Any other failure is a failure, with its retry.
        let expired = try SignupFixture.decode(connect: #"{"state":"failed","error":"expired"}"#)
        XCTAssertFalse(expired.choosingConnect)
        XCTAssertTrue(CloudRelayPresentation.troubled(expired))
        XCTAssertEqual(CloudRelayPresentation.hero(expired).title, "Couldn't connect")
    }

    func testTheHeadingAsksForAnExistingAccountOnlyWhileClosed() throws {
        XCTAssertEqual(try CloudRelayPresentation.hero(SignupFixture.decode()).title, "Enroll this gateway in your Omnesis Account")
        XCTAssertEqual(
            try CloudRelayPresentation.hero(SignupFixture.decode(signup: #"{"inviteOnly":true}"#)).title,
            "Enroll this gateway in your Omnesis Account"
        )
        XCTAssertEqual(
            try CloudRelayPresentation.hero(SignupFixture.decode(signup: #"{"closed":true}"#)).title,
            "Do you already have an Omnesis account?"
        )
        XCTAssertEqual(
            try CloudRelayPresentation.hero(SignupFixture.decode(), signup: .closed).title,
            "Do you already have an Omnesis account?"
        )
    }

    // MARK: - Requests and the model

    func testOnlyTheScreensReadAsksForSignUpAccess() async throws {
        let session = SignupSession()
        let client = try session.client()
        _ = try await client.cloudRelayStatus(signup: true)
        _ = try await client.cloudRelayStatus()
        XCTAssertEqual(session.requests.map { $0.url?.absoluteString }, [
            "https://gateway.example.test/admin/cloud-relay?signup=1",
            "https://gateway.example.test/admin/cloud-relay",
        ])
    }

    @MainActor
    func testACreateRefusedAsClosedShowsTheClosedChoiceNotAFailure() async throws {
        let session = SignupSession()
        let client = try session.client()
        let model = OmnesisAccountModel()
        await model.load(client: client, signup: true)
        XCTAssertEqual(model.signupAccess, .open)

        session.status = 400
        session.response = #"{"error":"Relay operation was refused.","code":"signup-closed"}"#
        await model.connect(.create, client: client)
        XCTAssertNil(model.failure)
        XCTAssertEqual(model.signupRefusal, "signup-closed")
        XCTAssertEqual(model.signupAccess, .closed)
        XCTAssertEqual(model.status?.phase, .notConnected)

        // The next read carries the gateway's own answer, which the refusal stood in for.
        session.status = 200
        session.response = SignupFixture.status(signup: #"{"closed":true}"#)
        await model.load(client: client, signup: true)
        XCTAssertNil(model.signupRefusal)
        XCTAssertEqual(model.signupAccess, .closed)
    }

    @MainActor
    func testOtherRefusalsOfAConnectStayFailures() async throws {
        let session = SignupSession()
        let client = try session.client()
        let model = OmnesisAccountModel()
        await model.load(client: client)
        session.status = 409
        session.response = #"{"error":"Relay operation was refused.","code":"operation-in-progress"}"#
        await model.connect(.create, client: client)
        XCTAssertEqual(model.failure, "Another change is in progress. Wait for it to finish and try again.")
        XCTAssertNil(model.signupRefusal)
        XCTAssertEqual(model.signupAccess, .open)
    }
}

private enum SignupFixture {
    /// A gateway that has never connected, as the management service writes it. Every value is invented.
    static func status(signup: String? = nil, connect: String? = nil) -> String {
        #"{"revision":1,"enabled":false,"configured":false,"serviceConfigured":true,"#
            + #""config":{"relayUrl":"https://relay.example.test"},"enrollment":{"state":"unconfigured"},"#
            + #""tunnel":{"state":"disabled"},"certificate":{"state":"unconfigured"},"publicMcp":{"ready":false},"#
            + #""account":{"activated":false,"configured":true,"linked":false},"#
            + (connect.map { #""connect":\#($0),"# } ?? "")
            + (signup.map { #""signup":\#($0),"# } ?? "")
            + #""can":{"configure":true,"enable":false,"disable":false,"reconnect":false}}"#
    }

    static func decode(signup: String? = nil, connect: String? = nil) throws -> CloudRelayStatus {
        try JSONDecoder().decode(CloudRelayStatus.self, from: Data(status(signup: signup, connect: connect).utf8))
    }
}

private final class SignupSession: URLSessionLike, @unchecked Sendable {
    var requests: [URLRequest] = []
    var response = SignupFixture.status()
    var status = 200

    func client() throws -> AdminClient {
        try AdminClient(baseURL: XCTUnwrap(URL(string: "https://gateway.example.test")), token: "synthetic-token", session: self)
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        requests.append(request)
        let url = try XCTUnwrap(request.url)
        let answer = try XCTUnwrap(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil))
        return (Data(response.utf8), answer)
    }
}
