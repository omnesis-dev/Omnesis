// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ExtensionCatalog } from "./en.js";

export const ru: ExtensionCatalog = {
  "safari.brandSub": "Сбор из Safari",
  "safari.thisSite": "Этот сайт",
  "safari.allSites": "Все сайты",
  "safari.pauseHour": "Пауза на час",
  "safari.pauseOpen": "Пауза до возобновления",
  "safari.resume": "Возобновить сбор",
  "safari.checking": "Проверка…",
  "safari.unpairedHeadline": "Ещё не подключено",
  "safari.unpairedDetail":
    "Откройте приложение Omnesis и выполните сопряжение с gateway. После этого прочитанные в Safari страницы сохраняются в ваш индекс.",
  "safari.queuedWaiting": {
    one: "{count} страница ждёт отправки.",
    few: "{count} страницы ждут отправки.",
    many: "{count} страниц ждут отправки.",
    other: "{count} страницы ждут отправки.",
  },
  "safari.lastSavedAt": "Последняя страница сохранена в {time}.",
  "safari.waitingPolicyHeadline": "Ожидание gateway",
  "safari.waitingPolicyDetail":
    "Ничего не сохраняется, пока {gatewayHost} не пришлёт настройки сбора.",
  "safari.pausedHeadline": "Сбор приостановлен",
  "safari.pausedUntil": "Возобновится в {time}.",
  "safari.pausedIndefinite": "Приостановлено, пока вы не возобновите.",
  "safari.refusedHeadline": "Откройте приложение Omnesis",
  "safari.refusedDetail":
    "Gateway отклонил подключение Safari. Открытие приложения восстановит его; прочитанные страницы хранятся на этом устройстве.",
  "safari.unreachableHeadline": "Не удаётся связаться с gateway",
  "safari.unreachableDetail":
    "Страницы хранятся на этом устройстве и отправятся, когда {gatewayHost} снова ответит.",
  "safari.siteExcludedHeadline": "Этот сайт не сохраняется",
  "safari.connectedTo": "Подключено к {gatewayHost}.",
  "safari.blockedHeadline": "Для этого сайта ещё нет разрешения",
  "safari.blockedDetail":
    "Разрешите Omnesis для этого сайта в меню страницы Safari и перезагрузите страницу. До этого здесь ничего не читается.",
  "safari.pageExcludedHeadline": "Эта страница не сохраняется",
  "safari.sensitiveFieldDetail": "Страницы с полем пароля, кода или карты никогда не читаются.",
  "safari.capturingHeadline": "Прочитанные страницы сохраняются",
  "safari.includeSite": "Снова сохранять этот сайт",
  "safari.excludeSite": "Не сохранять этот сайт",
  "safari.appNoAnswer": "Приложение Omnesis не ответило.",
  "chrome.brandSub": "Сбор из браузера",
  "chrome.tellOmnesis": "Рассказать Omnesis",
  "chrome.tellOmnesisShortcutMissing":
    "Рассказать Omnesis · задайте сочетание клавиш в chrome://extensions/shortcuts",
  "chrome.tellOmnesisShortcut": "Рассказать Omnesis · {shortcut}",
  "chrome.yes": "Да",
  "chrome.no": "Нет",
  "chrome.checking": "проверка…",
  "chrome.sourceFallback": "Источник",
  "chrome.pageFallback": "Страница",
  "chrome.noteFallback": "Заметка",
  "chrome.tryAgain": "Повторить",
  "chrome.workerUnavailable": "фоновый процесс недоступен",
  "chrome.workerShortUnavailable": "процесс недоступен",
  "chrome.badge.notPaired": "Omnesis — нет сопряжения",
  "chrome.badge.rejected":
    "Omnesis — gateway отклоняет страницы{reason}. Выполните сопряжение заново.",
  "chrome.badge.badScope":
    "Omnesis — права сопряжения устарели или неожиданны; выполните сопряжение заново, только write:web",
  "chrome.badge.missingHost":
    "Omnesis — нет доступа к HTTPS-страницам; откройте настройки сопряжения и разрешите",
  "chrome.badge.handoffDelayed":
    "Omnesis — передача страницы задерживается; повторяем, пока страница открыта",
  "chrome.badge.serverPaused": "Omnesis — сбор из этого браузера приостановлен в Omnesis",
  "chrome.badge.serverRemoved":
    "Omnesis — источник «Браузер» удалён в Omnesis; выполните сопряжение заново",
  "chrome.badge.retry": "Omnesis — отправка будет повторена: {reason}",
  "chrome.badge.paused": "Omnesis — сбор приостановлен",
  "chrome.badge.unreachable": "Omnesis — gateway недоступен{queued}",
  "chrome.badge.unreachableQueued": "; в очереди: {count}",
  "chrome.badge.degraded": "Omnesis — проверка gateway не дала ясного результата{reason}",
  "chrome.badge.waitingPolicy":
    "Omnesis — ожидание настроек сбора от gateway; пока ничего не сохраняется",
  "chrome.badge.queueCorruption":
    "Omnesis — повреждённые неотправленные данные удалены; сбор продолжается",
  "chrome.badge.queueOverflow":
    "Omnesis — достигнут лимит локальной очереди; старые данные удалены",
  "chrome.badge.failure": "Omnesis — отправка отброшена: {reason}",
  "chrome.badge.queued": {
    one: "Omnesis — в очереди {count} отправка",
    few: "Omnesis — в очереди {count} отправки",
    many: "Omnesis — в очереди {count} отправок",
    other: "Omnesis — в очереди {count} отправки",
  },
  "chrome.badge.ready": "Omnesis — готов к сбору",
  "chrome.warn.gatewayVersion":
    "Этот gateway ({gatewayVersion}) старее, чем требует расширение ({floor}). Обновите gateway.",
  "chrome.warn.rejected":
    "Gateway отклоняет страницы: {reason}. Выполните сопряжение браузера заново, чтобы обновить token.",
  "chrome.warn.missingWriteScope": "у token нет нужного права записи",
  "chrome.warn.badScope":
    "У сопряжения этого браузера устаревшие или неожиданные права вместо только write:web. Выполните сопряжение заново.",
  "chrome.warn.missingHost":
    "Chrome не позволяет Omnesis следить за HTTPS-страницами. Откройте настройки сопряжения и разрешите доступ.",
  "chrome.warn.handoffDelayed":
    "Передача страницы задерживается. Omnesis повторяет попытку; не закрывайте страницу.",
  "chrome.warn.serverPaused":
    "Сбор из этого браузера приостановлен в Omnesis. Возобновите там источник «Браузер».",
  "chrome.warn.serverRemoved":
    "Omnesis перестал собирать данные из этого браузера — источник «Браузер» удалён. Выполните сопряжение заново.",
  "chrome.warn.retryDoc":
    "Не удалось отправить страницу: {reason}. Данные сохранены, отправка повторится автоматически.",
  "chrome.warn.retryVisit":
    "Не удалось отправить статистику посещений: {reason}. Данные сохранены, отправка повторится автоматически.",
  "chrome.warn.unreachable":
    "Gateway сейчас недоступен — данные в очереди и синхронизируются, когда он вернётся.",
  "chrome.warn.degraded":
    "Gateway ответил, но проверка состояния не дала ясного результата{reason}. Omnesis проверит снова автоматически.",
  "chrome.warn.waitingPolicy":
    "Настройки сбора ещё не получены от gateway. До этого ничего не сохраняется; Omnesis продолжает попытки.",
  "chrome.warn.queueCorruptionUnknown":
    "Неотправленные данные были повреждены и сброшены. Новые страницы продолжают синхронизироваться.",
  "chrome.warn.queueCorruptionCount": {
    one: "Отброшена {count} повреждённая отправка. Новые страницы продолжают синхронизироваться.",
    few: "Отброшены {count} повреждённые отправки. Новые страницы продолжают синхронизироваться.",
    many: "Отброшено {count} повреждённых отправок. Новые страницы продолжают синхронизироваться.",
    other: "Отброшено {count} повреждённой отправки. Новые страницы продолжают синхронизироваться.",
  },
  "chrome.warn.queueOverflow":
    "Достигнут лимит локальной очереди. Отброшено: {docs} и {visits}; сбор продолжается.",
  "chrome.warn.queueOverflowDocs": {
    one: "{count} отправка страницы",
    few: "{count} отправки страниц",
    many: "{count} отправок страниц",
    other: "{count} отправки страниц",
  },
  "chrome.warn.queueOverflowVisits": {
    one: "{count} отправка статистики посещений",
    few: "{count} отправки статистики посещений",
    many: "{count} отправок статистики посещений",
    other: "{count} отправки статистики посещений",
  },
  "chrome.warn.failureDoc": {
    one: "Отброшена {count} отправка страницы: {reason}.",
    few: "Отброшены {count} отправки страниц: {reason}.",
    many: "Отброшено {count} отправок страниц: {reason}.",
    other: "Отброшено {count} отправки страниц: {reason}.",
  },
  "chrome.warn.failureVisit": {
    one: "Отброшена {count} отправка статистики посещений: {reason}.",
    few: "Отброшены {count} отправки статистики посещений: {reason}.",
    many: "Отброшено {count} отправок статистики посещений: {reason}.",
    other: "Отброшено {count} отправки статистики посещений: {reason}.",
  },
  "chrome.page.excl.excluded-domain": "Исключено — сайт в вашем списке",
  "chrome.page.excl.owned-domain": "Охватывается другим источником",
  "chrome.page.excl.built-in-domain": "Сайт почты, сообщений или паролей",
  "chrome.page.excl.skipped-path": "Страница входа, оплаты или учётных данных",
  "chrome.page.excl.sensitive-field": "На странице есть поле пароля, кода или карты",
  "chrome.page.excl.gateway-host": "Это ваш gateway Omnesis",
  "chrome.page.excl.removed-page": "Удалено из вашего индекса",
  "chrome.page.excl.invalid-url": "Не подходит",
  "chrome.page.excl.paused": "Сбор приостановлен",
  "chrome.page.excl.no-policy": "Ожидание настроек сбора",
  "chrome.page.excl.unpaired": "Нет сопряжения",
  "chrome.page.excl.fallback": "Исключено настройками сбора",
  "chrome.page.accessMissing": "Доступ не разрешён",
  "chrome.page.checkFailed": "Проверка не удалась",
  "chrome.page.unavailable": "Недоступно",
  "chrome.page.ineligible": "Не подходит",
  "chrome.page.watching": "Подключено (ждём 5 с)",
  "chrome.page.checking": "Проверяем, подходит ли",
  "chrome.page.handoffDelayed": "Передача задерживается — повторяем",
  "chrome.page.notAttached": "Не отслеживается — перезагрузите",
  "chrome.page.notAttachedWarn":
    "Omnesis не следит за этой уже открытой страницей. Перезагрузите её, чтобы включить сбор.",
  "chrome.popup.connectIntro":
    "Сохраняйте прочитанные страницы в личный индекс. Подключитесь с кодом сопряжения или аккаунтом Omnesis.",
  "chrome.popup.ackWarning": "Скрыть уведомление о потерях",
  "chrome.popup.connectBrowser": "Подключить браузер",
  "chrome.popup.settings": "Настройки",
  "chrome.popup.reviewConnection": "Проверить подключение",
  "chrome.popup.labelGateway": "Gateway",
  "chrome.popup.labelPending": "Ждут отправки",
  "chrome.popup.labelCurrentPage": "Эта страница",
  "chrome.popup.labelLastSync": "Последняя страница",
  "chrome.popup.connectionDetails": "Сведения о подключении",
  "chrome.popup.labelChecked": "Gateway проверен",
  "chrome.popup.labelPaired": "Сопряжено",
  "chrome.popup.labelScope": "Может индексировать",
  "chrome.popup.excludeHint":
    "Исключённые домены и паузы общие для всех браузеров, сопряжённых с этим gateway.",
  "chrome.popup.screenshotsLabel": "Сохранять снимок каждой страницы",
  "chrome.popup.screenshotsHint":
    "Видимая часть страницы, общая настройка всех сопряжённых браузеров. Снимки не редактируются, как текст; каждый удаляется вместе со страницей.",
  "chrome.popup.screenshotsNotAllowed": "Chrome ещё не разрешил этому браузеру делать снимки.",
  "chrome.popup.allowScreenshots": "Разрешить снимки",
  "chrome.popup.recentSummary": "Недавно сохранённые страницы",
  "chrome.popup.justNow": "только что",
  "chrome.popup.minutesAgo": "{count} мин назад",
  "chrome.popup.hoursAgo": "{count} ч назад",
  "chrome.popup.daysAgo": "{count} д назад",
  "chrome.popup.resumesInMin": "возобновится через {min} мин",
  "chrome.popup.resumesInHr": "возобновится через {hr} ч{minPart}",
  "chrome.popup.controlFailedWarn":
    "Команда не дошла до фонового процесса расширения. Перезагрузите расширение и повторите.",
  "chrome.popup.stateControlFailed": "Сбой команды",
  "chrome.popup.checkFailedWarn":
    "Проверка фонового процесса не удалась. Перезагрузите расширение в chrome://extensions.",
  "chrome.popup.stateCheckFailed": "Сбой проверки",
  "chrome.popup.pausedAll": "Сбор приостановлен во всех сопряжённых браузерах",
  "chrome.popup.pausedAllUntil": "Сбор приостановлен во всех сопряжённых браузерах — {resumesIn}",
  "chrome.popup.resumeCapturing": "Возобновить сбор",
  "chrome.popup.pauseAllLabel": "Пауза во всех сопряжённых браузерах",
  "chrome.popup.pause1h": "1 час",
  "chrome.popup.pause1d": "1 день",
  "chrome.popup.pauseIndef": "Пока не возобновлю",
  "chrome.popup.stateNotCapturing": "Не сохраняется",
  "chrome.popup.hostExcluded": "{host} исключён.",
  "chrome.popup.excludeHost": "Исключить {host}",
  "chrome.popup.excludeFailed": "Не удалось исключить {host}: {error}",
  "chrome.popup.viaRelay": "через ретранслятор Omnesis",
  "chrome.popup.stateUnpaired": "Нет сопряжения",
  "chrome.popup.statePaused": "Пауза",
  "chrome.popup.stateNotSyncing": "Не синхронизируется",
  "chrome.popup.stateSyncing": "Синхронизация",
  "chrome.popup.stateReady": "Готово",
  "chrome.options.docTitle": "Omnesis — настройки браузера",
  "chrome.options.titlePaired": "Настройки браузера",
  "chrome.options.titleSetup": "Настройка сбора из браузера",
  "chrome.options.titleConnect": "Подключение к Omnesis",
  "chrome.options.descPaired": "Управляйте подключением и настройками сбора этого браузера.",
  "chrome.options.descSetup":
    "Выберите имя профиля и подтвердите, что этот браузер может сохранять.",
  "chrome.options.descConnect":
    "Создайте код сопряжения для расширения браузера в разделе «Настройки → Устройства» на gateway.",
  "chrome.options.tailscaleTitle": "Используете Tailscale?",
  "chrome.options.tailscaleP1":
    "Похоже на адрес Tailscale. Для частного gateway установите или откройте Tailscale на этом компьютере и подключитесь к той же сети Tailscale, что и gateway. Затем повторите с тем же кодом сопряжения.",
  "chrome.options.tailscaleInstall": "Установить Tailscale",
  "chrome.options.tailscaleP2":
    "Если не получается, проверьте, что gateway в сети и Chrome доверяет его HTTPS-сертификату.",
  "chrome.options.connectedToPrefix": "Подключено к ",
  "chrome.options.captureOnly": "Только сбор из браузера",
  "chrome.options.captureScopePrefix": "Права сбора: ",
  "chrome.options.chromeNotWatching": "Chrome не позволяет Omnesis следить за HTTPS-страницами.",
  "chrome.options.grantHttps": "Разрешить доступ к HTTPS",
  "chrome.options.unpair": "Разорвать сопряжение",
  "chrome.options.connectManualAria": "Подключиться с кодом сопряжения",
  "chrome.options.wherePairingCode": "Где взять код сопряжения",
  "chrome.options.wherePairingCodePrefix": "Создайте его на портале gateway или выполните ",
  "chrome.options.gatewayUrlLabel": "URL gateway",
  "chrome.options.gatewayUrlHint":
    "Используйте HTTPS-имя хоста, которому доверяет браузер. IP-адреса и недоверенные сертификаты не поддерживаются.",
  "chrome.options.pairingCodeLabel": "Код сопряжения",
  "chrome.options.pairingCodePlaceholder": "Код из 10 символов",
  "chrome.options.continue": "Продолжить",
  "chrome.options.connectAccountAria": "Подключиться с аккаунтом Omnesis",
  "chrome.options.haveAccount": "Есть аккаунт Omnesis?",
  "chrome.options.accountHint": "Аккаунты только по приглашению. Войдите через Google или passkey.",
  "chrome.options.signIn": "Войти в Omnesis",
  "chrome.options.chooseGateway": "Выберите gateway",
  "chrome.options.verifyDevicePrompt":
    "Откройте Omnesis на уже используемом устройстве и одобрите этот браузер, только если код совпадает:",
  "chrome.options.waitingApproval": "Ждём вашего одобрения…",
  "chrome.options.codesMatch": "Коды совпадают — продолжить",
  "chrome.options.cancelSignIn": "Отменить вход",
  "chrome.options.keepTabOpen": "Не закрывайте вкладку до завершения настройки.",
  "chrome.options.profileNameTitle": "Имя этого профиля Chrome",
  "chrome.options.profileLabelInput": "Имя профиля",
  "chrome.options.profilePlaceholder": "Рабочий Chrome",
  "chrome.options.profileHint":
    "Показывается рядом со страницами, сохранёнными из этого профиля Chrome. Например: Рабочий Chrome, Личный Chrome.",
  "chrome.options.profileMissing":
    "Добавьте имя, чтобы Omnesis знал, из какого профиля Chrome сохранена каждая страница.",
  "chrome.options.saveProfileName": "Сохранить имя профиля",
  "chrome.options.disclosureTitle": "Сбор из браузера",
  "chrome.options.disclosureP1":
    "Omnesis сохраняет читаемое содержимое, URL и заголовок прочитанных вами HTTPS-страниц, а также время посещений, время в фокусе и имя этого профиля Chrome. Это могут быть и страницы, где вы вошли в аккаунт. Данные отправляются только на выбранный вами gateway.",
  "chrome.options.disclosureP2":
    "Снимки страниц выключены, пока вы не включите их в настройках. Во включённом состоянии сохраняется видимая часть каждой сохранённой страницы без редактирования.",
  "chrome.options.disclosureP3Prefix":
    "Окна инкогнито, страницы входа и исключённые сайты никогда не сохраняются. Вы можете в любой момент приостановить сбор, исключить сайты или разорвать сопряжение.",
  "chrome.options.privacyPolicy": "Политика конфиденциальности",
  "chrome.options.storageSummary": "Хранение и конфиденциальность",
  "chrome.options.storageBody":
    "Сбор начинается, когда страница остаётся в фокусе не менее пяти секунд. Данные ждут отправки в ограниченной локальной очереди. Учётные данные gateway, постоянный ID браузера, очередь и недавний статус доставки хранятся локально в этом профиле Chrome. Настройки сбора, включая снимки страниц, хранятся на gateway и общие для сопряжённых браузеров.",
  "chrome.options.captureConsent": "Я понимаю и хочу начать сбор из браузера.",
  "chrome.options.startCapturing": "Начать сбор",
  "chrome.options.back": "Назад",
  "chrome.options.unpairedAccessWarn":
    "Доступ Chrome к страницам всё ещё разрешён, но без сопряжения сбор не работает.",
  "chrome.options.removeHttpsAccess": "Отозвать доступ к HTTPS",
  "chrome.options.excludedSitesTitle": "Исключённые сайты",
  "chrome.options.excludedSitesDesc":
    "Эти сайты никогда не сохраняются. Поддомены включаются, а исключения действуют для всех браузеров, подключённых к этому gateway.",
  "chrome.options.addDomainLabel": "Добавить домен",
  "chrome.options.exclusionPurge": "Также удалить уже сохранённые страницы с этого домена",
  "chrome.options.excludeDomainBtn": "Исключить домен",
  "chrome.options.exclusionsEmpty": "Исключённых доменов пока нет.",
  "chrome.options.exclusionsUnpaired":
    "Выполните сопряжение браузера, чтобы управлять общими исключениями сопряжённых браузеров.",
  "chrome.options.exclusionsLoading": "Настройки сбора ещё не получены от gateway.",
  "chrome.options.screenshotsTitle": "Снимки страниц",
  "chrome.options.screenshotsDesc":
    "Когда включено, каждый браузер, сопряжённый с gateway, также сохраняет снимок видимой части каждой сохранённой страницы, и Omnesis показывает его как превью. Снимки не редактируются, как сохранённый текст: всё, что страница показывает на экране, есть на изображении. Снимок удаляется вместе со страницей. Выключено, пока вы не включите. Chrome позволяет расширению делать снимки только с доступом ко всем сайтам, поэтому при включении у Chrome запрашивается это разрешение в данном браузере; остальные сопряжённые браузеры спросят один раз здесь же.",
  "chrome.options.allowScreenshotsBrowser": "Разрешить снимки в этом браузере",
  "chrome.options.setupGateway": "Gateway: {url}",
  "chrome.options.accountConsentError":
    "Прочитайте информацию о сборе и подтвердите, что хотите начать сбор из браузера.",
  "chrome.options.signInFailed": "Не удалось войти: {error}",
  "chrome.options.connectingGateway": "Подключение к {name}…",
  "chrome.options.approveBrowserInfo": "Одобрите этот браузер на уже используемом устройстве.",
  "chrome.options.approvedConfirmCode":
    "Одобрено. Подтвердите, что это тот самый код, который вы сверили на другом устройстве.",
  "chrome.options.confirmCodesMatched":
    "Подтвердите совпадение кодов, чтобы завершить подключение.",
  "chrome.options.signInWindowInfo": "Войдите через Google или passkey в окне Omnesis.",
  "chrome.options.noGatewaysError":
    "У этого аккаунта нет gateway. Подключите свой gateway к аккаунту Omnesis и повторите.",
  "chrome.options.gatewayOnline": "В сети",
  "chrome.options.gatewayOffline": "Не в сети",
  "chrome.options.chooseGatewayInfo": "Выберите gateway, к которому подключить этот браузер.",
  "chrome.options.chooseCaptureSettings": "Выберите настройки сбора, чтобы завершить подключение.",
  "chrome.options.couldNotContinue": "Не удалось продолжить: {error}",
  "chrome.options.enterPairingCode": "Введите код сопряжения с gateway.",
  "chrome.options.enterProfileName": "Введите имя этого профиля Chrome.",
  "chrome.options.profileNameTooLong": "Слишком длинное имя профиля Chrome.",
  "chrome.options.startingCapture": "Запуск сбора из браузера…",
  "chrome.options.pairedGrantBelow": "{warning}. Разрешите доступ к HTTPS-страницам ниже.",
  "chrome.options.pairedDone": "Сопряжено. Эту страницу можно закрыть.",
  "chrome.pairing.wrongKind":
    "Этот код для устройства другого типа. В Omnesis откройте «Источники», добавьте «Веб-страницы», чтобы получить код для этого браузера, и введите его здесь.",
  "chrome.options.couldNotStartCapture": "Не удалось начать сбор: {error}",
  "chrome.options.setupCancelled":
    "Настройка подключения отменена. Выберите способ подключения заново.",
  "chrome.options.couldNotLoadConnection": "Не удалось загрузить настройки подключения: {error}",
  "chrome.options.profileSaved": "Имя профиля Chrome сохранено.",
  "chrome.options.couldNotSaveProfile": "Не удалось сохранить имя профиля: {error}",
  "chrome.options.unpairPermWarn":
    "Сопряжение разорвано, но Chrome не смог отозвать доступ к страницам: {warning}. Уберите его в настройках доступа расширения к сайтам.",
  "chrome.options.unpairedOk":
    "Сопряжение разорвано. Расширение не будет отправлять данные, пока вы не выполните его снова.",
  "chrome.options.unpairFailed": "Не удалось разорвать сопряжение: {error}",
  "chrome.options.revokePermWarn":
    "Chrome не смог отозвать доступ к страницам: {warning}. Уберите его в настройках доступа расширения к сайтам.",
  "chrome.options.httpsRemoved": "Доступ к HTTPS-страницам отозван.",
  "chrome.options.couldNotRemoveAccess": "Не удалось отозвать доступ: {error}",
  "chrome.options.httpsGranted":
    "Доступ к HTTPS-страницам разрешён. Перезагрузите уже открытые страницы, чтобы начать за ними следить.",
  "chrome.options.couldNotGrantAccess": "Не удалось разрешить доступ: {error}",
  "chrome.options.removeBtn": "Убрать",
  "chrome.options.couldNotUpdateExclusions": "Не удалось обновить исключения: {error}",
  "chrome.options.domainNoLongerExcluded":
    "{domain} больше не исключён ни в одном сопряжённом браузере.",
  "chrome.options.invalidDomain": "«{value}» — недопустимый домен.",
  "chrome.options.domainExcludedPurged": {
    one: "{domain} исключён во всех сопряжённых браузерах; удалена {count} сохранённая страница.",
    few: "{domain} исключён во всех сопряжённых браузерах; удалены {count} сохранённые страницы.",
    many: "{domain} исключён во всех сопряжённых браузерах; удалено {count} сохранённых страниц.",
    other: "{domain} исключён во всех сопряжённых браузерах; удалено {count} сохранённой страницы.",
  },
  "chrome.options.domainExcluded": "{domain} исключён во всех сопряжённых браузерах.",
  "chrome.options.signInCancelled": "Вход отменён. Закройте окно входа, если оно ещё открыто.",
  "chrome.options.couldNotLoadSettings":
    "Не удалось загрузить настройки расширения: {error}. Перезагрузите расширение и эту страницу и повторите.",
  "chrome.actions.couldNotSavePairing": "расширение не смогло сохранить сопряжение",
  "chrome.actions.couldNotSaveProfile": "расширение не смогло сохранить имя профиля",
  "chrome.actions.couldNotActivateCapture": "расширение не смогло включить сбор страниц",
  "chrome.screenshots.hintUnpaired":
    "Выполните сопряжение браузера, чтобы менять эту настройку для сопряжённых браузеров.",
  "chrome.screenshots.hintUnsupported": "Чтобы включить снимки страниц, нужно обновить gateway.",
  "chrome.screenshots.hintUnavailable":
    "Gateway сейчас не может хранить снимки, поэтому они не делаются.",
  "chrome.screenshots.hintNeedPermission":
    "Снимки включены для сопряжённых браузеров, но Chrome не разрешил этому браузеру делать их.",
  "chrome.screenshots.hintDefault":
    "Эта настройка общая для всех браузеров, сопряжённых с этим gateway. Chrome запрашивает разрешение на снимки в каждом браузере.",
  "chrome.screenshots.allowOk": "Этот браузер теперь делает снимки страниц.",
  "chrome.screenshots.allowDenied": "Chrome не разрешил снимки в этом браузере.",
  "chrome.screenshots.toggleDenied":
    "Chrome не разрешил снимки в этом браузере, поэтому они не включены.",
  "chrome.screenshots.couldNotChange": "Не удалось изменить настройку снимков: {error}",
  "chrome.screenshots.enabledOk":
    "Каждый сопряжённый браузер теперь сохраняет снимок каждой сохранённой страницы.",
  "chrome.screenshots.disabledOk":
    "Сопряжённые браузеры больше не сохраняют снимки. Уже сохранённые остаются при своих страницах.",
  "chrome.find.brandSub": "Личный индекс",
  "chrome.find.inputAria": "Найти в Omnesis",
  "chrome.find.inputPlaceholder": "Что вы ищете?",
  "chrome.find.searchAria": "Искать",
  "chrome.find.agentSearchAria": "Искать в режиме агента",
  "chrome.find.opening": "Открываем поиск…",
  "chrome.find.openSettings": "Открыть настройки",
  "chrome.find.agentAuto": "Режим агента включён автоматически",
  "chrome.find.agentRequested": "Режим агента включён",
  "chrome.find.resultsAria": "Результаты поиска",
  "chrome.find.footerHint": "↑ ↓ — выбор · Enter — открыть · Ctrl / ⌘ + Enter — новая копия.",
  "chrome.find.couldNotOpenResult": "Не удалось открыть этот результат",
  "chrome.find.unavailableGateway": "Поиск на этом gateway недоступен.",
  "chrome.find.unavailable":
    "Поиск недоступен. Проверьте подключение к gateway и экспериментальный режим.",
  "chrome.find.activityPrefix": "Omnesis · {activity}",
  "chrome.find.searching": "Ищем в вашем Omnesis…",
  "chrome.find.interrupted":
    "Поиск прерван. Результаты сохранены; повторите поиск, чтобы продолжить.",
  "chrome.find.emptyPrompt": "Найдите то, что помните.",
  "chrome.find.notSavedPressEnter":
    "Этот поиск больше не сохранён в браузере. Нажмите Enter, чтобы повторить.",
  "chrome.find.pressEnter": "Нажмите Enter для поиска.",
  "chrome.find.noResults": "Ссылок не найдено. Попробуйте другой запрос.",
  "chrome.find.resultsSummary": {
    one: "{count} результат · ↑ ↓ — выбор · Enter — открыть",
    few: "{count} результата · ↑ ↓ — выбор · Enter — открыть",
    many: "{count} результатов · ↑ ↓ — выбор · Enter — открыть",
    other: "{count} результата · ↑ ↓ — выбор · Enter — открыть",
  },
  "chrome.find.openTabBadge": "Открытая вкладка",
  "chrome.find.fromEvidence": "Из: {titles}",
  "chrome.find.gatewayUnavailable": "Gateway недоступен",
  "chrome.find.searchFailed": "Ошибка поиска",
  "chrome.find.searchFailedRetry": "Ошибка поиска. Повторите.",
  "chrome.notes.opening": "Открываем вашу заметку…",
  "chrome.notes.newNoteBtn": "Новая заметка",
  "chrome.notes.editSavedLabel": "Изменить сохранённую заметку",
  "chrome.notes.originalAttachedHint":
    "Исходная страница и выделенный фрагмент остаются прикреплёнными.",
  "chrome.notes.saveChanges": "Сохранить изменения",
  "chrome.notes.discardChanges": "Отменить изменения",
  "chrome.notes.editsKeptHint": "Ctrl / ⌘ + Enter — сохранить. Правки хранятся в этом браузере.",
  "chrome.notes.selectedPassage": "Выделенный фрагмент",
  "chrome.notes.yourNote": "Ваша заметка",
  "chrome.notes.notePlaceholder": "Что вы хотите запомнить?",
  "chrome.notes.saveToOmnesis": "Сохранить в Omnesis",
  "chrome.notes.discardDraft": "Удалить черновик",
  "chrome.notes.draftsKeptHint":
    "Ctrl / ⌘ + Enter — сохранить. Черновики хранятся в этом браузере.",
  "chrome.notes.unsupported": "«Рассказать Omnesis» на этом gateway недоступно. Черновик сохранён.",
  "chrome.notes.disabled":
    "«Рассказать Omnesis» недоступно. Проверьте подключение к gateway и экспериментальный режим. Черновик сохранён.",
  "chrome.notes.pendingSync": {
    one: "{count} заметка ждёт синхронизации. Надёжно хранится в этом браузере.",
    few: "{count} заметки ждут синхронизации. Надёжно хранятся в этом браузере.",
    many: "{count} заметок ждут синхронизации. Надёжно хранятся в этом браузере.",
    other: "{count} заметки ждут синхронизации. Надёжно хранятся в этом браузере.",
  },
  "chrome.notes.saved": "Сохранено в Omnesis.",
  "chrome.notes.writePrompt": "Напишите заметку об этой странице.",
  "chrome.notes.editUnsent": "Изменить неотправленную заметку: {title}",
  "chrome.notes.reopenFailed": "Не удалось снова открыть неотправленную заметку.",
  "chrome.notes.extensionUnavailable": "Расширение недоступно. Откройте эту панель заново.",
  "chrome.notes.charsOver": "Превышение лимита на {count} симв. Сократите заметку или цитату.",
  "chrome.notes.charsLeft": "Осталось символов: {count}, включая страницу и цитату",
  "chrome.notes.draftNotSaved": "Не удалось сохранить черновик. Не закрывайте панель и повторите.",
  "chrome.notes.draftDiscarded":
    "Черновик удалён. Начните новую заметку сочетанием клавиш, из меню страницы или всплывающего окна.",
  "chrome.notes.draftNotDiscarded": "Черновик не удалён.",
  "chrome.notes.notSavedDraftKept": "Заметка не сохранена. Черновик на месте.",
  "chrome.notes.notSentDraftKept": "Заметка не отправлена. Черновик на месте.",
  "chrome.notes.savedOnPage": "Сохранённые заметки об этой странице",
  "chrome.notes.editKeptRetry": "Ваша правка сохранена. Повторите.",
  "chrome.notes.savedUnavailable": "Сохранённые заметки недоступны. Ваша правка сохранена.",
  "chrome.notes.editBrowserSaveFailed":
    "Не удалось сохранить правку в этом браузере. Не закрывайте панель и повторите.",
  "chrome.notes.changesSaved": "Изменения сохранены в Omnesis.",
  "chrome.notes.editNotSent": "Правка не отправлена. Повторите.",
  "chrome.notes.newNoteConnectFailed":
    "Не удалось открыть новую заметку. Проверьте подключение к gateway и повторите.",
  "chrome.notes.newNoteFailed": "Не удалось открыть новую заметку. Повторите.",
  "chrome.notes.unpairCheckError":
    "Не удалось проверить неотправленные заметки. Попробуйте разорвать сопряжение ещё раз.",
  "chrome.notes.unpairConfirm":
    "При разрыве сопряжения удалятся черновики, несохранённые правки и неотправленные заметки этого браузера. Сохранённые заметки останутся в Omnesis. Разорвать сопряжение?",

  // The page a returned sign-in ends on
  "chrome.signIn.finishing": "Завершаем вход…",
  "chrome.signIn.finishingDetail": "Omnesis подключает ваш аккаунт.",
  "chrome.signIn.slow": "Вернитесь в Omnesis",
  "chrome.signIn.slowDetail": "Вход передан. Результат показан на вкладке Omnesis.",
  "chrome.signIn.done": "Вход выполнен",
  "chrome.signIn.closeTab": "Эту вкладку можно закрыть.",
  "chrome.signIn.refused": "Вход отклонён",
  "chrome.signIn.failed": "Вход не завершён",
  "chrome.signIn.retryDetail":
    "Вернитесь на вкладку Omnesis и попробуйте снова. Эту вкладку можно закрыть.",
  "chrome.signIn.over": "Этот вход уже завершён",
};
