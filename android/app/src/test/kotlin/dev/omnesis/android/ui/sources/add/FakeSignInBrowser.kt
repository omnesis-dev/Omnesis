// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import android.content.Context
import dev.omnesis.android.session.SignInBrowser
import dev.omnesis.android.session.SignInVisit
import dev.omnesis.android.transport.sourcesetup.CatchPlan
import dev.omnesis.android.transport.sourcesetup.SignInReturn

/** A browser that shows nothing and comes back with what a test says. */
class FakeSignInBrowser : SignInBrowser {
    /** Whether another app holds the address a sign-in ends on. */
    var isAddressTaken = false
    var timesBack = 0
        private set

    /** Ends the sign-in on the address being listened on; null while nothing listens. */
    var comeBackWith: ((SignInReturn) -> Unit)? = null
        private set

    /** Opens the app with an address; null once the sign-in is over. */
    var openAppWith: ((String) -> Unit)? = null
        private set

    override fun visit(onAppAddress: (String) -> Unit): SignInVisit {
        openAppWith = onAppAddress
        return object : SignInVisit {
            override fun prepare() = Unit

            override fun listen(plan: CatchPlan, onReturn: (SignInReturn) -> Unit): AutoCloseable? {
                if (isAddressTaken) return null
                check(comeBackWith == null) { "listening twice" }
                comeBackWith = onReturn
                return AutoCloseable { comeBackWith = null }
            }

            override suspend fun open(from: Context, address: String) = Unit

            override fun comeBack() {
                timesBack += 1
            }

            override fun close() {
                openAppWith = null
            }
        }
    }
}
