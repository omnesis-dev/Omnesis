// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
import XCTest

final class OnboardingPresentationTests: XCTestCase {
    func testOnlyObservedUnpreparedChoiceAllowsChangingTheLibraryLocation() throws {
        for (json, local, change) in [
            (#"{"phase":"waiting","mode":"home"}"#, true, false),
            (#"{"phase":"waiting","mode":"joined"}"#, false, false),
            (#"{"phase":"waiting"}"#, false, true),
            (#"{"phase":"waiting","retired":true}"#, false, false),
        ] {
            let state = try JSONDecoder().decode(DesktopState.self, from: Data(json.utf8))
            XCTAssertEqual(state.waitingForLocalLibrary, local)
            XCTAssertEqual(state.canChangeUnpreparedChoice, change)
        }
    }

    func testAMissingKeyIsNamedForTheLibraryHereOrTheConnectionElsewhere() throws {
        for (json, title) in [
            (#"{"phase":"error","mode":"home","keyMissing":true}"#, "Your library’s key is missing"),
            (#"{"phase":"error","mode":"joined","keyMissing":true}"#, "Connect this Mac again"),
            (#"{"phase":"error","mode":"home"}"#, "Omnesis needs your attention"),
            (#"{"phase":"error","mode":"home","keyMissing":false}"#, "Omnesis needs your attention"),
        ] {
            let state = try JSONDecoder().decode(DesktopState.self, from: Data(json.utf8))
            XCTAssertEqual(state.statusLabel, title, json)
            XCTAssertEqual(state.libraryKeyMissing, state.keyMissing == true && state.mode == "home")
            XCTAssertEqual(state.connectionKeyMissing, state.keyMissing == true && state.mode == "joined")
        }
    }

    func testOnlyALibraryOnThisMacThatIsStartingHasAStartProblem() throws {
        for (json, problem) in [
            (#"{"phase":"waiting","mode":"home","startFailure":"settings"}"#, DesktopStartProblem.settings),
            (#"{"phase":"waiting","mode":"home","startFailure":"damaged"}"#, .damaged),
            (#"{"phase":"waiting","mode":"home","startFailure":"forbidden"}"#, .forbidden),
            (#"{"phase":"waiting","mode":"home","startFailure":"full"}"#, .full),
            (#"{"phase":"waiting","mode":"home","startFailure":"newer"}"#, .newer),
            (#"{"phase":"waiting","mode":"home","startFailure":"a-later-reason"}"#, nil),
            (#"{"phase":"waiting","mode":"home"}"#, nil),
            (#"{"phase":"waiting","mode":"joined","startFailure":"full"}"#, nil),
            (#"{"phase":"waiting","mode":"home","stopped":true,"startFailure":"full"}"#, nil),
        ] {
            let state = try JSONDecoder().decode(DesktopState.self, from: Data(json.utf8))
            XCTAssertEqual(state.startProblem, problem, json)
            if state.waitingForLocalLibrary {
                XCTAssertEqual(state.statusLabel, problem == nil ? "Starting your library" : "Your library can’t start")
            }
        }
    }

    func testCertificateConsentRequiresReadableHTTPSAuthorityTerms() throws {
        for (url, allowed) in [
            ("https://ca.example.com/terms", true), ("http://ca.example.com/terms", false),
            ("https://user:secret@ca.example.com/terms", false), ("file:///terms", false),
        ] {
            let state = try JSONDecoder().decode(DesktopState.self, from: JSONSerialization.data(withJSONObject: [
                "phase": "accountRequired", "signup": ["acmeTermsUrl": url],
            ]))
            XCTAssertEqual(state.signup?.readableTermsURL != nil, allowed)
        }
        XCTAssertNil(DesktopState(phase: .accountRequired).signup?.readableTermsURL)
    }
}
