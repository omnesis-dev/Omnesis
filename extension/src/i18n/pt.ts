// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ExtensionCatalog } from "./en.js";

export const pt: ExtensionCatalog = {
  "safari.brandSub": "Captura no Safari",
  "safari.thisSite": "Este site",
  "safari.allSites": "Todos os sites",
  "safari.pauseHour": "Pausar por uma hora",
  "safari.pauseOpen": "Pausar até eu retomar",
  "safari.resume": "Retomar captura",
  "safari.checking": "Verificando…",
  "safari.unpairedHeadline": "Ainda não conectado",
  "safari.unpairedDetail":
    "Abra o app Omnesis e pareie-o com seu gateway. As páginas que você ler no Safari serão salvas no seu índice.",
  "safari.queuedWaiting": {
    one: "{count} página aguarda envio.",
    other: "{count} páginas aguardam envio.",
  },
  "safari.lastSavedAt": "Última página salva às {time}.",
  "safari.waitingPolicyHeadline": "Aguardando seu gateway",
  "safari.waitingPolicyDetail":
    "Nada é capturado até {gatewayHost} enviar as configurações de captura.",
  "safari.pausedHeadline": "A captura está pausada",
  "safari.pausedUntil": "Retoma às {time}.",
  "safari.pausedIndefinite": "Pausada até você retomar.",
  "safari.refusedHeadline": "Abra o app Omnesis",
  "safari.refusedDetail":
    "Seu gateway recusou a conexão do Safari. Abrir o app reconecta; as páginas já lidas ficam neste dispositivo.",
  "safari.unreachableHeadline": "Não é possível acessar seu gateway",
  "safari.unreachableDetail":
    "As páginas ficam neste dispositivo e são enviadas quando {gatewayHost} responder de novo.",
  "safari.siteExcludedHeadline": "Este site não é capturado",
  "safari.connectedTo": "Conectado a {gatewayHost}.",
  "safari.blockedHeadline": "Ainda não permitido neste site",
  "safari.blockedDetail":
    "Permita o Omnesis neste site no menu de página do Safari e recarregue. Até lá, nada aqui é lido.",
  "safari.pageExcludedHeadline": "Esta página não é capturada",
  "safari.sensitiveFieldDetail": "Páginas com campo de senha, código ou cartão nunca são lidas.",
  "safari.capturingHeadline": "Salvando as páginas que você lê",
  "safari.includeSite": "Voltar a capturar este site",
  "safari.excludeSite": "Não capturar este site",
  "safari.appNoAnswer": "O app Omnesis não respondeu.",
  "chrome.brandSub": "Captura no navegador",
  "chrome.tellOmnesis": "Contar ao Omnesis",
  "chrome.tellOmnesisShortcutMissing":
    "Contar ao Omnesis · Defina um atalho em chrome://extensions/shortcuts",
  "chrome.tellOmnesisShortcut": "Contar ao Omnesis · {shortcut}",
  "chrome.yes": "Sim",
  "chrome.no": "Não",
  "chrome.checking": "verificando…",
  "chrome.sourceFallback": "Fonte",
  "chrome.pageFallback": "Página",
  "chrome.noteFallback": "Nota",
  "chrome.tryAgain": "Tentar de novo",
  "chrome.workerUnavailable": "processo em segundo plano indisponível",
  "chrome.workerShortUnavailable": "processo indisponível",
  "chrome.badge.notPaired": "Omnesis — não pareado",
  "chrome.badge.rejected":
    "Omnesis — páginas rejeitadas pelo gateway{reason}. Pareie de novo para corrigir.",
  "chrome.badge.badScope":
    "Omnesis — o escopo do pareamento está desatualizado ou inesperado; pareie de novo para usar apenas write:web",
  "chrome.badge.missingHost":
    "Omnesis — falta o acesso a páginas HTTPS; abra as configurações de pareamento para concedê-lo",
  "chrome.badge.handoffDelayed":
    "Omnesis — entrega da captura atrasada; tentando de novo enquanto a página estiver aberta",
  "chrome.badge.serverPaused": "Omnesis — a coleta deste navegador está pausada no Omnesis",
  "chrome.badge.serverRemoved":
    "Omnesis — a fonte Navegador foi removida no Omnesis; pareie de novo para retomar",
  "chrome.badge.retry": "Omnesis — envio retido para nova tentativa: {reason}",
  "chrome.badge.paused": "Omnesis — captura pausada",
  "chrome.badge.unreachable": "Omnesis — gateway inacessível{queued}",
  "chrome.badge.unreachableQueued": "; {count} na fila",
  "chrome.badge.degraded": "Omnesis — a verificação do gateway foi inconclusiva{reason}",
  "chrome.badge.waitingPolicy":
    "Omnesis — aguardando as configurações de captura do gateway; nada é capturado ainda",
  "chrome.badge.queueCorruption":
    "Omnesis — envios pendentes danificados foram descartados; novas capturas continuam",
  "chrome.badge.queueOverflow":
    "Omnesis — o limite local de envios foi atingido; dados pendentes antigos foram descartados",
  "chrome.badge.failure": "Omnesis — um envio foi descartado: {reason}",
  "chrome.badge.queued": {
    one: "Omnesis — {count} envio na fila",
    other: "Omnesis — {count} envios na fila",
  },
  "chrome.badge.ready": "Omnesis — pronto para capturar",
  "chrome.warn.gatewayVersion":
    "Este gateway ({gatewayVersion}) está abaixo dos requisitos de captura desta extensão ({floor}). Atualize o gateway.",
  "chrome.warn.rejected":
    "O gateway está rejeitando as páginas: {reason}. Pareie este navegador de novo para renovar o token.",
  "chrome.warn.missingWriteScope": "o token não tem o escopo de escrita necessário",
  "chrome.warn.badScope":
    "O pareamento deste navegador tem um escopo desatualizado ou inesperado em vez de apenas write:web. Pareie de novo para corrigir.",
  "chrome.warn.missingHost":
    "O Chrome não está permitindo que o Omnesis observe páginas HTTPS. Abra as configurações de pareamento e conceda o acesso a páginas HTTPS.",
  "chrome.warn.handoffDelayed":
    "A entrega da captura está atrasada. O Omnesis está tentando de novo; mantenha a página aberta.",
  "chrome.warn.serverPaused":
    "A coleta deste navegador está pausada no Omnesis. Retome a fonte Navegador lá para continuar.",
  "chrome.warn.serverRemoved":
    "O Omnesis parou de coletar deste navegador — a fonte Navegador foi removida. Pareie este navegador de novo para retomar.",
  "chrome.warn.retryDoc":
    "Falha no envio da página: {reason}. O envio foi retido e será repetido automaticamente.",
  "chrome.warn.retryVisit":
    "Falha no envio de estatísticas de visita: {reason}. O envio foi retido e será repetido automaticamente.",
  "chrome.warn.unreachable":
    "Não é possível acessar o gateway agora — as capturas ficam na fila e sincronizam quando ele voltar.",
  "chrome.warn.degraded":
    "O gateway respondeu, mas a verificação de saúde foi inconclusiva{reason}. O Omnesis verificará de novo automaticamente.",
  "chrome.warn.waitingPolicy":
    "As configurações de captura ainda não foram carregadas do gateway. Nada é capturado até lá; o Omnesis continua tentando.",
  "chrome.warn.queueCorruptionUnknown":
    "Os envios pendentes armazenados estavam danificados e foram redefinidos. Novas páginas continuarão sincronizando.",
  "chrome.warn.queueCorruptionCount": {
    one: "{count} envio pendente danificado foi descartado. Novas páginas continuarão sincronizando.",
    other:
      "{count} envios pendentes danificados foram descartados. Novas páginas continuarão sincronizando.",
  },
  "chrome.warn.queueOverflow":
    "O limite local de envios foi atingido. Descartados: {docs} e {visits}; novas capturas continuam.",
  "chrome.warn.queueOverflowDocs": {
    one: "{count} envio de página",
    other: "{count} envios de páginas",
  },
  "chrome.warn.queueOverflowVisits": {
    one: "{count} envio de estatísticas de visita",
    other: "{count} envios de estatísticas de visita",
  },
  "chrome.warn.failureDoc": {
    one: "{count} envio de página foi descartado: {reason}.",
    other: "{count} envios de páginas foram descartados: {reason}.",
  },
  "chrome.warn.failureVisit": {
    one: "{count} envio de estatísticas de visita foi descartado: {reason}.",
    other: "{count} envios de estatísticas de visita foram descartados: {reason}.",
  },
  "chrome.page.excl.excluded-domain": "Excluída — este site está na sua lista",
  "chrome.page.excl.owned-domain": "Coberta por outra fonte",
  "chrome.page.excl.built-in-domain": "Site de e-mail, mensagens ou senhas",
  "chrome.page.excl.skipped-path": "Página de login, pagamento ou credenciais",
  "chrome.page.excl.sensitive-field": "Há campo de senha, código ou cartão nesta página",
  "chrome.page.excl.gateway-host": "Este é o seu gateway do Omnesis",
  "chrome.page.excl.removed-page": "Excluída do seu índice",
  "chrome.page.excl.invalid-url": "Não elegível",
  "chrome.page.excl.paused": "Captura pausada",
  "chrome.page.excl.no-policy": "Aguardando configurações de captura",
  "chrome.page.excl.unpaired": "Não pareado",
  "chrome.page.excl.fallback": "Excluída pelas configurações de captura",
  "chrome.page.accessMissing": "Acesso não concedido",
  "chrome.page.checkFailed": "Falha na verificação",
  "chrome.page.unavailable": "Indisponível",
  "chrome.page.ineligible": "Não elegível",
  "chrome.page.watching": "Observando (5 s de permanência)",
  "chrome.page.checking": "Verificando elegibilidade",
  "chrome.page.handoffDelayed": "Entrega atrasada — tentando de novo",
  "chrome.page.notAttached": "Não observada — recarregue",
  "chrome.page.notAttachedWarn":
    "O Omnesis não está observando esta página que já estava aberta. Recarregue-a para ativar a captura.",
  "chrome.popup.connectIntro":
    "Salve no seu índice privado as páginas que você lê. Conecte com um código de pareamento ou sua conta Omnesis.",
  "chrome.popup.ackWarning": "Dispensar aviso de perda anterior",
  "chrome.popup.connectBrowser": "Conectar navegador",
  "chrome.popup.settings": "Configurações",
  "chrome.popup.reviewConnection": "Revisar conexão",
  "chrome.popup.labelGateway": "Gateway",
  "chrome.popup.labelPending": "Envios pendentes",
  "chrome.popup.labelCurrentPage": "Página atual",
  "chrome.popup.labelLastSync": "Última página sincronizada",
  "chrome.popup.connectionDetails": "Detalhes da conexão",
  "chrome.popup.labelChecked": "Gateway verificado",
  "chrome.popup.labelPaired": "Pareado",
  "chrome.popup.labelScope": "Pode indexar páginas",
  "chrome.popup.excludeHint":
    "Domínios excluídos e pausas valem para todos os navegadores pareados com este gateway.",
  "chrome.popup.screenshotsLabel": "Salvar captura de tela de cada página",
  "chrome.popup.screenshotsHint":
    "A parte visível da página, para todos os navegadores pareados. As capturas não são censuradas como o texto; cada uma é excluída com a página.",
  "chrome.popup.screenshotsNotAllowed":
    "O Chrome ainda não permitiu que este navegador faça capturas de tela.",
  "chrome.popup.allowScreenshots": "Permitir capturas de tela",
  "chrome.popup.recentSummary": "Páginas sincronizadas recentemente",
  "chrome.popup.justNow": "agora mesmo",
  "chrome.popup.minutesAgo": "há {count} min",
  "chrome.popup.hoursAgo": "há {count} h",
  "chrome.popup.daysAgo": "há {count} d",
  "chrome.popup.resumesInMin": "retoma em {min} min",
  "chrome.popup.resumesInHr": "retoma em {hr}h{minPart}",
  "chrome.popup.controlFailedWarn":
    "O controle de captura não chegou ao processo em segundo plano da extensão. Recarregue a extensão e tente de novo.",
  "chrome.popup.stateControlFailed": "Falha no controle",
  "chrome.popup.checkFailedWarn":
    "A verificação em segundo plano da extensão falhou. Recarregue-a em chrome://extensions.",
  "chrome.popup.stateCheckFailed": "Falha na verificação",
  "chrome.popup.pausedAll": "Captura pausada em todos os navegadores pareados",
  "chrome.popup.pausedAllUntil": "Captura pausada em todos os navegadores pareados — {resumesIn}",
  "chrome.popup.resumeCapturing": "Retomar captura",
  "chrome.popup.pauseAllLabel": "Pausar a captura em todos os navegadores pareados",
  "chrome.popup.pause1h": "1 hora",
  "chrome.popup.pause1d": "1 dia",
  "chrome.popup.pauseIndef": "Até eu retomar",
  "chrome.popup.stateNotCapturing": "Sem captura",
  "chrome.popup.hostExcluded": "{host} está excluído.",
  "chrome.popup.excludeHost": "Excluir {host}",
  "chrome.popup.excludeFailed": "Não foi possível excluir {host}: {error}",
  "chrome.popup.viaRelay": "pelo relay do Omnesis",
  "chrome.popup.stateUnpaired": "Não pareado",
  "chrome.popup.statePaused": "Pausado",
  "chrome.popup.stateNotSyncing": "Sem sincronizar",
  "chrome.popup.stateSyncing": "Sincronizando",
  "chrome.popup.stateReady": "Pronto",
  "chrome.options.docTitle": "Omnesis — Configurações do navegador",
  "chrome.options.titlePaired": "Configurações do navegador",
  "chrome.options.titleSetup": "Configurar a captura no navegador",
  "chrome.options.titleConnect": "Conectar ao Omnesis",
  "chrome.options.descPaired": "Gerencie a conexão e a captura deste navegador.",
  "chrome.options.descSetup":
    "Escolha um nome de perfil e confirme o que este navegador pode capturar.",
  "chrome.options.descConnect":
    "Crie um código de pareamento para extensão de navegador em Configurações → Dispositivos no seu gateway.",
  "chrome.options.tailscaleTitle": "Usando o Tailscale?",
  "chrome.options.tailscaleP1":
    "Este parece um endereço do Tailscale. Para um gateway privado, instale ou abra o Tailscale neste computador e conecte-se à mesma rede Tailscale do gateway. Depois tente de novo com o mesmo código de pareamento.",
  "chrome.options.tailscaleInstall": "Instalar o Tailscale",
  "chrome.options.tailscaleP2":
    "Se ainda falhar, verifique se o gateway está online e se o Chrome confia no certificado HTTPS dele.",
  "chrome.options.connectedToPrefix": "Conectado a ",
  "chrome.options.captureOnly": "Somente captura no navegador",
  "chrome.options.captureScopePrefix": "Escopo da captura: ",
  "chrome.options.chromeNotWatching":
    "O Chrome não está permitindo que o Omnesis observe páginas HTTPS.",
  "chrome.options.grantHttps": "Conceder acesso a páginas HTTPS",
  "chrome.options.unpair": "Desparear",
  "chrome.options.connectManualAria": "Conectar com um código de pareamento",
  "chrome.options.wherePairingCode": "Onde obter um código de pareamento",
  "chrome.options.wherePairingCodePrefix": "Crie um no portal do seu gateway ou execute ",
  "chrome.options.gatewayUrlLabel": "URL do gateway",
  "chrome.options.gatewayUrlHint":
    "Use um nome de host HTTPS confiável pelo navegador. Endereços IP e certificados não confiáveis não são aceitos.",
  "chrome.options.pairingCodeLabel": "Código de pareamento",
  "chrome.options.pairingCodePlaceholder": "Código de 10 caracteres",
  "chrome.options.continue": "Continuar",
  "chrome.options.connectAccountAria": "Conectar com uma conta Omnesis",
  "chrome.options.haveAccount": "Tem uma conta Omnesis?",
  "chrome.options.accountHint": "As contas são só por convite. Entre com o Google ou uma passkey.",
  "chrome.options.signIn": "Entrar no Omnesis",
  "chrome.options.chooseGateway": "Escolha seu gateway",
  "chrome.options.verifyDevicePrompt":
    "Abra o Omnesis em um dispositivo que você já usa e aprove este navegador somente se o código coincidir:",
  "chrome.options.waitingApproval": "Aguardando sua aprovação…",
  "chrome.options.codesMatch": "Os códigos coincidem — continuar",
  "chrome.options.cancelSignIn": "Cancelar login",
  "chrome.options.keepTabOpen": "Mantenha esta aba aberta até a configuração terminar.",
  "chrome.options.profileNameTitle": "Nome deste perfil do Chrome",
  "chrome.options.profileLabelInput": "Nome do perfil",
  "chrome.options.profilePlaceholder": "Chrome do trabalho",
  "chrome.options.profileHint":
    "Aparece ao lado das páginas capturadas neste perfil do Chrome. Exemplo: Chrome do trabalho, Chrome pessoal.",
  "chrome.options.profileMissing":
    "Adicione um nome para o Omnesis saber qual perfil do Chrome capturou cada página.",
  "chrome.options.saveProfileName": "Salvar nome do perfil",
  "chrome.options.disclosureTitle": "Captura no navegador",
  "chrome.options.disclosureP1":
    "O Omnesis captura o conteúdo legível, a URL e o título das páginas HTTPS que você lê, além dos horários de visita, do tempo de foco e do nome deste perfil do Chrome. Isso pode incluir páginas em que você está conectado. As capturas vão apenas para o gateway que você escolher.",
  "chrome.options.disclosureP2":
    "Capturas de tela ficam desativadas, a menos que ativadas em Configurações. Quando ativadas, salvam a parte visível de cada página capturada, sem censura.",
  "chrome.options.disclosureP3Prefix":
    "Janelas anônimas, páginas de login e sites excluídos nunca são capturados. Você pode pausar a captura, excluir sites ou desparear a qualquer momento.",
  "chrome.options.privacyPolicy": "Política de privacidade",
  "chrome.options.storageSummary": "Armazenamento e privacidade",
  "chrome.options.storageBody":
    "A captura começa depois que uma página fica em foco por pelo menos cinco segundos. As capturas esperam em uma fila local limitada de novas tentativas. A credencial do gateway, o ID estável do navegador, a fila e o status recente de entrega ficam armazenados localmente neste perfil do Chrome. As configurações de captura, inclusive capturas de tela, ficam no gateway e são compartilhadas pelos navegadores pareados.",
  "chrome.options.captureConsent": "Entendo e quero iniciar a captura no navegador.",
  "chrome.options.startCapturing": "Começar a capturar",
  "chrome.options.back": "Voltar",
  "chrome.options.unpairedAccessWarn":
    "O acesso do Chrome às páginas continua concedido, mas a captura fica inativa sem pareamento.",
  "chrome.options.removeHttpsAccess": "Remover acesso a páginas HTTPS",
  "chrome.options.excludedSitesTitle": "Sites excluídos",
  "chrome.options.excludedSitesDesc":
    "Estes sites nunca são capturados. Subdomínios estão incluídos, e as exclusões valem para todos os navegadores conectados a este gateway.",
  "chrome.options.addDomainLabel": "Adicionar um domínio",
  "chrome.options.exclusionPurge": "Excluir também as páginas já capturadas deste domínio",
  "chrome.options.excludeDomainBtn": "Excluir domínio",
  "chrome.options.exclusionsEmpty": "Nenhum domínio excluído ainda.",
  "chrome.options.exclusionsUnpaired":
    "Pareie este navegador para gerenciar as exclusões compartilhadas pelos navegadores pareados.",
  "chrome.options.exclusionsLoading":
    "As configurações de captura ainda não foram carregadas do gateway.",
  "chrome.options.screenshotsTitle": "Capturas de tela das páginas",
  "chrome.options.screenshotsDesc":
    "Quando ativado, todo navegador pareado com seu gateway também salva uma captura de tela da parte visível de cada página capturada, que o Omnesis mostra como prévia. As capturas de tela não são censuradas como o texto: tudo o que a página mostra aparece na imagem. A captura é excluída junto com a página. Fica desativado até você ativar. O Chrome só permite capturas de tela com acesso a todos os sites, então ativar pede isso ao Chrome neste navegador; cada outro navegador pareado pede uma vez, aqui.",
  "chrome.options.allowScreenshotsBrowser": "Permitir capturas de tela neste navegador",
  "chrome.options.setupGateway": "Gateway: {url}",
  "chrome.options.accountConsentError":
    "Leia o aviso sobre a captura e confirme que quer iniciar a captura no navegador.",
  "chrome.options.signInFailed": "Falha no login: {error}",
  "chrome.options.connectingGateway": "Conectando a {name}…",
  "chrome.options.approveBrowserInfo": "Aprove este navegador em um dispositivo que você já usa.",
  "chrome.options.approvedConfirmCode":
    "Aprovado. Confirme que este é o código que você comparou no outro dispositivo.",
  "chrome.options.confirmCodesMatched":
    "Confirme que os códigos coincidem para terminar a conexão.",
  "chrome.options.signInWindowInfo": "Entre com o Google ou uma passkey na janela do Omnesis.",
  "chrome.options.noGatewaysError":
    "Esta conta não tem gateways. Conecte seu gateway a esta conta Omnesis e tente de novo.",
  "chrome.options.gatewayOnline": "Online",
  "chrome.options.gatewayOffline": "Offline",
  "chrome.options.chooseGatewayInfo": "Escolha o gateway ao qual conectar este navegador.",
  "chrome.options.chooseCaptureSettings":
    "Escolha suas configurações de captura para terminar a conexão.",
  "chrome.options.couldNotContinue": "Não foi possível continuar: {error}",
  "chrome.options.enterPairingCode": "Digite o código de pareamento do seu gateway.",
  "chrome.options.enterProfileName": "Digite o nome deste perfil do Chrome.",
  "chrome.options.profileNameTooLong": "O nome do perfil do Chrome é longo demais.",
  "chrome.options.startingCapture": "Iniciando a captura no navegador…",
  "chrome.options.pairedGrantBelow": "{warning}. Conceda abaixo o acesso a páginas HTTPS.",
  "chrome.options.pairedDone": "Pareado. Você pode fechar esta página.",
  "chrome.pairing.wrongKind":
    "Este código é de outro tipo de dispositivo. No Omnesis, abra Fontes, adicione Páginas da web para gerar um código para este navegador e digite-o aqui.",
  "chrome.options.couldNotStartCapture": "Não foi possível iniciar a captura: {error}",
  "chrome.options.setupCancelled":
    "Configuração da conexão cancelada. Escolha de novo como conectar.",
  "chrome.options.couldNotLoadConnection":
    "Não foi possível carregar as configurações de conexão: {error}",
  "chrome.options.profileSaved": "Nome do perfil do Chrome salvo.",
  "chrome.options.couldNotSaveProfile": "Não foi possível salvar o nome do perfil: {error}",
  "chrome.options.unpairPermWarn":
    "Despareado, mas o Chrome não conseguiu remover o acesso às páginas: {warning}. Remova-o nas configurações de acesso a sites da extensão.",
  "chrome.options.unpairedOk": "Despareado. A extensão para de enviar até você parear de novo.",
  "chrome.options.unpairFailed": "Falha ao desparear: {error}",
  "chrome.options.revokePermWarn":
    "O Chrome não conseguiu remover o acesso às páginas: {warning}. Remova-o nas configurações de acesso a sites da extensão.",
  "chrome.options.httpsRemoved": "Acesso a páginas HTTPS removido.",
  "chrome.options.couldNotRemoveAccess": "Não foi possível remover o acesso às páginas: {error}",
  "chrome.options.httpsGranted":
    "Acesso a páginas HTTPS concedido. Recarregue páginas já abertas para começar a observá-las.",
  "chrome.options.couldNotGrantAccess": "Não foi possível conceder o acesso às páginas: {error}",
  "chrome.options.removeBtn": "Remover",
  "chrome.options.couldNotUpdateExclusions": "Não foi possível atualizar as exclusões: {error}",
  "chrome.options.domainNoLongerExcluded":
    "{domain} não está mais excluído em nenhum navegador pareado.",
  "chrome.options.invalidDomain": '"{value}" não é um domínio válido.',
  "chrome.options.domainExcludedPurged": {
    one: "{domain} foi excluído em todos os navegadores pareados; {count} página capturada excluída.",
    other:
      "{domain} foi excluído em todos os navegadores pareados; {count} páginas capturadas excluídas.",
  },
  "chrome.options.domainExcluded": "{domain} foi excluído em todos os navegadores pareados.",
  "chrome.options.signInCancelled":
    "Login cancelado. Feche a janela de login se ainda estiver aberta.",
  "chrome.options.couldNotLoadSettings":
    "Não foi possível carregar as configurações da extensão: {error}. Recarregue a extensão e esta página e tente de novo.",
  "chrome.actions.couldNotSavePairing": "a extensão não conseguiu salvar o pareamento",
  "chrome.actions.couldNotSaveProfile": "a extensão não conseguiu salvar o nome do perfil",
  "chrome.actions.couldNotActivateCapture": "a extensão não conseguiu ativar a captura de páginas",
  "chrome.screenshots.hintUnpaired":
    "Pareie este navegador para mudar esta opção nos navegadores pareados.",
  "chrome.screenshots.hintUnsupported":
    "Seu gateway precisa de atualização antes de ativar as capturas de tela.",
  "chrome.screenshots.hintUnavailable":
    "Seu gateway não consegue armazenar capturas de tela agora, então nenhuma é feita.",
  "chrome.screenshots.hintNeedPermission":
    "As capturas de tela estão ativadas nos navegadores pareados, mas o Chrome não permitiu que este as faça.",
  "chrome.screenshots.hintDefault":
    "Esta opção vale para todos os navegadores pareados com este gateway. O Chrome pede a permissão de captura de tela em cada um.",
  "chrome.screenshots.allowOk": "Este navegador agora faz capturas de tela das páginas.",
  "chrome.screenshots.allowDenied": "O Chrome não permitiu capturas de tela neste navegador.",
  "chrome.screenshots.toggleDenied":
    "O Chrome não permitiu capturas de tela neste navegador, então elas não foram ativadas.",
  "chrome.screenshots.couldNotChange": "Não foi possível alterar as capturas de tela: {error}",
  "chrome.screenshots.enabledOk":
    "Todo navegador pareado agora salva uma captura de tela de cada página capturada.",
  "chrome.screenshots.disabledOk":
    "Os navegadores pareados não salvam mais capturas de tela. As salvas continuam com as páginas.",
  "chrome.find.brandSub": "Índice pessoal",
  "chrome.find.inputAria": "Buscar no Omnesis",
  "chrome.find.inputPlaceholder": "O que você procura?",
  "chrome.find.searchAria": "Buscar",
  "chrome.find.agentSearchAria": "Buscar com o modo agente",
  "chrome.find.opening": "Abrindo a busca…",
  "chrome.find.openSettings": "Abrir configurações",
  "chrome.find.agentAuto": "Modo agente ativado automaticamente",
  "chrome.find.agentRequested": "Modo agente ativado",
  "chrome.find.resultsAria": "Resultados da busca",
  "chrome.find.footerHint":
    "↑ ↓ para escolher · Enter para abrir · Ctrl / ⌘ + Enter para uma nova cópia.",
  "chrome.find.couldNotOpenResult": "Não foi possível abrir este resultado",
  "chrome.find.unavailableGateway": "A busca não está disponível neste gateway.",
  "chrome.find.unavailable":
    "A busca não está disponível. Verifique a conexão com o gateway e o modo experimental.",
  "chrome.find.activityPrefix": "Omnesis · {activity}",
  "chrome.find.searching": "Buscando no seu Omnesis…",
  "chrome.find.interrupted":
    "A busca foi interrompida. Os resultados foram mantidos; busque de novo para continuar.",
  "chrome.find.emptyPrompt": "Encontre algo de que você se lembra.",
  "chrome.find.notSavedPressEnter":
    "Esta busca não está mais salva no navegador. Pressione Enter para buscar de novo.",
  "chrome.find.pressEnter": "Pressione Enter para buscar.",
  "chrome.find.noResults": "Nenhum link encontrado. Tente outra consulta.",
  "chrome.find.resultsSummary": {
    one: "{count} resultado · ↑ ↓ para escolher · Enter para abrir",
    other: "{count} resultados · ↑ ↓ para escolher · Enter para abrir",
  },
  "chrome.find.openTabBadge": "Aba aberta",
  "chrome.find.fromEvidence": "De {titles}",
  "chrome.find.gatewayUnavailable": "Gateway indisponível",
  "chrome.find.searchFailed": "A busca falhou",
  "chrome.find.searchFailedRetry": "A busca falhou. Tente de novo.",
  "chrome.notes.opening": "Abrindo sua nota…",
  "chrome.notes.newNoteBtn": "Nova nota",
  "chrome.notes.editSavedLabel": "Editar nota salva",
  "chrome.notes.originalAttachedHint":
    "A página original e o trecho selecionado continuam anexados.",
  "chrome.notes.saveChanges": "Salvar alterações",
  "chrome.notes.discardChanges": "Descartar alterações",
  "chrome.notes.editsKeptHint": "Ctrl / ⌘ + Enter para salvar. As edições ficam neste navegador.",
  "chrome.notes.selectedPassage": "Trecho selecionado",
  "chrome.notes.yourNote": "Sua nota",
  "chrome.notes.notePlaceholder": "O que você quer lembrar?",
  "chrome.notes.saveToOmnesis": "Salvar no Omnesis",
  "chrome.notes.discardDraft": "Descartar rascunho",
  "chrome.notes.draftsKeptHint":
    "Ctrl / ⌘ + Enter para salvar. Os rascunhos ficam neste navegador.",
  "chrome.notes.unsupported":
    "Contar ao Omnesis não está disponível neste gateway. Seu rascunho foi mantido.",
  "chrome.notes.disabled":
    "Contar ao Omnesis não está disponível. Verifique a conexão com o gateway e o modo experimental. Seu rascunho foi mantido.",
  "chrome.notes.pendingSync": {
    one: "{count} nota aguarda sincronização. Está segura neste navegador.",
    other: "{count} notas aguardam sincronização. Estão seguras neste navegador.",
  },
  "chrome.notes.saved": "Salvo no Omnesis.",
  "chrome.notes.writePrompt": "Escreva uma nota sobre esta página.",
  "chrome.notes.editUnsent": "Editar nota não enviada: {title}",
  "chrome.notes.reopenFailed": "Não foi possível reabrir sua nota não enviada.",
  "chrome.notes.extensionUnavailable":
    "A extensão está indisponível. Reabra este painel para continuar.",
  "chrome.notes.charsOver": "{count} caracteres acima do limite. Encurte a nota ou a citação.",
  "chrome.notes.charsLeft": "Restam {count} caracteres, incluindo página e citação",
  "chrome.notes.draftNotSaved":
    "Não foi possível salvar o rascunho. Mantenha este painel aberto e tente de novo.",
  "chrome.notes.draftDiscarded":
    "Rascunho descartado. Use o atalho, o menu da página ou o popup para começar uma nova nota.",
  "chrome.notes.draftNotDiscarded": "Seu rascunho não foi descartado.",
  "chrome.notes.notSavedDraftKept": "Sua nota não foi salva. O rascunho foi mantido.",
  "chrome.notes.notSentDraftKept": "Sua nota não foi enviada. O rascunho foi mantido.",
  "chrome.notes.savedOnPage": "Notas salvas nesta página",
  "chrome.notes.editKeptRetry": "Sua edição foi mantida. Tente de novo.",
  "chrome.notes.savedUnavailable": "As notas salvas estão indisponíveis. Sua edição foi mantida.",
  "chrome.notes.editBrowserSaveFailed":
    "Não foi possível salvar sua edição neste navegador. Mantenha este painel aberto e tente de novo.",
  "chrome.notes.changesSaved": "Alterações salvas no Omnesis.",
  "chrome.notes.editNotSent": "Sua edição não foi enviada. Tente de novo.",
  "chrome.notes.newNoteConnectFailed":
    "Não foi possível abrir uma nova nota. Verifique a conexão com o gateway e tente de novo.",
  "chrome.notes.newNoteFailed": "Não foi possível abrir uma nova nota. Tente de novo.",
  "chrome.notes.unpairCheckError":
    "Não foi possível verificar notas não enviadas. Tente desparear de novo.",
  "chrome.notes.unpairConfirm":
    "Desparear exclui os rascunhos, edições não salvas e notas não enviadas deste navegador. As notas salvas continuam no Omnesis. Desparear?",

  // The page a returned sign-in ends on
  "chrome.signIn.finishing": "Concluindo o login…",
  "chrome.signIn.finishingDetail": "O Omnesis está conectando sua conta.",
  "chrome.signIn.slow": "Volte ao Omnesis",
  "chrome.signIn.slowDetail": "O login foi entregue. A aba do Omnesis mostra o resultado.",
  "chrome.signIn.done": "Login concluído",
  "chrome.signIn.closeTab": "Você pode fechar esta aba.",
  "chrome.signIn.refused": "Login recusado",
  "chrome.signIn.failed": "O login não foi concluído",
  "chrome.signIn.retryDetail":
    "Volte à aba do Omnesis para tentar de novo. Você pode fechar esta aba.",
  "chrome.signIn.over": "Este login terminou",
};
