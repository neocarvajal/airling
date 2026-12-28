package com.airling.mobile

import android.content.Context
import android.util.Log
import fi.iki.elonen.NanoHTTPD
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import javax.net.ssl.SSLContext
import android.util.Base64

/**
 * HTTPS listener for the native Android host.
 *
 * Pairing codes are one-use, short-lived and rate-limited. Only SHA-256
 * digests of issued bearer tokens are persisted on the host.
 */
internal class AndroidHostServer(
    private val identity: AndroidTlsIdentity,
    context: Context
) {
    private val preferences = context.applicationContext.getSharedPreferences(
        "airling_android_host_sessions", Context.MODE_PRIVATE
    )
    private val sessionDigests = ConcurrentHashMap.newKeySet<String>().apply {
        preferences.getStringSet(KEY_SESSION_DIGESTS, emptySet())
            ?.filter { it.matches(Regex("[a-f0-9]{64}")) }
            ?.forEach(::add)
    }
    private val pairingAttempts = ConcurrentHashMap<String, MutableList<Long>>()
    private val pairingLock = Any()
    private var pairingCodeDigest: String? = null
    private var pairingExpiresAt = 0L
    private var httpd: HostHttpServer? = null

    @Synchronized
    fun start(): Int {
        httpd?.let { running ->
            if (running.isAlive) return running.listeningPort
            httpd = null
        }

        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(identity.keyManagers, null, SecureRandom())

        val server = HostHttpServer(
            identity.sha256Fingerprint(),
            ::handlePairingClaim,
            ::isAuthorized,
            ::revokeSession
        )
        server.makeSecure(sslContext.serverSocketFactory, arrayOf("TLSv1.3", "TLSv1.2"))
        server.start(NanoHTTPD.SOCKET_READ_TIMEOUT, false)
        check(server.isAlive && server.listeningPort in 1..65535) {
            "The Airling Android HTTPS listener did not start."
        }
        httpd = server
        Log.i(TAG, "Android HTTPS listener started on port ${server.listeningPort}")
        return server.listeningPort
    }

    @Synchronized
    fun createPairingCode(): PairingCode {
        val code = String.format("%06d", SecureRandom().nextInt(1_000_000))
        val expiresAt = System.currentTimeMillis() + PAIRING_CODE_TTL_MS
        synchronized(pairingLock) {
            pairingCodeDigest = sha256(code)
            pairingExpiresAt = expiresAt
        }
        return PairingCode(code, expiresAt)
    }

    @Synchronized
    fun stop() {
        val server = httpd ?: return
        httpd = null
        server.stop()
        synchronized(pairingLock) {
            pairingCodeDigest = null
            pairingExpiresAt = 0L
        }
        Log.i(TAG, "Android HTTPS listener stopped")
    }

    @Synchronized
    fun isRunning(): Boolean = httpd?.isAlive == true

    private fun handlePairingClaim(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
        val address = session.remoteIpAddress ?: "unknown"
        val now = System.currentTimeMillis()
        synchronized(pairingLock) {
            val recent = pairingAttempts.getOrPut(address) { mutableListOf() }
                .filter { now - it < 60_000L }.toMutableList()
            if (recent.size >= MAX_PAIRING_ATTEMPTS_PER_MINUTE) {
                pairingAttempts[address] = recent
                return rateLimitResponse()
            }
            recent.add(now)
            pairingAttempts[address] = recent
        }

        val declaredLength = session.headers["content-length"]?.toLongOrNull() ?: 0L
        if (declaredLength !in 1..MAX_PAIRING_BODY_CHARS.toLong()) {
            return errorResponse(
                NanoHTTPD.Response.Status.BAD_REQUEST,
                "INVALID_REQUEST",
                "The pairing request body is missing or too large."
            )
        }
        val body = try {
            val files = HashMap<String, String>()
            session.parseBody(files)
            require((files["postData"]?.length ?: 0) <= MAX_PAIRING_BODY_CHARS)
            JSONObject(files["postData"] ?: "{}")
        } catch (_: Exception) {
            return errorResponse(
                NanoHTTPD.Response.Status.BAD_REQUEST,
                "INVALID_REQUEST",
                "A valid JSON body is required."
            )
        }
        val code = body.optString("code")
        if (!code.matches(Regex("\\d{6}"))) {
            return errorResponse(
                NanoHTTPD.Response.Status.BAD_REQUEST,
                "INVALID_PAIRING_CODE",
                "A six-digit pairing code is required."
            )
        }

        synchronized(pairingLock) {
            if (pairingExpiresAt < now || pairingCodeDigest == null ||
                pairingCodeDigest != sha256(code)
            ) {
                return errorResponse(
                    NanoHTTPD.Response.Status.UNAUTHORIZED,
                    "PAIRING_CODE_INVALID",
                    "The pairing code is invalid or expired."
                )
            }
            // Consume the code before issuing a token so concurrent claims
            // cannot create multiple sessions from the same code.
            pairingCodeDigest = null
            pairingExpiresAt = 0L
        }

        val token = ByteArray(32).also(SecureRandom()::nextBytes).let {
            Base64.encodeToString(it, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        }
        val digest = sha256(token)
        sessionDigests.add(digest)
        if (!persistSessionDigests()) {
            sessionDigests.remove(digest)
            return errorResponse(
                NanoHTTPD.Response.Status.INTERNAL_ERROR,
                "PAIRING_STORAGE_FAILED",
                "The paired session could not be saved."
            )
        }
        return jsonResponse(
            NanoHTTPD.Response.Status.OK,
            JSONObject().put("token", token).put("tokenType", "Bearer")
        )
    }

    private fun revokeSession(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
        if (!isAuthorized(session)) {
            return errorResponse(
                NanoHTTPD.Response.Status.UNAUTHORIZED,
                "UNAUTHORIZED",
                "A valid paired-device token is required."
            )
        }
        val token = session.headers["authorization"]!!.removePrefix("Bearer ")
        val digest = sha256(token)
        sessionDigests.remove(digest)
        if (!persistSessionDigests()) {
            sessionDigests.add(digest)
            return errorResponse(
                NanoHTTPD.Response.Status.INTERNAL_ERROR,
                "SESSION_STORAGE_FAILED",
                "The session could not be revoked."
            )
        }
        return jsonResponse(NanoHTTPD.Response.Status.OK, JSONObject().put("revoked", true))
    }

    private fun isAuthorized(session: NanoHTTPD.IHTTPSession): Boolean {
        val header = session.headers["authorization"] ?: return false
        if (!header.startsWith("Bearer ")) return false
        val token = header.removePrefix("Bearer ")
        if (!token.matches(Regex("[A-Za-z0-9_-]{40,64}"))) return false
        return sessionDigests.contains(sha256(token))
    }

    private fun persistSessionDigests(): Boolean = preferences.edit()
        .putStringSet(KEY_SESSION_DIGESTS, HashSet(sessionDigests))
        .commit()

    private class HostHttpServer(
        private val fingerprint: String,
        private val claimPairing: (IHTTPSession) -> Response,
        private val authorize: (IHTTPSession) -> Boolean,
        private val revokeSession: (IHTTPSession) -> Response
    ) : NanoHTTPD(0) {
        override fun serve(session: IHTTPSession): Response {
            if (session.method == Method.GET && session.uri == "/health") {
                val body = JSONObject()
                    .put("status", "ok")
                    .put("protocolVersion", "1")
                    .put("deviceType", "android")
                    .put("tlsFingerprint", fingerprint)
                return jsonResponse(Response.Status.OK, body)
            }
            if (session.method == Method.POST && session.uri == "/api/pairing/claim") {
                return claimPairing(session)
            }
            if (session.method == Method.POST && session.uri == "/api/pairing/revoke") {
                return revokeSession(session)
            }
            return errorResponse(Response.Status.UNAUTHORIZED, "UNAUTHORIZED", "A valid paired-device token is required.")
                }
                val token = session.headers["authorization"]!!.removePrefix("Bearer ")
                val digest = sha256(token)
                sessionDigests.remove(digest)
                if (!persistSessionDigests()) {
                    sessionDigests.add(digest)
                    return errorResponse(Response.Status.INTERNAL_ERROR, "SESSION_STORAGE_FAILED", "The session could not be revoked.")
                }
                return jsonResponse(Response.Status.OK, JSONObject().put("revoked", true))
            }
            return errorResponse(
                Response.Status.NOT_FOUND,
                "NOT_FOUND",
                "This Airling endpoint is not available yet."
            )
        }
    }

    internal data class PairingCode(val value: String, val expiresAtUnixMs: Long)

    companion object {
        private const val TAG = "AirlingAndroidHost"
        private const val KEY_SESSION_DIGESTS = "session_digests"
        private const val PAIRING_CODE_TTL_MS = 3 * 60 * 1000L
        private const val MAX_PAIRING_ATTEMPTS_PER_MINUTE = 5
        private const val MAX_PAIRING_BODY_CHARS = 4096

        private fun sha256(value: String): String =
            MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }

        private fun jsonResponse(status: NanoHTTPD.Response.IStatus, body: JSONObject) =
            NanoHTTPD.newFixedLengthResponse(status, "application/json; charset=utf-8", body.toString())
                .apply {
                    addHeader("Cache-Control", "no-store")
                    addHeader("X-Content-Type-Options", "nosniff")
                }

        private fun errorResponse(status: NanoHTTPD.Response.IStatus, code: String, message: String) =
            jsonResponse(status, JSONObject().put("error", JSONObject()
                .put("code", code).put("message", message)))

        private val TOO_MANY_REQUESTS_STATUS = object : NanoHTTPD.Response.IStatus {
            override fun getRequestStatus(): Int = 429
            override fun getDescription(): String = "429 Too Many Requests"
        }

        private fun rateLimitResponse(): NanoHTTPD.Response =
            jsonResponse(
                TOO_MANY_REQUESTS_STATUS,
                JSONObject().put("error", JSONObject()
                    .put("code", "PAIRING_RATE_LIMITED")
                    .put("message", "Too many pairing attempts. Try again in one minute."))
            )
    }
}
