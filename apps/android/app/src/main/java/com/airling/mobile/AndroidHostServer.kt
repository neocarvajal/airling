package com.airling.mobile

import android.content.Context
import android.util.Base64
import android.util.Log
import fi.iki.elonen.NanoHTTPD
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import javax.net.ssl.SSLContext

/**
 * HTTPS listener for the native Android host.
 *
 * Pairing codes are one-use, short-lived and rate-limited. Only SHA-256
 * digests of issued bearer tokens are persisted on the host. Transfer blobs
 * and their verified metadata stay inside the app's private files directory.
 */
internal class AndroidHostServer(
    private val identity: AndroidTlsIdentity,
    context: Context
) {
    private val appContext = context.applicationContext
    private val preferences = appContext.getSharedPreferences(
        "airling_android_host_sessions", Context.MODE_PRIVATE
    )
    private val storageDirectory = File(appContext.filesDir, "airling-transfers")
    private val sessionDigests = ConcurrentHashMap.newKeySet<String>().apply {
        preferences.getStringSet(KEY_SESSION_DIGESTS, emptySet())
            ?.filter { it.matches(Regex("[a-f0-9]{64}")) }
            ?.forEach(::add)
    }
    private val transfers = ConcurrentHashMap<String, TransferRecord>()
    private val transferLock = Any()
    private val pairingAttempts = ConcurrentHashMap<String, MutableList<Long>>()
    private val pairingLock = Any()
    private val pendingPairingRequests = ConcurrentHashMap<String, PendingPairingRequest>()
    private val pendingFileRequests = ConcurrentHashMap<String, PendingFileRequest>()
    private var pairingCodeDigest: String? = null
    private var pairingExpiresAt = 0L
    private var httpd: HostHttpServer? = null
    @Volatile private var transferReceivedListener: ((TransferRecord) -> Unit)? = null
    @Volatile private var clipboardReceivedListener: ((String) -> Unit)? = null
    @Volatile private var clipboardSyncSettingsListener: ((Boolean) -> Unit)? = null
    @Volatile private var fileRequestListener: ((PendingFileRequest) -> Unit)? = null
    @Volatile private var findPhoneListener: (() -> Boolean)? = null
    internal fun setFindPhoneListener(listener: (() -> Boolean)?) { findPhoneListener = listener }
    private fun requestFindPhone(): NanoHTTPD.Response {
        val listener = findPhoneListener ?: return errorResponse(
            NanoHTTPD.Response.Status.SERVICE_UNAVAILABLE, "FIND_PHONE_UNAVAILABLE",
            "The Airling background service is not ready to ring this phone."
        )
        return if (listener()) {
            jsonResponse(NanoHTTPD.Response.Status.ACCEPTED, JSONObject().put("status", "ringing"))
        } else {
            errorResponse(NanoHTTPD.Response.Status.SERVICE_UNAVAILABLE, "FIND_PHONE_UNAVAILABLE", "The phone locator could not start.")
        }
    }
    internal data class PendingFileRequest(val id: String, val requestedBy: String, val createdAtUnixMs: Long, val expiresAtUnixMs: Long)
    internal fun setFileRequestListener(listener: ((PendingFileRequest) -> Unit)?) { fileRequestListener = listener }
    internal fun getPendingFileRequests(): List<PendingFileRequest> {
        val now = System.currentTimeMillis()
        pendingFileRequests.entries.removeIf { (_, request) -> request.expiresAtUnixMs <= now }
        return pendingFileRequests.values.sortedBy { it.createdAtUnixMs }
    }
    internal fun completeFileRequest(id: String): Boolean = pendingFileRequests.remove(id) != null

    internal fun setTransferReceivedListener(listener: ((TransferRecord) -> Unit)?) {
        transferReceivedListener = listener
    }

    internal fun setClipboardReceivedListener(listener: ((String) -> Unit)?) {
        clipboardReceivedListener = listener
    }

    internal fun setClipboardSyncSettingsListener(listener: ((Boolean) -> Unit)?) {
        clipboardSyncSettingsListener = listener
    }

    internal fun getReceivedTransferFile(id: String): File? {
        if (!id.matches(Regex("[0-9a-fA-F-]{36}"))) return null
        val record = transfers[id] ?: return null
        return File(storageDirectory, id).takeIf { it.isFile && it.length() == record.size }
    }

    init {
        storageDirectory.mkdirs()
        loadTransfers()
    }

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
            ::createPairingRequest,
            ::getPairingRequestStatus,
            ::revokeSession,
            ::isAuthorized,
            ::listTransfers,
            ::receiveTransfer,
            ::downloadTransfer,
            ::receiveClipboard,
            ::updateClipboardSyncSettings,
            ::createFileRequest,
            ::requestFindPhone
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

    internal data class PairingRequestPrompt(
        val id: String,
        val deviceName: String,
        val expiresAtUnixMs: Long,
        val hostAddress: String,
        val hostPort: Int,
        val hostPairingCode: String,
        val hostFingerprint: String
    )

    internal fun getPendingPairingRequests(): List<PairingRequestPrompt> {
        val now = System.currentTimeMillis()
        pendingPairingRequests.entries.removeIf { (_, request) ->
            request.expiresAtUnixMs + PAIRING_REQUEST_RETENTION_MS <= now
        }
        return pendingPairingRequests.values
            .filter { it.status == "pending" && it.expiresAtUnixMs > now }
            .sortedBy { it.createdAtUnixMs }
            .map {
                PairingRequestPrompt(
                    it.id, it.deviceName, it.expiresAtUnixMs,
                    it.hostAddress, it.hostPort, it.hostPairingCode, it.hostFingerprint
                )
            }
    }

    @Synchronized
    internal fun approvePairingRequest(id: String): Boolean {
        val request = pendingPairingRequests[id] ?: return false
        if (request.status != "pending" || request.expiresAtUnixMs <= System.currentTimeMillis()) {
            pendingPairingRequests.remove(id)
            return false
        }
        val token = ByteArray(32).also(SecureRandom()::nextBytes).let {
            Base64.encodeToString(it, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        }
        val digest = sha256(token)
        sessionDigests.add(digest)
        if (!persistSessionDigests()) {
            sessionDigests.remove(digest)
            return false
        }
        request.token = token
        request.status = "approved"
        return true
    }

    @Synchronized
    internal fun rejectPairingRequest(id: String): Boolean {
        val request = pendingPairingRequests[id] ?: return false
        if (request.status != "pending") return false
        request.status = "rejected"
        return true
    }

    private fun createPairingRequest(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
        val now = System.currentTimeMillis()
        val address = session.remoteIpAddress ?: "unknown"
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
        val body = readPairingJsonBody(session) ?: return errorResponse(
            NanoHTTPD.Response.Status.BAD_REQUEST, "INVALID_REQUEST", "A valid JSON pairing request is required."
        )
        val deviceName = body.optString("deviceName").trim()
            .filter { !it.isISOControl() }.take(48).ifBlank { "Windows device" }
        val hostAddress = body.optString("hostAddress").trim()
        val hostParts = hostAddress.split(".")
        val octets = hostParts.mapNotNull { it.toIntOrNull() }
        val privateHost = hostParts.size == 4 && hostParts.all { it.matches(Regex("[0-9]{1,3}")) } &&
            octets.size == 4 && octets.all { it in 0..255 } &&
            (octets[0] == 10 || (octets[0] == 172 && octets[1] in 16..31) ||
                (octets[0] == 192 && octets[1] == 168))
        val hostPort = body.optInt("hostPort", -1)
        val hostPairingCode = body.optString("hostPairingCode")
        val hostFingerprint = body.optString("hostFingerprint").filter { it.isLetterOrDigit() }.uppercase()
        if (!privateHost || hostPort != 4318 || !hostPairingCode.matches(Regex("[0-9]{6}")) ||
            !hostFingerprint.matches(Regex("[A-F0-9]{64}"))) {
            return errorResponse(
                NanoHTTPD.Response.Status.BAD_REQUEST,
                "INVALID_HOST_PAIRING",
                "The Windows device did not provide valid secure pairing details."
            )
        }
        val id = java.util.UUID.randomUUID().toString()
        val pollSecret = ByteArray(32).also(SecureRandom()::nextBytes).let {
            Base64.encodeToString(it, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        }
        val request = PendingPairingRequest(
            id = id,
            deviceName = deviceName,
            hostAddress = hostAddress,
            hostPort = hostPort,
            hostPairingCode = hostPairingCode,
            hostFingerprint = hostFingerprint,
            pollSecretDigest = sha256(pollSecret),
            createdAtUnixMs = now,
            expiresAtUnixMs = now + PAIRING_REQUEST_TTL_MS
        )
        synchronized(pairingLock) {
            if (pendingPairingRequests.values.count {
                    it.status == "pending" && it.expiresAtUnixMs > now
                } >= MAX_PENDING_PAIRING_REQUESTS) {
                return errorResponse(
                    NanoHTTPD.Response.Status.SERVICE_UNAVAILABLE,
                    "PAIRING_BUSY",
                    "The phone already has pending connection requests."
                )
            }
            pendingPairingRequests[id] = request
        }
        return jsonResponse(
            NanoHTTPD.Response.Status.CREATED,
            JSONObject().put("requestId", id)
                .put("pollSecret", pollSecret)
                .put("expiresAtUnixMs", request.expiresAtUnixMs)
        )
    }

    private fun getPairingRequestStatus(
        session: NanoHTTPD.IHTTPSession,
        id: String
    ): NanoHTTPD.Response {
        val request = pendingPairingRequests[id] ?: return errorResponse(
            NanoHTTPD.Response.Status.NOT_FOUND, "PAIRING_REQUEST_NOT_FOUND", "The pairing request is no longer available."
        )
        val suppliedSecret = session.headers["x-airling-pairing-secret"].orEmpty()
        if (suppliedSecret.length !in 40..64 ||
            sha256(suppliedSecret) != request.pollSecretDigest
        ) {
            return errorResponse(
                NanoHTTPD.Response.Status.UNAUTHORIZED, "UNAUTHORIZED", "The pairing request secret is invalid."
            )
        }
        if (request.expiresAtUnixMs <= System.currentTimeMillis() && request.status == "pending") {
            request.status = "expired"
        }
        val finalStatus = request.status
        val response = JSONObject().put("status", finalStatus)
        if (finalStatus == "approved") {
            response.put("token", request.token).put("tokenType", "Bearer")
        }
        if (finalStatus == "pending") response.put("expiresAtUnixMs", request.expiresAtUnixMs)
        if (finalStatus != "pending") pendingPairingRequests.remove(id, request)
        return jsonResponse(NanoHTTPD.Response.Status.OK, response)
    }

    private fun receiveClipboard(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
        val declaredLength = session.headers["content-length"]?.toLongOrNull() ?: 0L
        if (declaredLength !in 1..MAX_CLIPBOARD_BODY_BYTES.toLong()) {
            return errorResponse(NanoHTTPD.Response.Status.BAD_REQUEST, "INVALID_CLIPBOARD", "The clipboard payload is missing or too large.")
        }
        val body = try {
            val files = HashMap<String, String>()
            session.parseBody(files)
            val raw = files["postData"] ?: return errorResponse(
                NanoHTTPD.Response.Status.BAD_REQUEST, "INVALID_CLIPBOARD", "A valid clipboard payload is required."
            )
            if (raw.toByteArray(Charsets.UTF_8).size > MAX_CLIPBOARD_BODY_BYTES) {
                return errorResponse(NanoHTTPD.Response.Status.BAD_REQUEST, "CLIPBOARD_TOO_LARGE", "Clipboard text exceeds the 32 KB limit.")
            }
            JSONObject(raw)
        } catch (_: Exception) {
            return errorResponse(NanoHTTPD.Response.Status.BAD_REQUEST, "INVALID_CLIPBOARD", "A valid JSON clipboard payload is required.")
        }
        val text = body.optString("text", "")
        if (text.isBlank() || text.toByteArray(Charsets.UTF_8).size > MAX_CLIPBOARD_TEXT_BYTES ||
            text.any { it.isISOControl() && it !in setOf('\n', '\r', '\t') }) {
            return errorResponse(NanoHTTPD.Response.Status.BAD_REQUEST, "INVALID_CLIPBOARD", "Clipboard text is empty, too large, or contains unsupported control characters.")
        }
        val listener = clipboardReceivedListener ?: return errorResponse(
            NanoHTTPD.Response.Status.SERVICE_UNAVAILABLE, "CLIPBOARD_UNAVAILABLE", "Open Airling on the phone to approve clipboard sharing."
        )
        listener(text)
        return jsonResponse(NanoHTTPD.Response.Status.ACCEPTED, JSONObject().put("status", "awaiting_user_approval"))
    }

    private fun createFileRequest(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
        val body = readPairingJsonBody(session) ?: return errorResponse(NanoHTTPD.Response.Status.BAD_REQUEST, "INVALID_FILE_REQUEST", "A valid file request is required.")
        val requestedBy = body.optString("requestedBy", "Windows device").trim().filter { !it.isISOControl() }.take(48).ifBlank { "Windows device" }
        val now = System.currentTimeMillis()
        if (getPendingFileRequests().size >= MAX_PENDING_FILE_REQUESTS) return errorResponse(NanoHTTPD.Response.Status.SERVICE_UNAVAILABLE, "FILE_REQUEST_BUSY", "The phone already has a pending file request.")
        val request = PendingFileRequest(java.util.UUID.randomUUID().toString(), requestedBy, now, now + FILE_REQUEST_TTL_MS)
        pendingFileRequests[request.id] = request
        try { fileRequestListener?.invoke(request) } catch (error: Exception) { Log.w(TAG, "Could not notify the user about a file request", error) }
        return jsonResponse(NanoHTTPD.Response.Status.ACCEPTED, JSONObject().put("requestId", request.id).put("status", "pending_user_approval").put("expiresAtUnixMs", request.expiresAtUnixMs))
    }

    private fun updateClipboardSyncSettings(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
        val body = readPairingJsonBody(session) ?: return errorResponse(
            NanoHTTPD.Response.Status.BAD_REQUEST, "INVALID_CLIPBOARD_SETTINGS", "A valid clipboard settings payload is required."
        )
        if (!body.has("enabled") || body.opt("enabled") !is Boolean) {
            return errorResponse(NanoHTTPD.Response.Status.BAD_REQUEST, "INVALID_CLIPBOARD_SETTINGS", "The enabled setting must be a boolean.")
        }
        val listener = clipboardSyncSettingsListener ?: return errorResponse(
            NanoHTTPD.Response.Status.SERVICE_UNAVAILABLE, "CLIPBOARD_UNAVAILABLE", "Open Airling on Android to update clipboard sync."
        )
        listener(body.getBoolean("enabled"))
        return jsonResponse(NanoHTTPD.Response.Status.OK, JSONObject().put("enabled", body.getBoolean("enabled")))
    }

    private fun readPairingJsonBody(session: NanoHTTPD.IHTTPSession): JSONObject? {
        val declaredLength = session.headers["content-length"]?.toLongOrNull() ?: 0L
        if (declaredLength !in 1..MAX_PAIRING_BODY_CHARS.toLong()) return null
        return try {
            val files = HashMap<String, String>()
            session.parseBody(files)
            val raw = files["postData"] ?: return null
            if (raw.length > MAX_PAIRING_BODY_CHARS) return null
            JSONObject(raw)
        } catch (_: Exception) {
            null
        }
    }

    private data class PendingPairingRequest(
        val id: String,
        val deviceName: String,
        val hostAddress: String,
        val hostPort: Int,
        val hostPairingCode: String,
        val hostFingerprint: String,
        val pollSecretDigest: String,
        val createdAtUnixMs: Long,
        val expiresAtUnixMs: Long,
        @Volatile var status: String = "pending",
        @Volatile var token: String? = null
    )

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

    private fun listTransfers(): NanoHTTPD.Response {
        val items = synchronized(transferLock) {
            transfers.values.sortedByDescending { it.createdAt }.map { it.toJson() }
        }
        return jsonResponse(
            NanoHTTPD.Response.Status.OK,
            JSONObject().put("protocolVersion", PROTOCOL_VERSION).put("transfers", JSONArray(items))
        )
    }

    private fun receiveTransfer(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
        val fileName = decodeFileName(session.headers) ?: return errorResponse(
            NanoHTTPD.Response.Status.BAD_REQUEST,
            "INVALID_METADATA",
            "A valid UTF-8 file name is required."
        )
        val expectedSize = session.headers["x-airling-file-size"]?.toLongOrNull()
        val expectedHash = session.headers["x-airling-sha256"]
        if (expectedSize == null || expectedSize < 0L ||
            !expectedHash.orEmpty().matches(Regex("[a-fA-F0-9]{64}"))
        ) {
            return errorResponse(
                NanoHTTPD.Response.Status.BAD_REQUEST,
                "INVALID_METADATA",
                "Valid file size and SHA-256 headers are required."
            )
        }
        if (expectedSize > MAX_FILE_SIZE) {
            return errorResponse(TOO_LARGE_STATUS, "FILE_TOO_LARGE", "The file exceeds the 2 GB transfer limit.")
        }
        val contentLength = session.headers["content-length"]?.toLongOrNull()
        if (contentLength != null && contentLength != expectedSize) {
            return errorResponse(
                NanoHTTPD.Response.Status.BAD_REQUEST,
                "SIZE_MISMATCH",
                "Content-Length does not match the declared file size."
            )
        }

        val bodyFile = try {
            val files = HashMap<String, String>()
            session.parseBody(files)
            files["content"]?.let(::File)
        } catch (error: Exception) {
            Log.w(TAG, "Could not stage incoming transfer body", error)
            null
        } ?: return errorResponse(
            NanoHTTPD.Response.Status.BAD_REQUEST,
            "INVALID_UPLOAD_BODY",
            "The upload body could not be read."
        )

        val id = java.util.UUID.randomUUID().toString()
        val stagedFile = File(storageDirectory, "$id.part")
        val finalFile = File(storageDirectory, id)
        try {
            if (!bodyFile.isFile || bodyFile.length() != expectedSize) {
                return errorResponse(
                    NanoHTTPD.Response.Status.BAD_REQUEST,
                    "SIZE_MISMATCH",
                    "The received file size does not match its metadata."
                )
            }
            bodyFile.copyTo(stagedFile, overwrite = false)
            val actualHash = sha256(stagedFile)
            if (!actualHash.equals(expectedHash, ignoreCase = true)) {
                stagedFile.delete()
                return errorResponse(
                    NanoHTTPD.Response.Status.BAD_REQUEST,
                    "HASH_MISMATCH",
                    "The uploaded file failed SHA-256 verification."
                )
            }
            if (!stagedFile.renameTo(finalFile)) {
                throw IllegalStateException("The verified upload could not be committed to storage.")
            }

            val record = TransferRecord(
                id = id,
                fileName = fileName,
                size = expectedSize,
                sha256 = actualHash,
                createdAt = Instant.now().toString()
            )
            synchronized(transferLock) {
                transfers[id] = record
                if (!persistTransfers()) {
                    transfers.remove(id)
                    finalFile.delete()
                    throw IllegalStateException("Transfer metadata could not be saved.")
                }
            }
            try {
                transferReceivedListener?.invoke(record)
            } catch (listenerError: Exception) {
                Log.w(TAG, "Incoming transfer was saved but the UI notification failed", listenerError)
            }
            return jsonResponse(
                NanoHTTPD.Response.Status.CREATED,
                JSONObject().put("protocolVersion", PROTOCOL_VERSION)
                    .put("transfer", record.toJson())
            )
        } catch (error: Exception) {
            Log.e(TAG, "Incoming transfer failed", error)
            stagedFile.delete()
            finalFile.delete()
            return errorResponse(
                NanoHTTPD.Response.Status.INTERNAL_ERROR,
                "UPLOAD_FAILED",
                "The Android host could not store the uploaded file."
            )
        } finally {
            bodyFile.delete()
        }
    }

    private fun downloadTransfer(id: String): NanoHTTPD.Response {
        if (!id.matches(Regex("[0-9a-fA-F-]{36}"))) {
            return errorResponse(NanoHTTPD.Response.Status.NOT_FOUND, "TRANSFER_NOT_FOUND", "Transfer not found.")
        }
        val record = transfers[id] ?: return errorResponse(
            NanoHTTPD.Response.Status.NOT_FOUND, "TRANSFER_NOT_FOUND", "Transfer not found."
        )
        val file = File(storageDirectory, id)
        if (!file.isFile || file.length() != record.size) {
            return errorResponse(
                NanoHTTPD.Response.Status.NOT_FOUND,
                "TRANSFER_NOT_FOUND",
                "The stored transfer is no longer available."
            )
        }
        return try {
            NanoHTTPD.newFixedLengthResponse(
                NanoHTTPD.Response.Status.OK,
                "application/octet-stream",
                FileInputStream(file),
                record.size
            ).apply {
                addHeader("X-Airling-SHA256", record.sha256)
                addHeader("Content-Disposition", "attachment; filename*=UTF-8''${URLEncoder.encode(record.fileName, "UTF-8").replace("+", "%20")}")
                addHeader("Cache-Control", "no-store")
                addHeader("X-Content-Type-Options", "nosniff")
            }
        } catch (error: Exception) {
            Log.e(TAG, "Could not open stored transfer for download", error)
            errorResponse(NanoHTTPD.Response.Status.INTERNAL_ERROR, "DOWNLOAD_FAILED", "The file could not be opened.")
        }
    }

    private fun loadTransfers() {
        val raw = preferences.getString(KEY_TRANSFERS, null) ?: return
        try {
            val records = JSONArray(raw)
            for (index in 0 until records.length()) {
                val item = records.getJSONObject(index)
                val record = TransferRecord(
                    id = item.getString("id"),
                    fileName = item.getString("fileName"),
                    size = item.getLong("size"),
                    sha256 = item.getString("sha256"),
                    createdAt = item.getString("createdAt")
                )
                val file = File(storageDirectory, record.id)
                if (record.id.matches(Regex("[0-9a-fA-F-]{36}")) &&
                    isSafeFileName(record.fileName) &&
                    record.size >= 0L &&
                    record.sha256.matches(Regex("[a-fA-F0-9]{64}")) &&
                    file.isFile && file.length() == record.size
                ) {
                    transfers[record.id] = record
                }
            }
        } catch (error: Exception) {
            Log.e(TAG, "Could not restore Android transfer index", error)
        }
    }

    private fun persistTransfers(): Boolean {
        val records = JSONArray()
        transfers.values.sortedByDescending { it.createdAt }.forEach { records.put(it.toJson()) }
        return preferences.edit().putString(KEY_TRANSFERS, records.toString()).commit()
    }

    private fun persistSessionDigests(): Boolean = preferences.edit()
        .putStringSet(KEY_SESSION_DIGESTS, HashSet(sessionDigests))
        .commit()

    internal data class TransferRecord(
        val id: String,
        val fileName: String,
        val size: Long,
        val sha256: String,
        val createdAt: String
    ) {
        fun toJson() = JSONObject()
            .put("id", id)
            .put("fileName", fileName)
            .put("size", size)
            .put("sha256", sha256)
            .put("createdAt", createdAt)
    }

    private class HostHttpServer(
        private val fingerprint: String,
        private val claimPairing: (NanoHTTPD.IHTTPSession) -> NanoHTTPD.Response,
        private val createPairingRequest: (NanoHTTPD.IHTTPSession) -> NanoHTTPD.Response,
        private val getPairingRequestStatus: (NanoHTTPD.IHTTPSession, String) -> NanoHTTPD.Response,
        private val revokeSession: (NanoHTTPD.IHTTPSession) -> NanoHTTPD.Response,
        private val isAuthorized: (NanoHTTPD.IHTTPSession) -> Boolean,
        private val listTransfers: () -> NanoHTTPD.Response,
        private val receiveTransfer: (NanoHTTPD.IHTTPSession) -> NanoHTTPD.Response,
        private val downloadTransfer: (String) -> NanoHTTPD.Response,
        private val receiveClipboard: (NanoHTTPD.IHTTPSession) -> NanoHTTPD.Response,
        private val updateClipboardSyncSettings: (NanoHTTPD.IHTTPSession) -> NanoHTTPD.Response,
        private val createFileRequest: (NanoHTTPD.IHTTPSession) -> NanoHTTPD.Response,
        private val requestFindPhone: () -> NanoHTTPD.Response
    ) : NanoHTTPD(0) {
        override fun serve(session: IHTTPSession): Response {
            if (session.method == Method.GET && session.uri == "/health") {
                val body = JSONObject()
                    .put("status", "ok")
                    .put("protocolVersion", PROTOCOL_VERSION)
                    .put("deviceType", "android")
                    .put("tlsFingerprint", fingerprint)
                return jsonResponse(Response.Status.OK, body)
            }
            if (session.method == Method.POST && session.uri == "/api/pairing/claim") {
                return claimPairing(session)
            }
            if (session.method == Method.POST && session.uri == "/api/pairing/request") {
                return createPairingRequest(session)
            }
            if (session.method == Method.GET && session.uri.startsWith("/api/pairing/request/")) {
                val requestId = session.uri.removePrefix("/api/pairing/request/")
                if (!requestId.matches(Regex("[0-9a-fA-F-]{36}"))) {
                    return errorResponse(Response.Status.NOT_FOUND, "PAIRING_REQUEST_NOT_FOUND", "The pairing request is invalid.")
                }
                return getPairingRequestStatus(session, requestId)
            }
            if (session.method == Method.POST && session.uri == "/api/pairing/revoke") {
                return revokeSession(session)
            }
            if (session.uri == "/api/presence") {
                if (!isAuthorized(session)) {
                    return errorResponse(Response.Status.UNAUTHORIZED, "UNAUTHORIZED", "A valid paired-device token is required.")
                }
                if (session.method == Method.GET) {
                    return jsonResponse(Response.Status.OK, JSONObject()
                        .put("status", "online")
                        .put("protocolVersion", PROTOCOL_VERSION)
                        .put("deviceType", "android")
                        .put("tlsFingerprint", fingerprint)
                        .put("observedAtUnixMs", System.currentTimeMillis()))
                }
            }
            if (session.uri == "/api/clipboard/settings") {
                if (!isAuthorized(session)) {
                    return errorResponse(Response.Status.UNAUTHORIZED, "UNAUTHORIZED", "A valid paired-device token is required.")
                }
                if (session.method == Method.POST) return updateClipboardSyncSettings(session)
            }
            if (session.uri == "/api/clipboard") {
                if (!isAuthorized(session)) {
                    return errorResponse(Response.Status.UNAUTHORIZED, "UNAUTHORIZED", "A valid paired-device token is required.")
                }
                if (session.method == Method.POST) return receiveClipboard(session)
            }
            if (session.uri == "/api/file-requests") {
                if (!isAuthorized(session)) return errorResponse(Response.Status.UNAUTHORIZED, "UNAUTHORIZED", "A valid paired-device token is required.")
                if (session.method == Method.POST) return createFileRequest(session)
            }
            if (session.uri == "/api/transfers" || session.uri.startsWith("/api/transfers/")) {
                if (!isAuthorized(session)) {
                    return errorResponse(
                        Response.Status.UNAUTHORIZED,
                        "UNAUTHORIZED",
                        "A valid paired-device token is required."
                    )
                }
                if (session.method == Method.GET && session.uri == "/api/transfers") {
                    return listTransfers()
                }
                if (session.method == Method.POST && session.uri == "/api/transfers") {
                    return receiveTransfer(session)
                }
                if (session.method == Method.GET && session.uri.startsWith("/api/transfers/")) {
                    return downloadTransfer(session.uri.removePrefix("/api/transfers/"))
                }
            }
            return errorResponse(
                Response.Status.NOT_FOUND,
                "NOT_FOUND",
                "This Airling endpoint is not available."
            )
        }
    }

    internal data class PairingCode(val value: String, val expiresAtUnixMs: Long)

    companion object {
        private const val TAG = "AirlingAndroidHost"
        private const val KEY_SESSION_DIGESTS = "session_digests"
        private const val KEY_TRANSFERS = "transfers_json"
        private const val PROTOCOL_VERSION = "1"
        private const val PAIRING_CODE_TTL_MS = 3 * 60 * 1000L
        private const val PAIRING_REQUEST_TTL_MS = 2 * 60 * 1000L
        private const val PAIRING_REQUEST_RETENTION_MS = 5 * 60 * 1000L
        private const val MAX_PENDING_PAIRING_REQUESTS = 3
        private const val MAX_PENDING_FILE_REQUESTS = 3
        private const val FILE_REQUEST_TTL_MS = 3 * 60 * 1000L
        private const val MAX_PAIRING_ATTEMPTS_PER_MINUTE = 5
        private const val MAX_PAIRING_BODY_CHARS = 4096
        private const val MAX_CLIPBOARD_TEXT_BYTES = 32 * 1024
        private const val MAX_CLIPBOARD_BODY_BYTES = 40 * 1024
        private const val MAX_FILE_SIZE = 2L * 1024L * 1024L * 1024L

        private val TOO_MANY_REQUESTS_STATUS = object : NanoHTTPD.Response.IStatus {
            override fun getRequestStatus(): Int = 429
            override fun getDescription(): String = "429 Too Many Requests"
        }
        private val TOO_LARGE_STATUS = object : NanoHTTPD.Response.IStatus {
            override fun getRequestStatus(): Int = 413
            override fun getDescription(): String = "413 Payload Too Large"
        }

        private fun sha256(value: String): String =
            MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }

        private fun sha256(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            FileInputStream(file).use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    digest.update(buffer, 0, count)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(it) }
        }

        private fun decodeFileName(headers: Map<String, String>): String? {
            val encoded = headers["x-airling-file-name-utf8"] ?: return null
            if (encoded.isEmpty() || encoded.length > 2040 || encoded.length % 2 != 0 ||
                !encoded.matches(Regex("(?:[a-fA-F0-9]{2})+"))
            ) return null
            return try {
                val bytes = ByteArray(encoded.length / 2) { index ->
                    encoded.substring(index * 2, index * 2 + 2).toInt(16).toByte()
                }
                val decoder = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                decoder.decode(ByteBuffer.wrap(bytes)).toString().takeIf(::isSafeFileName)
            } catch (_: Exception) {
                null
            }
        }

        private fun isSafeFileName(value: String): Boolean =
            value.isNotEmpty() &&
                value.toByteArray(Charsets.UTF_8).size <= 255 &&
                value != "." && value != ".." &&
                !value.contains('/') && !value.contains('\\') &&
                value.none { it.isISOControl() }

        private fun jsonResponse(status: NanoHTTPD.Response.IStatus, body: JSONObject) =
            NanoHTTPD.newFixedLengthResponse(status, "application/json; charset=utf-8", body.toString())
                .apply {
                    addHeader("Cache-Control", "no-store")
                    addHeader("X-Content-Type-Options", "nosniff")
                }

        private fun errorResponse(status: NanoHTTPD.Response.IStatus, code: String, message: String) =
            jsonResponse(status, JSONObject().put("error", JSONObject()
                .put("code", code).put("message", message)))

        private fun rateLimitResponse(): NanoHTTPD.Response =
            jsonResponse(
                TOO_MANY_REQUESTS_STATUS,
                JSONObject().put("error", JSONObject()
                    .put("code", "PAIRING_RATE_LIMITED")
                    .put("message", "Too many pairing attempts. Try again in one minute."))
            )
    }
}
