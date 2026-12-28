// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ExtensionCatalog } from "./en.js";

export const ja: ExtensionCatalog = {
  "safari.brandSub": "Safariキャプチャ",
  "safari.thisSite": "このサイト",
  "safari.allSites": "すべてのサイト",
  "safari.pauseHour": "1時間一時停止",
  "safari.pauseOpen": "再開するまで一時停止",
  "safari.resume": "キャプチャを再開",
  "safari.checking": "確認中…",
  "safari.unpairedHeadline": "まだ接続されていません",
  "safari.unpairedDetail":
    "Omnesisアプリを開いてgatewayとペアリングしてください。以後、Safariで閲覧したページがインデックスに保存されます。",
  "safari.queuedWaiting": {
    other: "{count}ページが送信待ちです。",
  },
  "safari.lastSavedAt": "最後にページを保存した時刻: {time}。",
  "safari.waitingPolicyHeadline": "gatewayを待っています",
  "safari.waitingPolicyDetail": "{gatewayHost}がキャプチャ設定を送るまで、何も取り込みません。",
  "safari.pausedHeadline": "キャプチャは一時停止中",
  "safari.pausedUntil": "{time}に再開します。",
  "safari.pausedIndefinite": "再開するまで一時停止します。",
  "safari.refusedHeadline": "Omnesisアプリを開いてください",
  "safari.refusedDetail":
    "gatewayがSafariの接続を拒否しました。アプリを開くと再接続します。閲覧済みのページはこのデバイスに保持されます。",
  "safari.unreachableHeadline": "gatewayに接続できません",
  "safari.unreachableDetail":
    "ページはこのデバイスに保持され、{gatewayHost}が応答したら送信されます。",
  "safari.siteExcludedHeadline": "このサイトは取り込みません",
  "safari.connectedTo": "{gatewayHost}に接続中。",
  "safari.blockedHeadline": "このサイトはまだ許可されていません",
  "safari.blockedDetail":
    "SafariのページメニューでこのWebサイトにOmnesisを許可してから、ページを再読み込みしてください。それまで何も読み取りません。",
  "safari.pageExcludedHeadline": "このページは取り込みません",
  "safari.sensitiveFieldDetail":
    "パスワード、認証コード、カードの入力欄があるページは読み取りません。",
  "safari.capturingHeadline": "閲覧したページを保存中",
  "safari.includeSite": "このサイトを再び取り込む",
  "safari.excludeSite": "このサイトを取り込まない",
  "safari.appNoAnswer": "Omnesisアプリが応答しませんでした。",
  "chrome.brandSub": "ブラウザキャプチャ",
  "chrome.tellOmnesis": "Omnesisに伝える",
  "chrome.tellOmnesisShortcutMissing":
    "Omnesisに伝える · chrome://extensions/shortcutsでショートカットを割り当て",
  "chrome.tellOmnesisShortcut": "Omnesisに伝える · {shortcut}",
  "chrome.yes": "はい",
  "chrome.no": "いいえ",
  "chrome.checking": "確認中…",
  "chrome.sourceFallback": "ソース",
  "chrome.pageFallback": "ページ",
  "chrome.noteFallback": "メモ",
  "chrome.tryAgain": "再試行",
  "chrome.workerUnavailable": "バックグラウンドワーカーを利用できません",
  "chrome.workerShortUnavailable": "ワーカー利用不可",
  "chrome.badge.notPaired": "Omnesis — 未ペアリング",
  "chrome.badge.rejected":
    "Omnesis — gatewayがページを拒否しました{reason}。再ペアリングしてください。",
  "chrome.badge.badScope":
    "Omnesis — ペアリングのスコープが古いか想定外です。再ペアリングしてwrite:webのみを使用してください",
  "chrome.badge.missingHost":
    "Omnesis — HTTPSページへのアクセス権がありません。ペアリング設定を開いて許可してください",
  "chrome.badge.handoffDelayed":
    "Omnesis — 取り込みの受け渡しが遅れています。ページを開いている間、再試行します",
  "chrome.badge.serverPaused": "Omnesis — このブラウザからの収集はOmnesisで一時停止されています",
  "chrome.badge.serverRemoved":
    "Omnesis — BrowserソースはOmnesisで削除されました。再開するには再ペアリングしてください",
  "chrome.badge.retry": "Omnesis — アップロードを再試行のため保持: {reason}",
  "chrome.badge.paused": "Omnesis — キャプチャ一時停止中",
  "chrome.badge.unreachable": "Omnesis — gatewayに接続できません{queued}",
  "chrome.badge.unreachableQueued": "、{count}件が待機中",
  "chrome.badge.degraded": "Omnesis — gatewayの確認結果が不確定です{reason}",
  "chrome.badge.waitingPolicy":
    "Omnesis — gatewayのキャプチャ設定を待っています。まだ何も取り込んでいません",
  "chrome.badge.queueCorruption":
    "Omnesis — 破損した未送信データを破棄しました。新しい取り込みは続きます",
  "chrome.badge.queueOverflow":
    "Omnesis — ローカルのアップロード上限に達しました。古い保留データを破棄しました",
  "chrome.badge.failure": "Omnesis — アップロードを破棄しました: {reason}",
  "chrome.badge.queued": {
    other: "Omnesis — {count}件のアップロードが待機中",
  },
  "chrome.badge.ready": "Omnesis — 取り込み準備完了",
  "chrome.warn.gatewayVersion":
    "このgateway（{gatewayVersion}）は、この拡張機能のキャプチャに必要な要件（{floor}）を満たしていません。gatewayを更新してください。",
  "chrome.warn.rejected":
    "gatewayがページを拒否しています: {reason}。このブラウザを再ペアリングしてtokenを更新してください。",
  "chrome.warn.missingWriteScope": "tokenに必要な書き込みスコープがありません",
  "chrome.warn.badScope":
    "このブラウザのペアリングのスコープがwrite:webのみではなく、古いか想定外です。再ペアリングしてください。",
  "chrome.warn.missingHost":
    "ChromeがOmnesisによるHTTPSページの監視を許可していません。ペアリング設定を開いてHTTPSページへのアクセスを許可してください。",
  "chrome.warn.handoffDelayed":
    "取り込みの受け渡しが遅れています。Omnesisが再試行中です。ページを開いたままにしてください。",
  "chrome.warn.serverPaused":
    "このブラウザからの収集はOmnesisで一時停止されています。続けるにはそちらでBrowserソースを再開してください。",
  "chrome.warn.serverRemoved":
    "Browserソースが削除されたため、Omnesisはこのブラウザからの収集を停止しました。再開するには再ペアリングしてください。",
  "chrome.warn.retryDoc":
    "ページのアップロードに失敗しました: {reason}。データは保持され、自動で再試行します。",
  "chrome.warn.retryVisit":
    "閲覧分析のアップロードに失敗しました: {reason}。データは保持され、自動で再試行します。",
  "chrome.warn.unreachable":
    "現在gatewayに接続できません。取り込みは待機し、復旧後に同期されます。",
  "chrome.warn.degraded":
    "gatewayは応答しましたが、状態確認の結果が不確定です{reason}。Omnesisは自動で再確認します。",
  "chrome.warn.waitingPolicy":
    "gatewayからキャプチャ設定をまだ読み込めていません。読み込むまで何も取り込みません。Omnesisは再試行を続けます。",
  "chrome.warn.queueCorruptionUnknown":
    "保存されていた未送信データが破損したため、リセットしました。新しいページの同期は続きます。",
  "chrome.warn.queueCorruptionCount": {
    other: "破損した未送信データ{count}件を破棄しました。新しいページの同期は続きます。",
  },
  "chrome.warn.queueOverflow":
    "ローカルのアップロード上限に達しました。{docs}と{visits}を破棄しました。新しい取り込みは続きます。",
  "chrome.warn.queueOverflowDocs": {
    other: "ページのアップロード{count}件",
  },
  "chrome.warn.queueOverflowVisits": {
    other: "閲覧分析のアップロード{count}件",
  },
  "chrome.warn.failureDoc": {
    other: "ページのアップロード{count}件を破棄しました: {reason}。",
  },
  "chrome.warn.failureVisit": {
    other: "閲覧分析のアップロード{count}件を破棄しました: {reason}。",
  },
  "chrome.page.excl.excluded-domain": "除外 — このサイトは除外リストにあります",
  "chrome.page.excl.owned-domain": "別のソースで対応済み",
  "chrome.page.excl.built-in-domain": "メール、メッセージ、パスワードのサイト",
  "chrome.page.excl.skipped-path": "ログイン、支払い、認証情報のページ",
  "chrome.page.excl.sensitive-field": "このページにパスワード、コード、カードの入力欄があります",
  "chrome.page.excl.gateway-host": "これはあなたのOmnesis gatewayです",
  "chrome.page.excl.removed-page": "インデックスから削除済み",
  "chrome.page.excl.invalid-url": "対象外",
  "chrome.page.excl.paused": "キャプチャ一時停止中",
  "chrome.page.excl.no-policy": "キャプチャ設定を待っています",
  "chrome.page.excl.unpaired": "未ペアリング",
  "chrome.page.excl.fallback": "キャプチャ設定により除外",
  "chrome.page.accessMissing": "アクセスが許可されていません",
  "chrome.page.checkFailed": "確認に失敗",
  "chrome.page.unavailable": "利用不可",
  "chrome.page.ineligible": "対象外",
  "chrome.page.watching": "監視中（5秒滞在）",
  "chrome.page.checking": "対象か確認中",
  "chrome.page.handoffDelayed": "受け渡しが遅延 — 再試行中",
  "chrome.page.notAttached": "未監視 — 再読み込みしてください",
  "chrome.page.notAttachedWarn":
    "Omnesisはすでに開いていたこのページを監視していません。ページを再読み込みするとキャプチャが有効になります。",
  "chrome.popup.connectIntro":
    "閲覧したページを自分専用のインデックスに保存します。ペアリングコードかOmnesisアカウントで接続してください。",
  "chrome.popup.ackWarning": "過去の損失の通知を閉じる",
  "chrome.popup.connectBrowser": "ブラウザを接続",
  "chrome.popup.settings": "設定",
  "chrome.popup.reviewConnection": "接続を確認",
  "chrome.popup.labelGateway": "gateway",
  "chrome.popup.labelPending": "未送信",
  "chrome.popup.labelCurrentPage": "現在のページ",
  "chrome.popup.labelLastSync": "最後に同期したページ",
  "chrome.popup.connectionDetails": "接続の詳細",
  "chrome.popup.labelChecked": "gateway確認日時",
  "chrome.popup.labelPaired": "ペアリング済み",
  "chrome.popup.labelScope": "ページをインデックス可能",
  "chrome.popup.excludeHint":
    "除外ドメインと一時停止は、このgatewayとペアリングしたすべてのブラウザで共有されます。",
  "chrome.popup.screenshotsLabel": "各ページのスクリーンショットを保存",
  "chrome.popup.screenshotsHint":
    "ページの表示部分で、ペアリング済みの全ブラウザで共有されます。スクリーンショットはテキストのように墨消しされず、ページと一緒に削除されます。",
  "chrome.popup.screenshotsNotAllowed":
    "Chromeはまだこのブラウザにスクリーンショットの撮影を許可していません。",
  "chrome.popup.allowScreenshots": "スクリーンショットを許可",
  "chrome.popup.recentSummary": "最近同期したページ",
  "chrome.popup.justNow": "たった今",
  "chrome.popup.minutesAgo": "{count}分前",
  "chrome.popup.hoursAgo": "{count}時間前",
  "chrome.popup.daysAgo": "{count}日前",
  "chrome.popup.resumesInMin": "{min}分後に再開",
  "chrome.popup.resumesInHr": "{hr}h{minPart}後に再開",
  "chrome.popup.controlFailedWarn":
    "キャプチャの操作が拡張機能のバックグラウンドワーカーに届きませんでした。拡張機能を再読み込みして、もう一度お試しください。",
  "chrome.popup.stateControlFailed": "操作に失敗",
  "chrome.popup.checkFailedWarn":
    "拡張機能のバックグラウンド確認に失敗しました。chrome://extensionsでこの拡張機能を再読み込みしてください。",
  "chrome.popup.stateCheckFailed": "確認に失敗",
  "chrome.popup.pausedAll": "ペアリング済みの全ブラウザでキャプチャ一時停止中",
  "chrome.popup.pausedAllUntil": "ペアリング済みの全ブラウザでキャプチャ一時停止中 — {resumesIn}",
  "chrome.popup.resumeCapturing": "キャプチャを再開",
  "chrome.popup.pauseAllLabel": "ペアリング済みの全ブラウザでキャプチャを一時停止",
  "chrome.popup.pause1h": "1時間",
  "chrome.popup.pause1d": "1日",
  "chrome.popup.pauseIndef": "再開するまで",
  "chrome.popup.stateNotCapturing": "取り込んでいません",
  "chrome.popup.hostExcluded": "{host}は除外されています。",
  "chrome.popup.excludeHost": "{host}を除外",
  "chrome.popup.excludeFailed": "{host}を除外できませんでした: {error}",
  "chrome.popup.viaRelay": "Omnesisリレー経由",
  "chrome.popup.stateUnpaired": "未ペアリング",
  "chrome.popup.statePaused": "一時停止中",
  "chrome.popup.stateNotSyncing": "同期していません",
  "chrome.popup.stateSyncing": "同期中",
  "chrome.popup.stateReady": "準備完了",
  "chrome.options.docTitle": "Omnesis — ブラウザ設定",
  "chrome.options.titlePaired": "ブラウザ設定",
  "chrome.options.titleSetup": "ブラウザキャプチャを設定",
  "chrome.options.titleConnect": "Omnesisに接続",
  "chrome.options.descPaired": "このブラウザの接続とキャプチャの設定を管理します。",
  "chrome.options.descSetup":
    "プロファイル名を選び、このブラウザが取り込んでよい内容を確認してください。",
  "chrome.options.descConnect":
    "gatewayの「設定」→「デバイス」で、ブラウザ拡張機能のペアリングコードを作成してください。",
  "chrome.options.tailscaleTitle": "Tailscaleを使っていますか？",
  "chrome.options.tailscaleP1":
    "Tailscaleのアドレスのようです。非公開のgatewayの場合は、このコンピュータにTailscaleをインストールするか開き、gatewayと同じTailscaleネットワークに接続してください。その後、同じペアリングコードでもう一度お試しください。",
  "chrome.options.tailscaleInstall": "Tailscaleをインストール",
  "chrome.options.tailscaleP2":
    "それでも失敗する場合は、gatewayがオンラインで、ChromeがそのHTTPS証明書を信頼しているか確認してください。",
  "chrome.options.connectedToPrefix": "接続先: ",
  "chrome.options.captureOnly": "ブラウザキャプチャのみ",
  "chrome.options.captureScopePrefix": "取り込み範囲: ",
  "chrome.options.chromeNotWatching": "ChromeがOmnesisによるHTTPSページの監視を許可していません。",
  "chrome.options.grantHttps": "HTTPSページへのアクセスを許可",
  "chrome.options.unpair": "ペアリングを解除",
  "chrome.options.connectManualAria": "ペアリングコードで接続",
  "chrome.options.wherePairingCode": "ペアリングコードの入手方法",
  "chrome.options.wherePairingCodePrefix": "gatewayのポータルで作成するか、次を実行してください: ",
  "chrome.options.gatewayUrlLabel": "gatewayのURL",
  "chrome.options.gatewayUrlHint":
    "ブラウザが信頼するHTTPSのホスト名を使ってください。IPアドレスと信頼されていない証明書には対応していません。",
  "chrome.options.pairingCodeLabel": "ペアリングコード",
  "chrome.options.pairingCodePlaceholder": "10文字のコード",
  "chrome.options.continue": "続行",
  "chrome.options.connectAccountAria": "Omnesisアカウントで接続",
  "chrome.options.haveAccount": "Omnesisアカウントをお持ちですか？",
  "chrome.options.accountHint": "アカウントは招待制です。Googleかpasskeyでサインインしてください。",
  "chrome.options.signIn": "Omnesisにサインイン",
  "chrome.options.chooseGateway": "gatewayを選択",
  "chrome.options.verifyDevicePrompt":
    "すでに使っているデバイスでOmnesisを開き、コードが一致する場合のみこのブラウザを承認してください:",
  "chrome.options.waitingApproval": "承認を待っています…",
  "chrome.options.codesMatch": "コードは一致 — 続行",
  "chrome.options.cancelSignIn": "サインインをキャンセル",
  "chrome.options.keepTabOpen": "設定が完了するまで、このタブを開いたままにしてください。",
  "chrome.options.profileNameTitle": "このChromeプロファイルの名前",
  "chrome.options.profileLabelInput": "プロファイル名",
  "chrome.options.profilePlaceholder": "仕事用Chrome",
  "chrome.options.profileHint":
    "このChromeプロファイルで取り込んだページの横に表示されます。例: 仕事用Chrome、個人用Chrome。",
  "chrome.options.profileMissing":
    "どのChromeプロファイルが取り込んだかをOmnesisが分かるように、名前を追加してください。",
  "chrome.options.saveProfileName": "プロファイル名を保存",
  "chrome.options.disclosureTitle": "ブラウザキャプチャ",
  "chrome.options.disclosureP1":
    "Omnesisは、閲覧したHTTPSページの読める本文、URL、タイトルと、訪問時刻、注視した滞在時間、このChromeプロファイルの名前を取り込みます。ログインしているページが含まれることもあります。取り込んだデータは選んだgatewayにのみ送られます。",
  "chrome.options.disclosureP2":
    "ページのスクリーンショットは設定で有効にしない限りオフです。有効にすると、取り込んだ各ページの表示部分を墨消しせずに保存します。",
  "chrome.options.disclosureP3Prefix":
    "シークレットウィンドウ、サインインページ、除外サイトは取り込みません。キャプチャの一時停止、サイトの除外、ペアリング解除はいつでも可能です。",
  "chrome.options.privacyPolicy": "プライバシーポリシー",
  "chrome.options.storageSummary": "保存とプライバシー",
  "chrome.options.storageBody":
    "ページに5秒以上フォーカスすると取り込みが始まります。取り込んだデータは上限のあるローカルの再試行キューで待機します。gatewayの認証情報、固定のブラウザデバイスID、キュー、最近の送信状況は、このChromeプロファイル内にローカル保存されます。ページのスクリーンショットを含むキャプチャ設定はgatewayに保存され、ペアリングしたブラウザで共有されます。",
  "chrome.options.captureConsent": "内容を理解し、ブラウザキャプチャを開始します。",
  "chrome.options.startCapturing": "キャプチャを開始",
  "chrome.options.back": "戻る",
  "chrome.options.unpairedAccessWarn":
    "Chromeのページアクセス権は付与されたままですが、ペアリングしていない間はキャプチャは動作しません。",
  "chrome.options.removeHttpsAccess": "HTTPSページへのアクセス権を削除",
  "chrome.options.excludedSitesTitle": "除外サイト",
  "chrome.options.excludedSitesDesc":
    "これらのサイトは取り込みません。サブドメインも含まれ、除外はこのgatewayに接続するすべてのブラウザに適用されます。",
  "chrome.options.addDomainLabel": "ドメインを追加",
  "chrome.options.exclusionPurge": "このドメインから取り込み済みのページも削除する",
  "chrome.options.excludeDomainBtn": "ドメインを除外",
  "chrome.options.exclusionsEmpty": "除外したドメインはまだありません。",
  "chrome.options.exclusionsUnpaired":
    "ペアリングした各ブラウザで共有する除外設定を管理するには、このブラウザをペアリングしてください。",
  "chrome.options.exclusionsLoading": "gatewayからキャプチャ設定をまだ読み込めていません。",
  "chrome.options.screenshotsTitle": "ページのスクリーンショット",
  "chrome.options.screenshotsDesc":
    "オンにすると、gatewayとペアリングしたすべてのブラウザが、取り込んだ各ページの表示部分のスクリーンショットも保存し、Omnesisはページのプレビューとして表示します。スクリーンショットは取り込んだテキストと違って墨消しされません。画面に表示されているものはすべて画像に写ります。スクリーンショットはページと一緒に削除されます。オンにしない限りオフです。Chromeは全サイトへのアクセス権がある拡張機能にしか撮影を許可しないため、オンにするとこのブラウザでその権限を求めます。他のペアリング済みブラウザでは、それぞれここで一度だけ確認します。",
  "chrome.options.allowScreenshotsBrowser": "このブラウザでスクリーンショットを許可",
  "chrome.options.setupGateway": "gateway: {url}",
  "chrome.options.accountConsentError":
    "取り込みの説明を読み、ブラウザキャプチャを開始することを確認してください。",
  "chrome.options.signInFailed": "サインインに失敗しました: {error}",
  "chrome.options.connectingGateway": "{name}に接続中…",
  "chrome.options.approveBrowserInfo":
    "すでに使っているデバイスで、このブラウザを承認してください。",
  "chrome.options.approvedConfirmCode":
    "承認されました。これが別のデバイスで照合したコードか確認してください。",
  "chrome.options.confirmCodesMatched":
    "接続を完了するには、コードが一致したことを確認してください。",
  "chrome.options.signInWindowInfo":
    "OmnesisのウィンドウでGoogleかpasskeyを使ってサインインしてください。",
  "chrome.options.noGatewaysError":
    "このアカウントにはgatewayがありません。gatewayをこのOmnesisアカウントに接続してから、もう一度お試しください。",
  "chrome.options.gatewayOnline": "オンライン",
  "chrome.options.gatewayOffline": "オフライン",
  "chrome.options.chooseGatewayInfo": "このブラウザを接続するgatewayを選んでください。",
  "chrome.options.chooseCaptureSettings": "接続を完了するには、キャプチャ設定を選んでください。",
  "chrome.options.couldNotContinue": "続行できませんでした: {error}",
  "chrome.options.enterPairingCode": "gatewayのペアリングコードを入力してください。",
  "chrome.options.enterProfileName": "このChromeプロファイルの名前を入力してください。",
  "chrome.options.profileNameTooLong": "Chromeプロファイル名が長すぎます。",
  "chrome.options.startingCapture": "ブラウザキャプチャを開始中…",
  "chrome.options.pairedGrantBelow": "{warning}。下でHTTPSページへのアクセスを許可してください。",
  "chrome.options.pairedDone": "ペアリングしました。このページは閉じてかまいません。",
  "chrome.pairing.wrongKind":
    "このコードは別の種類のデバイス用です。Omnesisで「ソース」を開き、「Web Pages」を追加してこのブラウザ用のコードを取得し、ここに入力してください。",
  "chrome.options.couldNotStartCapture": "キャプチャを開始できませんでした: {error}",
  "chrome.options.setupCancelled":
    "接続の設定をキャンセルしました。接続方法をもう一度選んでください。",
  "chrome.options.couldNotLoadConnection": "接続設定を読み込めませんでした: {error}",
  "chrome.options.profileSaved": "Chromeプロファイル名を保存しました。",
  "chrome.options.couldNotSaveProfile": "プロファイル名を保存できませんでした: {error}",
  "chrome.options.unpairPermWarn":
    "ペアリングは解除しましたが、Chromeがページアクセス権を削除できませんでした: {warning}。拡張機能のサイトアクセス設定で削除してください。",
  "chrome.options.unpairedOk":
    "ペアリングを解除しました。再度ペアリングするまで、拡張機能は送信を停止します。",
  "chrome.options.unpairFailed": "ペアリングの解除に失敗しました: {error}",
  "chrome.options.revokePermWarn":
    "Chromeがページアクセス権を削除できませんでした: {warning}。拡張機能のサイトアクセス設定で削除してください。",
  "chrome.options.httpsRemoved": "HTTPSページへのアクセス権を削除しました。",
  "chrome.options.couldNotRemoveAccess": "ページアクセス権を削除できませんでした: {error}",
  "chrome.options.httpsGranted":
    "HTTPSページへのアクセスを許可しました。すでに開いているページは再読み込みすると監視が始まります。",
  "chrome.options.couldNotGrantAccess": "ページアクセス権を付与できませんでした: {error}",
  "chrome.options.removeBtn": "削除",
  "chrome.options.couldNotUpdateExclusions": "除外設定を更新できませんでした: {error}",
  "chrome.options.domainNoLongerExcluded":
    "{domain}は、ペアリング済みのすべてのブラウザで除外が解除されました。",
  "chrome.options.invalidDomain": "「{value}」は有効なドメインではありません。",
  "chrome.options.domainExcludedPurged": {
    other:
      "{domain}をペアリング済みの全ブラウザで除外しました。取り込み済みの{count}ページを削除しました。",
  },
  "chrome.options.domainExcluded": "{domain}をペアリング済みの全ブラウザで除外しました。",
  "chrome.options.signInCancelled":
    "サインインをキャンセルしました。サインインのウィンドウが開いたままなら閉じてください。",
  "chrome.options.couldNotLoadSettings":
    "拡張機能の設定を読み込めませんでした: {error}。拡張機能とこのページを再読み込みして、もう一度お試しください。",
  "chrome.actions.couldNotSavePairing": "拡張機能がペアリングを保存できませんでした",
  "chrome.actions.couldNotSaveProfile": "拡張機能がプロファイル名を保存できませんでした",
  "chrome.actions.couldNotActivateCapture": "拡張機能がページのキャプチャを有効にできませんでした",
  "chrome.screenshots.hintUnpaired":
    "この設定をペアリング済みブラウザ向けに変更するには、このブラウザをペアリングしてください。",
  "chrome.screenshots.hintUnsupported":
    "ページのスクリーンショットをオンにするには、gatewayの更新が必要です。",
  "chrome.screenshots.hintUnavailable":
    "現在gatewayがスクリーンショットを保存できないため、撮影しません。",
  "chrome.screenshots.hintNeedPermission":
    "ペアリング済みブラウザではスクリーンショットがオンですが、Chromeはこのブラウザに撮影を許可していません。",
  "chrome.screenshots.hintDefault":
    "この設定は、このgatewayとペアリングしたすべてのブラウザで共有されます。Chromeはブラウザごとに撮影の許可を求めます。",
  "chrome.screenshots.allowOk":
    "このブラウザはページのスクリーンショットを撮影するようになりました。",
  "chrome.screenshots.allowDenied":
    "Chromeはこのブラウザでのスクリーンショットを許可しませんでした。",
  "chrome.screenshots.toggleDenied":
    "Chromeがこのブラウザでのスクリーンショットを許可しなかったため、オンにしていません。",
  "chrome.screenshots.couldNotChange": "スクリーンショットの設定を変更できませんでした: {error}",
  "chrome.screenshots.enabledOk":
    "ペアリング済みのすべてのブラウザで、取り込んだ各ページのスクリーンショットを保存するようになりました。",
  "chrome.screenshots.disabledOk":
    "ペアリング済みブラウザはページのスクリーンショットを保存しなくなりました。保存済みのものはページに残ります。",
  "chrome.find.brandSub": "パーソナルインデックス",
  "chrome.find.inputAria": "Omnesisで検索",
  "chrome.find.inputPlaceholder": "何を探していますか？",
  "chrome.find.searchAria": "検索",
  "chrome.find.agentSearchAria": "エージェントモードで検索",
  "chrome.find.opening": "検索画面を開いています…",
  "chrome.find.openSettings": "設定を開く",
  "chrome.find.agentAuto": "エージェントモードが自動で有効になりました",
  "chrome.find.agentRequested": "エージェントモードが有効です",
  "chrome.find.resultsAria": "検索結果",
  "chrome.find.footerHint": "↑ ↓で選択 · Enterで開く · Ctrl / ⌘ + Enterで新しく開く。",
  "chrome.find.couldNotOpenResult": "この結果を開けませんでした",
  "chrome.find.unavailableGateway": "このgatewayでは検索を利用できません。",
  "chrome.find.unavailable": "検索を利用できません。gatewayの接続と実験モードを確認してください。",
  "chrome.find.activityPrefix": "Omnesis · {activity}",
  "chrome.find.searching": "Omnesisを検索中…",
  "chrome.find.interrupted":
    "検索が中断されました。結果は保持されています。続けるにはもう一度検索してください。",
  "chrome.find.emptyPrompt": "覚えているものを探しましょう。",
  "chrome.find.notSavedPressEnter":
    "この検索はブラウザに保存されていません。Enterを押してもう一度検索してください。",
  "chrome.find.pressEnter": "Enterを押して検索。",
  "chrome.find.noResults": "ブラウザのリンクは見つかりませんでした。別の検索語を試してください。",
  "chrome.find.resultsSummary": {
    other: "{count}件 · ↑ ↓で選択 · Enterで開く",
  },
  "chrome.find.openTabBadge": "開いているタブ",
  "chrome.find.fromEvidence": "出典: {titles}",
  "chrome.find.gatewayUnavailable": "gatewayを利用できません",
  "chrome.find.searchFailed": "検索に失敗",
  "chrome.find.searchFailedRetry": "検索に失敗しました。もう一度お試しください。",
  "chrome.notes.opening": "メモを開いています…",
  "chrome.notes.newNoteBtn": "新しいメモ",
  "chrome.notes.editSavedLabel": "保存したメモを編集",
  "chrome.notes.originalAttachedHint": "元のページと選択した箇所は添付されたままです。",
  "chrome.notes.saveChanges": "変更を保存",
  "chrome.notes.discardChanges": "変更を破棄",
  "chrome.notes.editsKeptHint": "Ctrl / ⌘ + Enterで保存。編集内容はこのブラウザに保持されます。",
  "chrome.notes.selectedPassage": "選択した箇所",
  "chrome.notes.yourNote": "メモ",
  "chrome.notes.notePlaceholder": "何を覚えておきたいですか？",
  "chrome.notes.saveToOmnesis": "Omnesisに保存",
  "chrome.notes.discardDraft": "下書きを破棄",
  "chrome.notes.draftsKeptHint": "Ctrl / ⌘ + Enterで保存。下書きはこのブラウザに保持されます。",
  "chrome.notes.unsupported":
    "このgatewayでは「Omnesisに伝える」を利用できません。下書きは保持されます。",
  "chrome.notes.disabled":
    "「Omnesisに伝える」を利用できません。gatewayの接続と実験モードを確認してください。下書きは保持されます。",
  "chrome.notes.pendingSync": {
    other: "{count}件のメモが同期待ちです。このブラウザに安全に保持されています。",
  },
  "chrome.notes.saved": "Omnesisに保存しました。",
  "chrome.notes.writePrompt": "このページについてメモを書いてください。",
  "chrome.notes.editUnsent": "未送信のメモを編集: {title}",
  "chrome.notes.reopenFailed": "未送信のメモを開き直せませんでした。",
  "chrome.notes.extensionUnavailable":
    "拡張機能を利用できません。続けるにはこのパネルを開き直してください。",
  "chrome.notes.charsOver": "上限を{count}文字超えています。メモか引用を短くしてください。",
  "chrome.notes.charsLeft": "残り{count}文字（ページと引用を含む）",
  "chrome.notes.draftNotSaved":
    "下書きを保存できませんでした。このパネルを開いたまま、もう一度お試しください。",
  "chrome.notes.draftDiscarded":
    "下書きを破棄しました。新しいメモはショートカット、ページのメニュー、ポップアップから始められます。",
  "chrome.notes.draftNotDiscarded": "下書きは破棄されていません。",
  "chrome.notes.notSavedDraftKept": "メモは保存されませんでした。下書きは保持されています。",
  "chrome.notes.notSentDraftKept": "メモは送信されませんでした。下書きは保持されています。",
  "chrome.notes.savedOnPage": "このページの保存済みメモ",
  "chrome.notes.editKeptRetry": "編集内容は保持されています。もう一度お試しください。",
  "chrome.notes.savedUnavailable": "保存済みメモを利用できません。編集内容は保持されています。",
  "chrome.notes.editBrowserSaveFailed":
    "このブラウザに編集内容を保存できませんでした。このパネルを開いたまま、もう一度お試しください。",
  "chrome.notes.changesSaved": "変更をOmnesisに保存しました。",
  "chrome.notes.editNotSent": "編集内容は送信されませんでした。もう一度お試しください。",
  "chrome.notes.newNoteConnectFailed":
    "新しいメモを開けませんでした。gatewayの接続を確認して、もう一度お試しください。",
  "chrome.notes.newNoteFailed": "新しいメモを開けませんでした。もう一度お試しください。",
  "chrome.notes.unpairCheckError":
    "未送信のメモを確認できませんでした。もう一度ペアリング解除をお試しください。",
  "chrome.notes.unpairConfirm":
    "ペアリングを解除すると、このブラウザの下書き、未保存の編集、未送信のメモが削除されます。保存したメモはOmnesisに残ります。解除しますか？",

  // The page a returned sign-in ends on
  "chrome.signIn.finishing": "サインインを完了しています…",
  "chrome.signIn.finishingDetail": "Omnesisがアカウントを接続しています。",
  "chrome.signIn.slow": "Omnesisに戻ってください",
  "chrome.signIn.slowDetail": "サインインを引き渡しました。結果はOmnesisのタブに表示されます。",
  "chrome.signIn.done": "サインインしました",
  "chrome.signIn.closeTab": "このタブは閉じてかまいません。",
  "chrome.signIn.refused": "サインインが拒否されました",
  "chrome.signIn.failed": "サインインを完了できませんでした",
  "chrome.signIn.retryDetail":
    "Omnesisのタブに戻って、もう一度お試しください。このタブは閉じてかまいません。",
  "chrome.signIn.over": "このサインインは終了しました",
};
