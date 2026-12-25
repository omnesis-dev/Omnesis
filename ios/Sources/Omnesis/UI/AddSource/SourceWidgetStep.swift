// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import WebKit

/// A sign-in the provider runs in a window of its own.
struct SourceWidgetStep: View {
    let signIn: SourceSignIn
    let widget: SignInStep.Widget
    let origins: SourceOffer.WidgetOrigins
    @Environment(AppStore.self) private var store
    @State private var session: SourceWidgetSession?
    @State private var failure: String?
    @State private var isShown = false
    @State private var delivered = 0

    var body: some View {
        SignInStepHeading(title: widget.title, instructions: widget.instructions)
        if delivered > 0 {
            AddSourceNote(
                tone: .success,
                text: delivered == 1 ? AddSourceCopy.widgetOne : AddSourceCopy.widgetMany(String(delivered))
            )
        } else {
            AddSourceLead(text: AddSourceCopy.widgetComplete)
        }
        if let failure { AddSourceNote(tone: .danger, text: failure) }
        Button(AddSourceCopy.openSignIn, action: open)
            .buttonStyle(GroupedConfirmButtonStyle())
            .onAppear {
                if session == nil, !ProcessInfo.processInfo.isRenderingPreview { open() }
            }
            .fullScreenCover(isPresented: $isShown) {
                if let session { SourceWidgetWindow(session: session, receive: receive) { isShown = false } }
            }
    }

    private func open() {
        failure = nil
        guard let gateway = store.admin?.baseURL,
              let session = SourceWidgetSession(gateway: gateway, widget: widget, origins: origins) else {
            failure = AddSourceCopy.widgetFailed
            return
        }
        self.session = session
        isShown = true
    }

    private func receive(_ report: SourceWidgetWindow.Report) {
        switch report {
        case .window(.result(let token, let metadata)):
            delivered += 1
            Task { await signIn.submitWidgetResult(token: token, metadata: metadata) }
        case .window(.left): isShown = false
        case .window(.failed):
            isShown = false
            failure = AddSourceCopy.widgetFailed
        case .pageMissing:
            isShown = false
            failure = AddSourceCopy.gatewayUpdate
        }
    }
}

extension ProcessInfo {
    fileprivate var isRenderingPreview: Bool {
        environment["XCODE_RUNNING_FOR_PREVIEWS"] == "1" || environment["XCTestConfigurationFilePath"] != nil
    }
}

/// The window itself, over the whole screen, with a way out of it.
private struct SourceWidgetWindow: View {
    enum Report {
        case window(SourceWidgetSession.Report)
        /// The gateway predates the page that hosts the provider's window.
        case pageMissing
    }

    let session: SourceWidgetSession
    let receive: (Report) -> Void
    let onClose: () -> Void

    var body: some View {
        NavigationStack {
            SourceWidgetBrowser(session: session, receive: receive)
                .background(Theme.bgPrimary)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button(AddSourceCopy.close, action: onClose) }
                }
        }
        .omnesisColorScheme()
    }
}

private struct SourceWidgetBrowser: UIViewRepresentable {
    let session: SourceWidgetSession
    let receive: (SourceWidgetWindow.Report) -> Void
    static let channel = "omnesisWidget"

    func makeCoordinator() -> SourceWidgetCoordinator {
        SourceWidgetCoordinator(session: session, receive: receive)
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(context.coordinator, name: Self.channel)
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        // The store lives only as long as this window; no cookie leaves it.
        let rules = #"[{"trigger":{"url-filter":".*"},"action":{"type":"block-cookies"}}]"#
        let coordinator = context.coordinator
        WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: "omnesis-widget-no-cookies-v1", encodedContentRuleList: rules
        ) { list, _ in
            DispatchQueue.main.async {
                guard !coordinator.isClosed else { return }
                guard let list else {
                    coordinator.receive(.window(.failed))
                    return
                }
                view.configuration.userContentController.add(list)
                var request = URLRequest(url: session.page)
                request.httpShouldHandleCookies = false
                view.load(request)
            }
        }
        return view
    }

    func updateUIView(_: WKWebView, context _: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: SourceWidgetCoordinator) {
        coordinator.isClosed = true
        view.stopLoading()
        view.configuration.userContentController.removeScriptMessageHandler(forName: channel)
        view.navigationDelegate = nil
        view.uiDelegate = nil
    }
}

private final class SourceWidgetCoordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    let session: SourceWidgetSession
    let receive: (SourceWidgetWindow.Report) -> Void
    var isClosed = false
    private var hasStarted = false

    init(session: SourceWidgetSession, receive: @escaping (SourceWidgetWindow.Report) -> Void) {
        self.session = session
        self.receive = receive
    }

    private func fail() {
        if !isClosed { receive(.window(.failed)) }
    }

    func webView(_ webView: WKWebView, didFinish _: WKNavigation?) {
        guard !isClosed, !hasStarted, webView.url == session.page else { return }
        hasStarted = true
        webView.evaluateJavaScript("typeof window.omnesisWidgetHost") { [weak self] kind, _ in
            guard let self, !self.isClosed else { return }
            // An older gateway answers this address with the portal itself.
            guard kind as? String == "object" else { return self.receive(.pageMissing) }
            webView.evaluateJavaScript(self.session.script) { [weak self] _, error in
                if error != nil { self?.fail() }
            }
        }
    }

    func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard !isClosed, message.frameInfo.isMainFrame,
              origin.protocol == session.page.scheme, origin.host == session.page.host,
              (origin.port == 0 ? 443 : origin.port) == (session.page.port ?? 443),
              let report = session.report(from: message.body) else { return }
        receive(.window(report))
    }

    func webView(
        _: WKWebView,
        decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard !isClosed, let url = action.request.url else { return decisionHandler(.cancel) }
        let isAllowed = action.targetFrame?.isMainFrame == false ? session.allowsFrame(url) : url == session.page
        decisionHandler(isAllowed ? .allow : .cancel)
    }

    func webView(
        _: WKWebView,
        decidePolicyFor response: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        if response.isForMainFrame, let status = (response.response as? HTTPURLResponse)?.statusCode, status != 200 {
            decisionHandler(.cancel)
            if status == 404, !isClosed { receive(.pageMissing) } else { fail() }
            return
        }
        decisionHandler(.allow)
    }

    /// The gateway is held to the same trust as every other request to it.
    func webView(
        _: WKWebView,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        let paired = OmnesisURLSession.shared
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              challenge.protectionSpace.host == session.page.host,
              let delegate = paired.delegate as? URLSessionDelegate,
              delegate.responds(to: #selector(URLSessionDelegate.urlSession(_:didReceive:completionHandler:))) else {
            return completionHandler(.performDefaultHandling, nil)
        }
        delegate.urlSession?(paired, didReceive: challenge, completionHandler: completionHandler)
    }

    func webView(
        _: WKWebView,
        createWebViewWith _: WKWebViewConfiguration,
        for _: WKNavigationAction,
        windowFeatures _: WKWindowFeatures
    )
        -> WKWebView? {
        fail()
        return nil
    }

    func webView(_: WKWebView, didFailProvisionalNavigation _: WKNavigation?, withError error: Error) {
        // Turning a page away above also ends here.
        if (error as NSError).domain != "WebKitErrorDomain" { fail() }
    }
}
#endif
