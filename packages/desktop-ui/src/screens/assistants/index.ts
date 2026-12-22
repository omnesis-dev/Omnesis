// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PendingScreen } from "../pending.js";
import { AssistantsScreen } from "./assistants-page.js";
import { ApprovalsScreen } from "./approvals-page.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

export { waitingGroup, type ShowsRequests } from "./approvals-page.js";
export { ApprovalNotices, approvalStrip } from "./notices.js";
export { HoldWatch } from "./relay.js";
export { securityHoldBanner } from "./security-hold.js";

/** Connected assistants and what each may do. */
export const assistantsScreen = (app: App): Screen => new AssistantsScreen(app);

/** What waits for the owner’s decision. */
export const approvalsScreen = (app: App): Screen => new ApprovalsScreen(app);

/** What assistants asked for and received. */
export const auditScreen = (_app: App): Screen => new PendingScreen("audit");
