// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

/// Adding a source, and signing in to one again, as the person sees it.
extension PreviewSnapshotTests {
    private typealias Data = AddSourcePreviewData

    func testAddSourceCatalogue() {
        snapshot(AddSourceCataloguePreview(), name: "add-source-catalogue")
        snapshot(AddSourceCataloguePreview(catalogue: SourceCatalogue()), name: "add-source-catalogue-empty")
        snapshot(AddedSourcesPreview(), name: "add-source-added-accounts")
        snapshot(
            AddedSourcesPreview().environment(\.dynamicTypeSize, .accessibility2), name: "add-source-added-accounts-large-text"
        )
    }

    func testAddSourceStages() {
        let tasks = Data.catalogue.offers[2]
        let source = Data.catalogue.sources[2]
        let stages: [(String, AddSourceFlow)] = [
            ("pick-computer", Data.flow(Data.mail, .pickComputer([Data.studio, Data.laptop]))),
            ("join", Data.flow(tasks, .join(
                source, hostName: Data.studio.name, candidates: [Data.catalogue.devices[1]], members: [Data.catalogue.devices[0]]
            ))),
            ("form", Data.flow(Data.notes, .form, form: Data.notesForm)),
            ("accounts", Data.flow(Data.mail, .choose(AccountOffer(
                fresh: ["maya@example.com", "team@example.org"], alreadyAdded: ["david@example.com"], isFromSignIn: true
            )))),
            ("credentials", Data.flow(Data.mail, .credentials(Data.ask))),
            ("report", Data.flow(Data.mail, .done(Data.report))),
            ("failed", Data.flow(Data.mail, .signInFailed(.init(
                message: "Example Mail turned the client secret down.",
                remedy: "Copy it again from the app's Keys tab.",
                wait: AddSourceCopy.waitMinutes("5"),
                areCredentialsRejected: true
            )))),
        ]
        for (name, flow) in stages {
            snapshot(AddSourceStagePreview(flow: flow), name: "add-source-\(name)")
        }
    }

    /// A source only one computer can read offers to move it from here.
    func testAddSourceOffersToMoveIt() {
        let source = SourceAdminPreviewData.exclusive
        let flow = Data.flow(Data.notes, .exclusive(
            ListedSource(id: source.id, type: source.type, accountId: source.accountId, deviceId: source.deviceId),
            hostName: "studio-mac"
        ))
        let admin = SourceAdminModel(devices: SourceAdminPreviewData.devices, descriptor: SourceAdminPreviewData.descriptor)
        snapshot(
            NavigationStack { AddSourceFlowView(flow: flow, moveFrom: admin) {} }
                .environment(AppStore.preview(sources: [source])),
            name: "add-source-exclusive"
        )
    }

    func testAddSourceSignInSteps() {
        let steps: [(String, SignInStep)] = [
            ("page", Data.page), ("loopback", Data.loopbackPage), ("scan", Data.scan), ("fields", Data.fields),
            ("code", Data.code), ("waiting", .waiting("Reading your account")),
            ("widget", .widget(.init(kind: "example", payload: [:], title: "Connect your bank"))),
            ("unsupported", .unsupported(title: "Look at the camera", instructions: nil)),
        ]
        for (name, step) in steps {
            snapshot(AddSourceStagePreview(flow: Data.flow(Data.mail, .signIn, step: step)), name: "sign-in-\(name)")
        }
    }

    func testSigningInOnThisPhone() {
        for (name, flow) in [
            ("ready", Data.signingInHere()),
            ("open", Data.signingInHere(.open)),
            ("closed", Data.signingInHere(.closed)),
            ("unsent", Data.signingInHere(.back, unsentCode: .init(code: "example-code"))),
            ("declined", Data.flow(Data.mail, .signInFailed(.init(message: AddSourceCopy.signInDeclined)))),
        ] {
            snapshot(AddSourceStagePreview(flow: flow), name: "sign-in-here-\(name)")
        }
    }

    func testChoosingAReturnAddress() {
        snapshot(CredentialsChoicePreview(), name: "add-source-credentials-choice")
    }

    func testSigningInAnotherWay() {
        snapshot(SignInStuckPreview(), name: "sign-in-another-way")
        snapshot(SignInStuckPreview(phase: .open), name: "sign-in-another-way-open")
    }

    func testSignInAgain() {
        snapshot(SourceAttentionPreview(), name: "sign-in-again-attention")
        snapshot(SourceAttentionPreview(isOpen: true), name: "sign-in-again-attention-open")
        for (name, flow) in [
            ("page", Data.again(.signIn, step: Data.returningPage)),
            ("wrong-account", Data.again(.wrongAccount("jamie@example.com"))),
            ("done", Data.again(.done(SignInRecord(state: "completed")))),
        ] {
            snapshot(
                SignInAgainView(flow: flow, sourceNames: ["Example Mail", "Example Calendar"]).environment(Data.store),
                name: "sign-in-again-\(name)"
            )
        }
    }
}
