// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.pairing

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.CloudRelayManaging
import dev.omnesis.android.transport.dto.CloudRelayStatus
import dev.omnesis.android.transport.dto.RelaySignupAccess
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which ways to connect the screen offers under the relay's sign-up policy, and how a refused create reads. */
class CloudAccountSignupTest {
    private fun status(signup: String? = null, connect: String? = null) =
        CloudAccountFixtures.decode(CloudAccountFixtures.fresh(signup = signup, connect = connect))

    @Test fun `the gateway's sign-up access decides whether Create is offered`() {
        assertEquals(RelaySignupAccess.Open, cloudAccountSignup(status()))
        assertEquals(RelaySignupAccess.InviteOnly, cloudAccountSignup(status("""{"inviteOnly":true}""")))
        assertEquals(RelaySignupAccess.Closed, cloudAccountSignup(status("""{"closed":true}""")))
        assertTrue(cloudAccountOffersCreate(RelaySignupAccess.Open))
        assertFalse(cloudAccountOffersCreate(RelaySignupAccess.InviteOnly))
        assertFalse(cloudAccountOffersCreate(RelaySignupAccess.Closed))
    }

    @Test fun `a refused create says more than the status read before it`() {
        assertEquals(RelaySignupAccess.Closed, cloudAccountSignup(status(), refusal = "signup-closed"))
        assertEquals(RelaySignupAccess.Closed, cloudAccountSignup(status("""{"inviteOnly":true}"""), refusal = "signup-closed"))
        assertEquals(RelaySignupAccess.InviteOnly, cloudAccountSignup(status(), refusal = "invite-invalid"))
        assertEquals(RelaySignupAccess.Closed, cloudAccountSignup(status("""{"closed":true}"""), refusal = "invite-used"))
        assertEquals(RelaySignupAccess.Open, cloudAccountSignup(status(), refusal = "operation-in-progress"))
    }

    @Test fun `a connect the relay refused to create an account for brings the choice back`() {
        val closed = status(connect = """{"state":"failed","error":"signup-closed"}""")
        assertEquals(CloudAccountPhase.Failed, cloudAccountPhase(closed))
        assertTrue(cloudAccountChoosing(closed, CloudAccountPhase.Failed))
        assertEquals(RelaySignupAccess.Closed, cloudAccountSignup(closed))
        val invite = status(connect = """{"state":"failed","error":"invite-expired"}""")
        assertTrue(cloudAccountChoosing(invite, CloudAccountPhase.Failed))
        assertEquals(RelaySignupAccess.InviteOnly, cloudAccountSignup(invite))
        // Any other failure is a failure, with its retry.
        val expired = CloudAccountFixtures.decode(CloudAccountFixtures.connectFailed)
        assertFalse(cloudAccountChoosing(expired, CloudAccountPhase.Failed))
        assertEquals(RelaySignupAccess.Open, cloudAccountSignup(expired))
        assertTrue(cloudAccountChoosing(status(), CloudAccountPhase.NotConnected))
    }

    private class Gateway(var answer: String, var refusal: String? = null) : CloudRelayManaging {
        val signupReads = mutableListOf<Boolean>()
        override suspend fun cloudRelayStatus(signup: Boolean): CloudRelayStatus {
            signupReads += signup
            return CloudAccountFixtures.decode(answer)
        }
        override suspend fun connectCloudRelay(intent: String): CloudRelayStatus {
            refusal?.let { throw GatewayException.ServerError(400, "Relay operation was refused.", it) }
            return CloudAccountFixtures.decode(CloudAccountFixtures.waiting)
        }
        override suspend fun cancelCloudRelayConnect() = CloudAccountFixtures.decode(answer)
        override suspend fun cloudRelayOperation(operation: String) = CloudAccountFixtures.decode(answer)
        override suspend fun setCloudRelayEnrollmentPolicy(policy: String) = CloudAccountFixtures.decode(answer)
    }

    @Test fun `the screen's reads ask for sign-up access and the Settings check does not`(): Unit = runBlocking {
        val gateway = Gateway(CloudAccountFixtures.fresh(signup = """{"inviteOnly":true}"""))
        val controller = CloudAccountSettingsController()
        assertEquals(RelaySignupAccess.Open, controller.state.value.signup)
        controller.refresh(gateway)
        assertEquals(RelaySignupAccess.InviteOnly, controller.state.value.signup)
        assertTrue(cloudAccountOffered(gateway))
        assertEquals(listOf(true, false), gateway.signupReads)
    }

    @Test fun `a create refused as closed shows the closed choice, not an error, until the gateway says it itself`(): Unit = runBlocking {
        val gateway = Gateway(CloudAccountFixtures.notConnected, refusal = "signup-closed")
        val controller = CloudAccountSettingsController()
        controller.refresh(gateway)
        controller.connect(gateway, "create")
        val refused = controller.state.value
        assertNull(refused.error)
        assertNull(refused.launchUrl)
        assertEquals(CloudAccountPhase.NotConnected, refused.phase)
        assertEquals(RelaySignupAccess.Closed, refused.signup)
        // The next read carries the gateway's own answer, which the refusal stood in for.
        gateway.answer = CloudAccountFixtures.fresh(signup = """{"closed":true}""")
        controller.refresh(gateway)
        assertNull(controller.state.value.signupRefusal)
        assertEquals(RelaySignupAccess.Closed, controller.state.value.signup)
        // Signing in to an existing account still connects.
        gateway.refusal = null
        controller.connect(gateway, "existing")
        assertEquals(CloudAccountPhase.Waiting, controller.state.value.phase)
    }

    @Test fun `only a create refusal is shown as a choice and other refusals stay errors`(): Unit = runBlocking {
        val gateway = Gateway(CloudAccountFixtures.notConnected, refusal = "operation-in-progress")
        val controller = CloudAccountSettingsController()
        controller.refresh(gateway)
        controller.connect(gateway, "create")
        assertEquals("Another change is in progress. Wait for it to finish and try again.", controller.state.value.error)
        assertNull(controller.state.value.signupRefusal)
        assertEquals(RelaySignupAccess.Open, controller.state.value.signup)
    }
}
