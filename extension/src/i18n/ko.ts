// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ExtensionCatalog } from "./en.js";

export const ko: ExtensionCatalog = {
  "safari.brandSub": "Safari 캡처",
  "safari.thisSite": "이 사이트",
  "safari.allSites": "모든 사이트",
  "safari.pauseHour": "1시간 일시중지",
  "safari.pauseOpen": "재개할 때까지 일시중지",
  "safari.resume": "캡처 재개",
  "safari.checking": "확인 중…",
  "safari.unpairedHeadline": "아직 연결되지 않음",
  "safari.unpairedDetail":
    "Omnesis 앱을 열고 gateway와 페어링하세요. 그러면 Safari에서 읽은 페이지가 색인에 저장됩니다.",
  "safari.queuedWaiting": {
    other: "페이지 {count}개가 전송을 기다리고 있습니다.",
  },
  "safari.lastSavedAt": "마지막 페이지 저장 시각: {time}.",
  "safari.waitingPolicyHeadline": "gateway를 기다리는 중",
  "safari.waitingPolicyDetail":
    "{gatewayHost}에서 캡처 설정을 보내기 전까지는 아무것도 캡처하지 않습니다.",
  "safari.pausedHeadline": "캡처 일시중지됨",
  "safari.pausedUntil": "{time}에 재개됩니다.",
  "safari.pausedIndefinite": "재개할 때까지 일시중지됩니다.",
  "safari.refusedHeadline": "Omnesis 앱을 여세요",
  "safari.refusedDetail":
    "gateway가 Safari의 연결을 거부했습니다. 앱을 열면 다시 연결되며, 이미 읽은 페이지는 이 기기에 보관됩니다.",
  "safari.unreachableHeadline": "gateway에 연결할 수 없음",
  "safari.unreachableDetail":
    "페이지는 이 기기에 보관되며 {gatewayHost}이(가) 다시 응답하면 전송됩니다.",
  "safari.siteExcludedHeadline": "이 사이트는 캡처하지 않습니다",
  "safari.connectedTo": "{gatewayHost}에 연결됨.",
  "safari.blockedHeadline": "아직 이 사이트에서 허용되지 않음",
  "safari.blockedDetail":
    "Safari 페이지 메뉴에서 이 웹사이트에 Omnesis를 허용한 후 페이지를 새로고침하세요. 그전까지는 이곳의 내용을 읽지 않습니다.",
  "safari.pageExcludedHeadline": "이 페이지는 캡처하지 않습니다",
  "safari.sensitiveFieldDetail": "비밀번호, 코드, 카드 입력란이 있는 페이지는 읽지 않습니다.",
  "safari.capturingHeadline": "읽은 페이지를 저장 중",
  "safari.includeSite": "이 사이트 다시 캡처",
  "safari.excludeSite": "이 사이트는 캡처하지 않기",
  "safari.appNoAnswer": "Omnesis 앱이 응답하지 않았습니다.",
  "chrome.brandSub": "브라우저 캡처",
  "chrome.tellOmnesis": "Omnesis에 알리기",
  "chrome.tellOmnesisShortcutMissing":
    "Omnesis에 알리기 · chrome://extensions/shortcuts에서 단축키를 지정하세요",
  "chrome.tellOmnesisShortcut": "Omnesis에 알리기 · {shortcut}",
  "chrome.yes": "예",
  "chrome.no": "아니요",
  "chrome.checking": "확인 중…",
  "chrome.sourceFallback": "소스",
  "chrome.pageFallback": "페이지",
  "chrome.noteFallback": "메모",
  "chrome.tryAgain": "다시 시도",
  "chrome.workerUnavailable": "백그라운드 worker를 사용할 수 없음",
  "chrome.workerShortUnavailable": "worker 사용 불가",
  "chrome.badge.notPaired": "Omnesis — 페어링 안 됨",
  "chrome.badge.rejected":
    "Omnesis — gateway가 페이지를 거부했습니다{reason}. 다시 페어링하여 해결하세요.",
  "chrome.badge.badScope":
    "Omnesis — 페어링 범위가 오래되었거나 예상과 다릅니다. write:web만 사용하도록 다시 페어링하세요",
  "chrome.badge.missingHost":
    "Omnesis — HTTPS 페이지 접근 권한이 없습니다. 페어링 설정을 열어 허용하세요",
  "chrome.badge.handoffDelayed":
    "Omnesis — 캡처 전달이 지연됨. 페이지가 열려 있는 동안 다시 시도합니다",
  "chrome.badge.serverPaused": "Omnesis — Omnesis에서 이 브라우저의 수집이 일시중지됨",
  "chrome.badge.serverRemoved":
    "Omnesis — Omnesis에서 브라우저 소스가 제거됨. 재개하려면 다시 페어링하세요",
  "chrome.badge.retry": "Omnesis — 업로드를 다시 시도하기 위해 보관 중: {reason}",
  "chrome.badge.paused": "Omnesis — 캡처 일시중지됨",
  "chrome.badge.unreachable": "Omnesis — gateway에 연결할 수 없음{queued}",
  "chrome.badge.unreachableQueued": "; {count}개 대기",
  "chrome.badge.degraded": "Omnesis — gateway 확인 결과가 불확실함{reason}",
  "chrome.badge.waitingPolicy":
    "Omnesis — gateway의 캡처 설정을 기다리는 중. 아직 아무것도 캡처하지 않습니다",
  "chrome.badge.queueCorruption": "Omnesis — 손상된 대기 업로드를 버렸습니다. 새 캡처는 계속됩니다",
  "chrome.badge.queueOverflow":
    "Omnesis — 로컬 업로드 한도에 도달하여 오래된 대기 데이터를 버렸습니다",
  "chrome.badge.failure": "Omnesis — 업로드를 버렸습니다: {reason}",
  "chrome.badge.queued": {
    other: "Omnesis — 업로드 {count}개 대기 중",
  },
  "chrome.badge.ready": "Omnesis — 캡처 준비 완료",
  "chrome.warn.gatewayVersion":
    "이 gateway({gatewayVersion})는 이 확장 프로그램의 캡처 요구 사항({floor})보다 낮은 버전입니다. gateway를 업데이트하세요.",
  "chrome.warn.rejected":
    "gateway가 페이지를 거부하고 있습니다: {reason}. 이 브라우저를 다시 페어링하여 token을 갱신하세요.",
  "chrome.warn.missingWriteScope": "token에 필요한 쓰기 범위가 없습니다",
  "chrome.warn.badScope":
    "이 브라우저의 페어링 범위가 write:web 전용이 아니라 오래되었거나 예상과 다릅니다. 다시 페어링하여 해결하세요.",
  "chrome.warn.missingHost":
    "Chrome이 Omnesis의 HTTPS 페이지 확인을 허용하지 않습니다. 페어링 설정을 열어 HTTPS 페이지 접근을 허용하세요.",
  "chrome.warn.handoffDelayed":
    "캡처 전달이 지연되고 있습니다. Omnesis가 다시 시도 중이니 페이지를 열어 두세요.",
  "chrome.warn.serverPaused":
    "Omnesis에서 이 브라우저의 수집이 일시중지되었습니다. 계속하려면 거기서 브라우저 소스를 재개하세요.",
  "chrome.warn.serverRemoved":
    "브라우저 소스가 제거되어 Omnesis가 이 브라우저의 수집을 중지했습니다. 재개하려면 이 브라우저를 다시 페어링하세요.",
  "chrome.warn.retryDoc":
    "페이지 업로드 실패: {reason}. 업로드는 보관되며 자동으로 다시 시도합니다.",
  "chrome.warn.retryVisit":
    "방문 분석 업로드 실패: {reason}. 업로드는 보관되며 자동으로 다시 시도합니다.",
  "chrome.warn.unreachable":
    "지금은 gateway에 연결할 수 없습니다. 캡처는 대기열에 저장되며 연결이 복구되면 동기화됩니다.",
  "chrome.warn.degraded":
    "gateway가 응답했지만 상태 확인 결과가 불확실합니다{reason}. Omnesis가 자동으로 다시 확인합니다.",
  "chrome.warn.waitingPolicy":
    "아직 gateway에서 캡처 설정을 불러오지 못했습니다. 불러오기 전까지는 아무것도 캡처하지 않으며, Omnesis가 계속 시도합니다.",
  "chrome.warn.queueCorruptionUnknown":
    "저장된 대기 업로드가 손상되어 초기화해야 했습니다. 새 페이지는 계속 동기화됩니다.",
  "chrome.warn.queueCorruptionCount": {
    other: "손상된 대기 업로드 {count}개를 버렸습니다. 새 페이지는 계속 동기화됩니다.",
  },
  "chrome.warn.queueOverflow":
    "로컬 업로드 한도에 도달했습니다. 버린 항목: {docs}, {visits}. 새 캡처는 계속됩니다.",
  "chrome.warn.queueOverflowDocs": {
    other: "페이지 업로드 {count}개",
  },
  "chrome.warn.queueOverflowVisits": {
    other: "방문 분석 업로드 {count}개",
  },
  "chrome.warn.failureDoc": {
    other: "페이지 업로드 {count}개를 버렸습니다: {reason}.",
  },
  "chrome.warn.failureVisit": {
    other: "방문 분석 업로드 {count}개를 버렸습니다: {reason}.",
  },
  "chrome.page.excl.excluded-domain": "제외됨 — 제외 목록에 있는 사이트",
  "chrome.page.excl.owned-domain": "다른 소스에서 처리",
  "chrome.page.excl.built-in-domain": "메일, 메신저 또는 비밀번호 사이트",
  "chrome.page.excl.skipped-path": "로그인, 결제 또는 자격 증명 페이지",
  "chrome.page.excl.sensitive-field": "이 페이지에 비밀번호, 코드, 카드 입력란이 있음",
  "chrome.page.excl.gateway-host": "Omnesis gateway입니다",
  "chrome.page.excl.removed-page": "색인에서 삭제됨",
  "chrome.page.excl.invalid-url": "대상 아님",
  "chrome.page.excl.paused": "캡처 일시중지됨",
  "chrome.page.excl.no-policy": "캡처 설정 대기 중",
  "chrome.page.excl.unpaired": "페어링 안 됨",
  "chrome.page.excl.fallback": "캡처 설정에 따라 제외됨",
  "chrome.page.accessMissing": "접근 권한 없음",
  "chrome.page.checkFailed": "확인 실패",
  "chrome.page.unavailable": "사용 불가",
  "chrome.page.ineligible": "대상 아님",
  "chrome.page.watching": "연결됨(5초 체류)",
  "chrome.page.checking": "대상 여부 확인 중",
  "chrome.page.handoffDelayed": "전달 지연 — 다시 시도 중",
  "chrome.page.notAttached": "감시 안 함 — 새로고침하세요",
  "chrome.page.notAttachedWarn":
    "Omnesis가 이미 열려 있던 이 페이지를 감시하지 않고 있습니다. 캡처를 연결하려면 페이지를 새로고침하세요.",
  "chrome.popup.connectIntro":
    "읽은 페이지를 비공개 색인에 저장하세요. 페어링 코드나 Omnesis 계정으로 연결합니다.",
  "chrome.popup.ackWarning": "지난 손실 알림 닫기",
  "chrome.popup.connectBrowser": "브라우저 연결",
  "chrome.popup.settings": "설정",
  "chrome.popup.reviewConnection": "연결 검토",
  "chrome.popup.labelGateway": "Gateway",
  "chrome.popup.labelPending": "대기 중인 업로드",
  "chrome.popup.labelCurrentPage": "현재 페이지",
  "chrome.popup.labelLastSync": "마지막 동기화 페이지",
  "chrome.popup.connectionDetails": "연결 세부 정보",
  "chrome.popup.labelChecked": "Gateway 확인",
  "chrome.popup.labelPaired": "페어링",
  "chrome.popup.labelScope": "페이지 색인 가능",
  "chrome.popup.excludeHint":
    "제외 도메인과 일시중지는 이 gateway에 페어링된 모든 브라우저에 공유됩니다.",
  "chrome.popup.screenshotsLabel": "각 페이지의 스크린샷 저장",
  "chrome.popup.screenshotsHint":
    "페이지에서 보이는 부분을 저장하며, 페어링된 모든 브라우저에 공유됩니다. 스크린샷은 텍스트처럼 가려지지 않으며, 해당 페이지와 함께 삭제됩니다.",
  "chrome.popup.screenshotsNotAllowed":
    "Chrome이 아직 이 브라우저의 스크린샷 촬영을 허용하지 않았습니다.",
  "chrome.popup.allowScreenshots": "스크린샷 허용",
  "chrome.popup.recentSummary": "최근 동기화한 페이지",
  "chrome.popup.justNow": "방금 전",
  "chrome.popup.minutesAgo": "{count}분 전",
  "chrome.popup.hoursAgo": "{count}시간 전",
  "chrome.popup.daysAgo": "{count}일 전",
  "chrome.popup.resumesInMin": "{min}m 후 재개",
  "chrome.popup.resumesInHr": "{hr}h{minPart} 후 재개",
  "chrome.popup.controlFailedWarn":
    "캡처 제어가 확장 프로그램의 백그라운드 worker에 전달되지 않았습니다. 확장 프로그램을 새로고침한 후 다시 시도하세요.",
  "chrome.popup.stateControlFailed": "제어 실패",
  "chrome.popup.checkFailedWarn":
    "확장 프로그램의 백그라운드 확인에 실패했습니다. chrome://extensions에서 이 확장 프로그램을 새로고침하세요.",
  "chrome.popup.stateCheckFailed": "확인 실패",
  "chrome.popup.pausedAll": "페어링된 모든 브라우저에서 캡처 일시중지됨",
  "chrome.popup.pausedAllUntil": "페어링된 모든 브라우저에서 캡처 일시중지됨 — {resumesIn}",
  "chrome.popup.resumeCapturing": "캡처 재개",
  "chrome.popup.pauseAllLabel": "페어링된 모든 브라우저에서 캡처 일시중지",
  "chrome.popup.pause1h": "1시간",
  "chrome.popup.pause1d": "1일",
  "chrome.popup.pauseIndef": "재개할 때까지",
  "chrome.popup.stateNotCapturing": "캡처 안 함",
  "chrome.popup.hostExcluded": "{host}은(는) 제외되었습니다.",
  "chrome.popup.excludeHost": "{host} 제외",
  "chrome.popup.excludeFailed": "{host}을(를) 제외할 수 없습니다: {error}",
  "chrome.popup.viaRelay": "Omnesis relay를 통해 연결",
  "chrome.popup.stateUnpaired": "페어링 안 됨",
  "chrome.popup.statePaused": "일시중지됨",
  "chrome.popup.stateNotSyncing": "동기화 안 함",
  "chrome.popup.stateSyncing": "동기화 중",
  "chrome.popup.stateReady": "준비됨",
  "chrome.options.docTitle": "Omnesis — 브라우저 설정",
  "chrome.options.titlePaired": "브라우저 설정",
  "chrome.options.titleSetup": "브라우저 캡처 설정",
  "chrome.options.titleConnect": "Omnesis에 연결",
  "chrome.options.descPaired": "이 브라우저의 연결 및 캡처 설정을 관리합니다.",
  "chrome.options.descSetup":
    "프로필 이름을 정하고 이 브라우저가 캡처할 수 있는 내용을 확인하세요.",
  "chrome.options.descConnect":
    "gateway의 설정 → 기기에서 브라우저 확장 프로그램 페어링 코드를 만드세요.",
  "chrome.options.tailscaleTitle": "Tailscale을 사용하시나요?",
  "chrome.options.tailscaleP1":
    "Tailscale 주소로 보입니다. 비공개 gateway라면 이 컴퓨터에 Tailscale을 설치하거나 열고 gateway와 같은 Tailscale 네트워크에 연결한 다음, 같은 페어링 코드로 다시 시도하세요.",
  "chrome.options.tailscaleInstall": "Tailscale 설치",
  "chrome.options.tailscaleP2":
    "그래도 실패하면 gateway가 온라인인지, Chrome이 HTTPS 인증서를 신뢰하는지 확인하세요.",
  "chrome.options.connectedToPrefix": "연결 대상: ",
  "chrome.options.captureOnly": "브라우저 캡처 전용",
  "chrome.options.captureScopePrefix": "캡처 범위: ",
  "chrome.options.chromeNotWatching": "Chrome이 Omnesis의 HTTPS 페이지 감시를 허용하지 않습니다.",
  "chrome.options.grantHttps": "HTTPS 페이지 접근 허용",
  "chrome.options.unpair": "페어링 해제",
  "chrome.options.connectManualAria": "페어링 코드로 연결",
  "chrome.options.wherePairingCode": "페어링 코드를 받는 곳",
  "chrome.options.wherePairingCodePrefix": "gateway 포털에서 만들거나 다음을 실행하세요: ",
  "chrome.options.gatewayUrlLabel": "Gateway URL",
  "chrome.options.gatewayUrlHint":
    "브라우저가 신뢰하는 HTTPS 호스트 이름을 사용하세요. IP 주소와 신뢰할 수 없는 인증서는 지원하지 않습니다.",
  "chrome.options.pairingCodeLabel": "페어링 코드",
  "chrome.options.pairingCodePlaceholder": "10자리 코드",
  "chrome.options.continue": "계속",
  "chrome.options.connectAccountAria": "Omnesis 계정으로 연결",
  "chrome.options.haveAccount": "Omnesis 계정이 있으신가요?",
  "chrome.options.accountHint": "계정은 초대 전용입니다. Google 또는 passkey로 로그인하세요.",
  "chrome.options.signIn": "Omnesis에 로그인",
  "chrome.options.chooseGateway": "gateway 선택",
  "chrome.options.verifyDevicePrompt":
    "이미 사용 중인 기기에서 Omnesis를 열고 코드가 일치할 때만 이 브라우저를 승인하세요:",
  "chrome.options.waitingApproval": "승인을 기다리는 중…",
  "chrome.options.codesMatch": "코드 일치 — 계속",
  "chrome.options.cancelSignIn": "로그인 취소",
  "chrome.options.keepTabOpen": "설정이 끝날 때까지 이 탭을 열어 두세요.",
  "chrome.options.profileNameTitle": "이 Chrome 프로필의 이름",
  "chrome.options.profileLabelInput": "프로필 이름",
  "chrome.options.profilePlaceholder": "업무용 Chrome",
  "chrome.options.profileHint":
    "이 Chrome 프로필에서 캡처한 페이지 옆에 표시됩니다. 예: 업무용 Chrome, 개인용 Chrome.",
  "chrome.options.profileMissing":
    "Omnesis가 각 페이지를 캡처한 Chrome 프로필을 알 수 있도록 이름을 추가하세요.",
  "chrome.options.saveProfileName": "프로필 이름 저장",
  "chrome.options.disclosureTitle": "브라우저 캡처",
  "chrome.options.disclosureP1":
    "Omnesis는 읽는 HTTPS 페이지의 읽을 수 있는 콘텐츠, URL, 제목과 함께 방문 시각, 집중 체류 시간, 이 Chrome 프로필의 이름을 캡처합니다. 로그인한 페이지도 포함될 수 있습니다. 캡처한 내용은 선택한 gateway로만 전송됩니다.",
  "chrome.options.disclosureP2":
    "페이지 스크린샷은 설정에서 켜지 않으면 꺼져 있습니다. 켜면 캡처한 각 페이지에서 보이는 부분을 가리지 않고 저장합니다.",
  "chrome.options.disclosureP3Prefix":
    "시크릿 창, 로그인 페이지, 제외한 사이트는 캡처하지 않습니다. 언제든지 캡처를 일시중지하거나 사이트를 제외하거나 페어링을 해제할 수 있습니다.",
  "chrome.options.privacyPolicy": "개인정보처리방침",
  "chrome.options.storageSummary": "저장 및 개인정보",
  "chrome.options.storageBody":
    "페이지에 5초 이상 머무르면 캡처가 시작됩니다. 캡처한 내용은 크기가 제한된 로컬 재시도 대기열에 보관됩니다. gateway 자격 증명, 고정 브라우저 기기 ID, 대기열, 최근 전송 상태는 이 Chrome 프로필에 로컬로 저장됩니다. 페이지 스크린샷을 비롯한 캡처 설정은 gateway에 저장되며 페어링된 브라우저에 공유됩니다.",
  "chrome.options.captureConsent": "내용을 이해했으며 브라우저 캡처를 시작합니다.",
  "chrome.options.startCapturing": "캡처 시작",
  "chrome.options.back": "뒤로",
  "chrome.options.unpairedAccessWarn":
    "Chrome 페이지 접근 권한은 아직 허용되어 있지만, 페어링이 해제된 동안에는 캡처하지 않습니다.",
  "chrome.options.removeHttpsAccess": "HTTPS 페이지 접근 제거",
  "chrome.options.excludedSitesTitle": "제외한 사이트",
  "chrome.options.excludedSitesDesc":
    "이 사이트들은 캡처하지 않습니다. 하위 도메인도 포함되며, 제외는 이 gateway에 연결된 모든 브라우저에 적용됩니다.",
  "chrome.options.addDomainLabel": "도메인 추가",
  "chrome.options.exclusionPurge": "이 도메인에서 이미 캡처한 페이지도 삭제",
  "chrome.options.excludeDomainBtn": "도메인 제외",
  "chrome.options.exclusionsEmpty": "아직 제외한 도메인이 없습니다.",
  "chrome.options.exclusionsUnpaired":
    "페어링된 브라우저에 공유되는 제외 목록을 관리하려면 이 브라우저를 페어링하세요.",
  "chrome.options.exclusionsLoading": "아직 gateway에서 캡처 설정을 불러오지 못했습니다.",
  "chrome.options.screenshotsTitle": "페이지 스크린샷",
  "chrome.options.screenshotsDesc":
    "켜면 gateway에 페어링된 모든 브라우저가 캡처하는 각 페이지의 보이는 부분도 스크린샷으로 저장하며, Omnesis는 이를 페이지 미리보기로 표시합니다. 스크린샷은 캡처한 텍스트처럼 가려지지 않으므로 화면에 보이는 내용이 그대로 이미지에 담깁니다. 스크린샷은 해당 페이지와 함께 삭제됩니다. 직접 켜지 않으면 꺼져 있습니다. Chrome은 모든 사이트 접근 권한이 있어야 확장 프로그램의 스크린샷 촬영을 허용하므로, 이 기능을 켜면 이 브라우저에서 Chrome에 해당 권한을 요청합니다. 다른 페어링된 브라우저도 각각 여기에서 한 번씩 요청합니다.",
  "chrome.options.allowScreenshotsBrowser": "이 브라우저에서 스크린샷 허용",
  "chrome.options.setupGateway": "Gateway: {url}",
  "chrome.options.accountConsentError": "캡처 안내를 읽고 브라우저 캡처를 시작할지 확인하세요.",
  "chrome.options.signInFailed": "로그인 실패: {error}",
  "chrome.options.connectingGateway": "{name}에 연결 중…",
  "chrome.options.approveBrowserInfo": "이미 사용 중인 기기에서 이 브라우저를 승인하세요.",
  "chrome.options.approvedConfirmCode":
    "승인되었습니다. 다른 기기에서 비교한 코드가 이 코드인지 확인하세요.",
  "chrome.options.confirmCodesMatched": "연결을 마치려면 코드가 일치했는지 확인하세요.",
  "chrome.options.signInWindowInfo": "Omnesis 창에서 Google 또는 passkey로 로그인하세요.",
  "chrome.options.noGatewaysError":
    "이 계정에는 gateway가 없습니다. gateway를 이 Omnesis 계정에 연결한 후 다시 시도하세요.",
  "chrome.options.gatewayOnline": "온라인",
  "chrome.options.gatewayOffline": "오프라인",
  "chrome.options.chooseGatewayInfo": "이 브라우저를 연결할 gateway를 선택하세요.",
  "chrome.options.chooseCaptureSettings": "연결을 마치려면 캡처 설정을 선택하세요.",
  "chrome.options.couldNotContinue": "계속할 수 없습니다: {error}",
  "chrome.options.enterPairingCode": "gateway의 페어링 코드를 입력하세요.",
  "chrome.options.enterProfileName": "이 Chrome 프로필의 이름을 입력하세요.",
  "chrome.options.profileNameTooLong": "Chrome 프로필 이름이 너무 깁니다.",
  "chrome.options.startingCapture": "브라우저 캡처 시작 중…",
  "chrome.options.pairedGrantBelow": "{warning}. 아래에서 HTTPS 페이지 접근을 허용하세요.",
  "chrome.options.pairedDone": "페어링되었습니다. 이 페이지를 닫아도 됩니다.",
  "chrome.pairing.wrongKind":
    "이 코드는 다른 종류의 기기용입니다. Omnesis에서 소스를 열고 Web Pages를 추가해 이 브라우저용 코드를 받은 후 여기에 입력하세요.",
  "chrome.options.couldNotStartCapture": "캡처를 시작할 수 없습니다: {error}",
  "chrome.options.setupCancelled": "연결 설정이 취소되었습니다. 연결 방법을 다시 선택하세요.",
  "chrome.options.couldNotLoadConnection": "연결 설정을 불러올 수 없습니다: {error}",
  "chrome.options.profileSaved": "Chrome 프로필 이름이 저장되었습니다.",
  "chrome.options.couldNotSaveProfile": "프로필 이름을 저장할 수 없습니다: {error}",
  "chrome.options.unpairPermWarn":
    "페어링은 해제했지만 Chrome이 페이지 접근 권한을 제거하지 못했습니다: {warning}. 확장 프로그램의 사이트 접근 설정에서 제거하세요.",
  "chrome.options.unpairedOk":
    "페어링이 해제되었습니다. 다시 페어링할 때까지 확장 프로그램은 전송을 중지합니다.",
  "chrome.options.unpairFailed": "페어링 해제 실패: {error}",
  "chrome.options.revokePermWarn":
    "Chrome이 페이지 접근 권한을 제거하지 못했습니다: {warning}. 확장 프로그램의 사이트 접근 설정에서 제거하세요.",
  "chrome.options.httpsRemoved": "HTTPS 페이지 접근 권한을 제거했습니다.",
  "chrome.options.couldNotRemoveAccess": "페이지 접근 권한을 제거할 수 없습니다: {error}",
  "chrome.options.httpsGranted":
    "HTTPS 페이지 접근이 허용되었습니다. 이미 열려 있는 페이지는 새로고침해야 감시가 시작됩니다.",
  "chrome.options.couldNotGrantAccess": "페이지 접근 권한을 허용할 수 없습니다: {error}",
  "chrome.options.removeBtn": "제거",
  "chrome.options.couldNotUpdateExclusions": "제외 목록을 업데이트할 수 없습니다: {error}",
  "chrome.options.domainNoLongerExcluded":
    "{domain}은(는) 더 이상 페어링된 브라우저에서 제외되지 않습니다.",
  "chrome.options.invalidDomain": '"{value}"은(는) 올바른 도메인이 아닙니다.',
  "chrome.options.domainExcludedPurged": {
    other:
      "{domain}을(를) 페어링된 모든 브라우저에서 제외했고, 캡처한 페이지 {count}개를 삭제했습니다.",
  },
  "chrome.options.domainExcluded": "{domain}을(를) 페어링된 모든 브라우저에서 제외했습니다.",
  "chrome.options.signInCancelled": "로그인이 취소되었습니다. 로그인 창이 열려 있으면 닫으세요.",
  "chrome.options.couldNotLoadSettings":
    "확장 프로그램 설정을 불러올 수 없습니다: {error}. 확장 프로그램과 이 페이지를 새로고침한 후 다시 시도하세요.",
  "chrome.actions.couldNotSavePairing": "확장 프로그램이 페어링을 저장하지 못했습니다",
  "chrome.actions.couldNotSaveProfile": "확장 프로그램이 프로필 이름을 저장하지 못했습니다",
  "chrome.actions.couldNotActivateCapture": "확장 프로그램이 페이지 캡처를 활성화하지 못했습니다",
  "chrome.screenshots.hintUnpaired":
    "페어링된 브라우저의 이 설정을 변경하려면 이 브라우저를 페어링하세요.",
  "chrome.screenshots.hintUnsupported": "페이지 스크린샷을 켜려면 gateway를 업데이트해야 합니다.",
  "chrome.screenshots.hintUnavailable":
    "지금은 gateway가 스크린샷을 저장할 수 없어 촬영하지 않습니다.",
  "chrome.screenshots.hintNeedPermission":
    "페어링된 브라우저의 스크린샷은 켜져 있지만, Chrome이 이 브라우저의 촬영을 허용하지 않았습니다.",
  "chrome.screenshots.hintDefault":
    "이 설정은 이 gateway에 페어링된 모든 브라우저에 공유됩니다. Chrome은 브라우저마다 스크린샷 권한을 요청합니다.",
  "chrome.screenshots.allowOk": "이제 이 브라우저에서 페이지 스크린샷을 촬영합니다.",
  "chrome.screenshots.allowDenied": "Chrome이 이 브라우저의 스크린샷을 허용하지 않았습니다.",
  "chrome.screenshots.toggleDenied":
    "Chrome이 이 브라우저의 스크린샷을 허용하지 않아 켜지지 않았습니다.",
  "chrome.screenshots.couldNotChange": "스크린샷 설정을 변경할 수 없습니다: {error}",
  "chrome.screenshots.enabledOk":
    "이제 페어링된 모든 브라우저가 캡처하는 각 페이지의 스크린샷을 저장합니다.",
  "chrome.screenshots.disabledOk":
    "페어링된 브라우저는 더 이상 페이지 스크린샷을 저장하지 않습니다. 저장된 것은 페이지와 함께 유지됩니다.",
  "chrome.find.brandSub": "개인 색인",
  "chrome.find.inputAria": "Omnesis에서 찾기",
  "chrome.find.inputPlaceholder": "무엇을 찾으시나요?",
  "chrome.find.searchAria": "검색",
  "chrome.find.agentSearchAria": "에이전트 모드로 검색",
  "chrome.find.opening": "찾기 여는 중…",
  "chrome.find.openSettings": "설정 열기",
  "chrome.find.agentAuto": "에이전트 모드가 자동으로 켜짐",
  "chrome.find.agentRequested": "에이전트 모드 켜짐",
  "chrome.find.resultsAria": "검색 결과",
  "chrome.find.footerHint": "↑ ↓ 선택 · Enter 열기 · Ctrl / ⌘ + Enter 새 사본.",
  "chrome.find.couldNotOpenResult": "이 결과를 열 수 없습니다",
  "chrome.find.unavailableGateway": "이 gateway에서는 찾기를 사용할 수 없습니다.",
  "chrome.find.unavailable": "찾기를 사용할 수 없습니다. gateway 연결과 실험 모드를 확인하세요.",
  "chrome.find.activityPrefix": "Omnesis · {activity}",
  "chrome.find.searching": "Omnesis에서 검색 중…",
  "chrome.find.interrupted": "검색이 중단되었습니다. 결과는 유지되며, 계속하려면 다시 검색하세요.",
  "chrome.find.emptyPrompt": "기억나는 것을 찾아보세요.",
  "chrome.find.notSavedPressEnter":
    "이 검색은 더 이상 브라우저에 저장되어 있지 않습니다. 다시 검색하려면 Enter를 누르세요.",
  "chrome.find.pressEnter": "Enter를 눌러 검색하세요.",
  "chrome.find.noResults": "브라우저 링크를 찾을 수 없습니다. 다른 검색어를 입력해 보세요.",
  "chrome.find.resultsSummary": {
    other: "결과 {count}개 · ↑ ↓ 선택 · Enter 열기",
  },
  "chrome.find.openTabBadge": "열린 탭",
  "chrome.find.fromEvidence": "출처: {titles}",
  "chrome.find.gatewayUnavailable": "Gateway를 사용할 수 없음",
  "chrome.find.searchFailed": "검색 실패",
  "chrome.find.searchFailedRetry": "검색에 실패했습니다. 다시 시도하세요.",
  "chrome.notes.opening": "메모 여는 중…",
  "chrome.notes.newNoteBtn": "새 메모",
  "chrome.notes.editSavedLabel": "저장된 메모 편집",
  "chrome.notes.originalAttachedHint": "원본 페이지와 선택한 구절은 계속 첨부됩니다.",
  "chrome.notes.saveChanges": "변경 사항 저장",
  "chrome.notes.discardChanges": "변경 사항 버리기",
  "chrome.notes.editsKeptHint":
    "Ctrl / ⌘ + Enter로 저장합니다. 편집 내용은 이 브라우저에 보관됩니다.",
  "chrome.notes.selectedPassage": "선택한 구절",
  "chrome.notes.yourNote": "내 메모",
  "chrome.notes.notePlaceholder": "무엇을 기억하고 싶으신가요?",
  "chrome.notes.saveToOmnesis": "Omnesis에 저장",
  "chrome.notes.discardDraft": "초안 버리기",
  "chrome.notes.draftsKeptHint": "Ctrl / ⌘ + Enter로 저장합니다. 초안은 이 브라우저에 보관됩니다.",
  "chrome.notes.unsupported":
    "이 gateway에서는 Omnesis에 알리기를 사용할 수 없습니다. 초안은 보관됩니다.",
  "chrome.notes.disabled":
    "Omnesis에 알리기를 사용할 수 없습니다. gateway 연결과 실험 모드를 확인하세요. 초안은 보관됩니다.",
  "chrome.notes.pendingSync": {
    other: "메모 {count}개가 동기화를 기다리고 있습니다. 이 브라우저에 안전하게 보관됩니다.",
  },
  "chrome.notes.saved": "Omnesis에 저장했습니다.",
  "chrome.notes.writePrompt": "이 페이지에 대한 메모를 작성하세요.",
  "chrome.notes.editUnsent": "보내지 않은 메모 편집: {title}",
  "chrome.notes.reopenFailed": "보내지 않은 메모를 다시 열 수 없습니다.",
  "chrome.notes.extensionUnavailable":
    "확장 프로그램을 사용할 수 없습니다. 계속하려면 이 패널을 다시 여세요.",
  "chrome.notes.charsOver": "제한을 {count}자 초과했습니다. 메모나 인용문을 줄이세요.",
  "chrome.notes.charsLeft": "페이지와 인용문 포함 {count}자 남음",
  "chrome.notes.draftNotSaved": "초안을 저장할 수 없습니다. 이 패널을 열어 둔 채 다시 시도하세요.",
  "chrome.notes.draftDiscarded":
    "초안을 버렸습니다. 새 메모는 단축키, 페이지 메뉴 또는 팝업에서 시작하세요.",
  "chrome.notes.draftNotDiscarded": "초안을 버리지 않았습니다.",
  "chrome.notes.notSavedDraftKept": "메모를 저장하지 못했습니다. 초안은 보관됩니다.",
  "chrome.notes.notSentDraftKept": "메모를 보내지 못했습니다. 초안은 보관됩니다.",
  "chrome.notes.savedOnPage": "이 페이지의 저장된 메모",
  "chrome.notes.editKeptRetry": "편집 내용은 보관됩니다. 다시 시도하세요.",
  "chrome.notes.savedUnavailable": "저장된 메모를 사용할 수 없습니다. 편집 내용은 보관됩니다.",
  "chrome.notes.editBrowserSaveFailed":
    "편집 내용을 이 브라우저에 저장할 수 없습니다. 이 패널을 열어 둔 채 다시 시도하세요.",
  "chrome.notes.changesSaved": "변경 사항을 Omnesis에 저장했습니다.",
  "chrome.notes.editNotSent": "편집 내용을 보내지 못했습니다. 다시 시도하세요.",
  "chrome.notes.newNoteConnectFailed":
    "새 메모를 열 수 없습니다. gateway 연결을 확인한 후 다시 시도하세요.",
  "chrome.notes.newNoteFailed": "새 메모를 열 수 없습니다. 다시 시도하세요.",
  "chrome.notes.unpairCheckError":
    "보내지 않은 메모를 확인할 수 없습니다. 페어링 해제를 다시 시도하세요.",
  "chrome.notes.unpairConfirm":
    "페어링을 해제하면 이 브라우저의 초안, 저장하지 않은 편집 내용, 보내지 않은 메모가 삭제됩니다. 저장된 메모는 Omnesis에 남습니다. 페어링을 해제할까요?",

  // The page a returned sign-in ends on
  "chrome.signIn.finishing": "로그인을 마무리하는 중…",
  "chrome.signIn.finishingDetail": "Omnesis가 계정을 연결하고 있습니다.",
  "chrome.signIn.slow": "Omnesis로 돌아가세요",
  "chrome.signIn.slowDetail": "로그인을 전달했습니다. 결과는 Omnesis 탭에 표시됩니다.",
  "chrome.signIn.done": "로그인되었습니다",
  "chrome.signIn.closeTab": "이 탭을 닫아도 됩니다.",
  "chrome.signIn.refused": "로그인이 거부되었습니다",
  "chrome.signIn.failed": "로그인을 마치지 못했습니다",
  "chrome.signIn.retryDetail": "Omnesis 탭으로 돌아가 다시 시도하세요. 이 탭은 닫아도 됩니다.",
  "chrome.signIn.over": "이 로그인은 종료되었습니다",
};
