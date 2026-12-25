// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { AssistantsScreen } from "./assistants-page.js";
import { ApprovalsScreen } from "./approvals-page.js";
import { AuditScreen } from "./audit-page.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

export { approvalsTitle, openApprovals, showsApprovals, waitingGroup } from "./approvals-page.js";
export { ApprovalNotices } from "./notices.js";
export { HoldWatch } from "./relay.js";
export { securityHoldBanner } from "./security-hold.js";

/** Connected assistants and what each may do. */
export const assistantsScreen = (app: App): Screen => new AssistantsScreen(app);

/** What waits for the owner’s decision. */
export const approvalsScreen = (app: App): Screen => new ApprovalsScreen(app);

/** What assistants asked for and received. */
export const auditScreen = (app: App): Screen => new AuditScreen(app);
