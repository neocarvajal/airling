package com.airling.mobile

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.BufferedSink
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

internal data class AirlingTransfer(
    val id: String,
    val fileName: String,
    val size: Long,
    val sha256: String,
    val createdAt: String
)

internal class TransferClient(
    private val host: String,
    private val port: Int,
    certificate: X509Certificate,
    private val token: String
) {
    private val http: OkHttpClient
    private val activeCall = AtomicReference<Call?>(null)
    private val cancellationRequested = AtomicBoolean(false)

    init {
        val trustManager = PinnedTrustManager(certificate)
        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(null, arrayOf(trustManager), SecureRandom())
        http = OkHttpClient.Builder()
            .sslSocketFactory(sslContext.socketFactory, trustManager)
            .build()
    }

    fun beginUploadPreparation() {
        cancellationRequested.set(false)
    }

    fun beginDownloadPreparation() {
        cancellationRequested.set(false)
    }

    fun cancelActiveTransfer(): Boolean {
        // Cancellation can be requested while an upload is still hashing the
        // selected document, before OkHttp has created its active Call.
        cancellationRequested.set(true)
        activeCall.get()?.cancel()
        return true
    }

    fun consumeCancellation(): Boolean = cancellationRequested.getAndSet(false)

    fun listenEvents(
        onTransferCreated: (AirlingTransfer) -> Unit,
        onConnected: () -> Unit,
        onDisconnected: (String?) -> Unit
    ): WebSocket {
        val request = Request.Builder()
            .url("wss://$host:$port/api/events")
            .header("Sec-WebSocket-Protocol", "airling, bearer.$token")
            .build()
        return http.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                onConnected()
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                try {
                    val event = JSONObject(text)
                    if (event.optString("protocolVersion") != "1" ||
                        event.optString("type") != "transfer.created"
                    ) return
                    val item = event.optJSONObject("transfer") ?: return
                    onTransferCreated(
                        AirlingTransfer(
                            item.getString("id"),
                            item.getString("fileName"),
                            item.getLong("size"),
                            item.getString("sha256"),
                            item.getString("createdAt")
                        )
                    )
                } catch (_: Exception) {
                    // Ignore malformed or unsupported event payloads.
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                onDisconnected(reason.takeIf { it.isNotBlank() })
            }

            override fun onFailure(webSocket: WebSocket, error: Throwable, response: Response?) {
                onDisconnected(error.message)
            }
        })
    }

    fun notifyEdgeTransferStarted(fileName: String) {
        require(fileName.isNotBlank() && fileName.toByteArray(Charsets.UTF_8).size <= 255 &&
            !fileName.contains('/') && !fileName.contains('\\') && fileName.none { it.isISOControl() }) {
            "The selected file name is not supported."
        }
        val request = Request.Builder()
            .url(baseUrl() + "/api/edge-transfer/start")
            .header("Authorization", "Bearer $token")
            .post(JSONObject().put("fileName", fileName).toString()
                .toRequestBody("application/json; charset=utf-8".toMediaType()))
            .build()
        http.newCall(request).execute().use { response ->
            if (response.code == 401) throw IllegalStateException("Your Airling session expired. Pair this device again.")
            if (!response.isSuccessful) throw IllegalStateException("The host could not prepare the Edge Transfer animation.")
        }
    }

    fun notifyEdgeTransferUpdate(fileName: String, y: Float, progress: Float, phase: String, side: String) {
        require(fileName.isNotBlank() && fileName.toByteArray(Charsets.UTF_8).size <= 255 &&
            !fileName.contains('/') && !fileName.contains('\\') && fileName.none { it.isISOControl() }) {
            "The selected file name is not supported."
        }
        require(y.isFinite() && y in 0f..1f && progress.isFinite() && progress in 0f..1f &&
            phase in setOf("drag", "drop", "cancel") && side in setOf("left", "right")) {
            "The Edge Transfer position is invalid."
        }
        val body = JSONObject()
            .put("fileName", fileName)
            .put("y", y.toDouble())
            .put("progress", progress.toDouble())
            .put("phase", phase)
            .put("side", side)
        val request = Request.Builder()
            .url(baseUrl() + "/api/edge-transfer/update")
            .header("Authorization", "Bearer $token")
            .post(body.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
            .build()
        http.newCall(request).execute().use { response ->
            if (response.code == 401) throw IllegalStateException("Your Airling session expired. Pair this device again.")
            if (!response.isSuccessful) throw IllegalStateException("The host could not update the Edge Transfer animation.")
        }
    }

    fun sendClipboardText(text: String) {
        require(text.isNotBlank() && text.toByteArray(Charsets.UTF_8).size <= 32 * 1024 &&
            text.none { it.isISOControl() && it !in setOf('\n', '\r', '\t') }) {
            "Clipboard text is empty, too large, or contains unsupported control characters."
        }
        val request = Request.Builder()
            .url(baseUrl() + "/api/clipboard")
            .header("Authorization", "Bearer $token")
            .post(JSONObject().put("text", text).toString()
                .toRequestBody("application/json; charset=utf-8".toMediaType()))
            .build()
        http.newCall(request).execute().use { response ->
            if (response.code == 401) throw IllegalStateException("Your Airling session expired. Pair this device again.")
            if (!response.isSuccessful) throw IllegalStateException("Could not sync clipboard text (HTTP ${response.code}).")
        }
    }

    fun sendNotification(
        packageName: String,
        appName: String,
        title: String,
        text: String,
        postedAtUnixMs: Long
    ) {
        require(packageName.length in 3..180 && appName.isNotBlank() && appName.toByteArray(Charsets.UTF_8).size <= 480 &&
            title.toByteArray(Charsets.UTF_8).size <= 1600 && text.toByteArray(Charsets.UTF_8).size <= 6000 &&
            (title.isNotBlank() || text.isNotBlank())) {
            "The notification content is not valid for sharing."
        }
        val payload = JSONObject()
            .put("packageName", packageName)
            .put("appName", appName)
            .put("title", title)
            .put("text", text)
            .put("postedAtUnixMs", postedAtUnixMs)
        val request = Request.Builder()
            .url(baseUrl() + "/api/notifications")
            .header("Authorization", "Bearer $token")
            .post(payload.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
            .build()
        http.newCall(request).execute().use { response ->
            if (response.code == 401) throw IllegalStateException("Your Airling session expired. Pair this device again.")
            if (!response.isSuccessful) throw IllegalStateException("Could not forward notification (HTTP " + response.code + ").")
        }
    }

    fun listTransfers(): List<AirlingTransfer> {
        if (cancellationRequested.get()) throw IllegalStateException("Transfer cancelled.")
        val request = Request.Builder()
            .url(baseUrl() + "/api/transfers")
            .header("Authorization", "Bearer $token")
            .get()
            .build()
        http.newCall(request).execute().use { response ->
            if (response.code == 401) throw IllegalStateException("Your Airling session expired. Pair this device again.")
            if (!response.isSuccessful) throw IllegalStateException("Could not load transfers (HTTP ${response.code}).")
            val json = JSONObject(response.body?.string() ?: "{}")
            require(json.optString("protocolVersion") == "1") { "The host uses an unsupported transfer protocol." }
            val items = json.optJSONArray("transfers") ?: throw IllegalStateException("The host returned an invalid transfer list.")
            return (0 until items.length()).map { index ->
                val item = items.getJSONObject(index)
                AirlingTransfer(
                    id = item.getString("id"),
                    fileName = item.getString("fileName"),
                    size = item.getLong("size"),
                    sha256 = item.getString("sha256"),
                    createdAt = item.getString("createdAt")
                )
            }
        }
    }

    fun upload(
        context: Context,
        uri: Uri,
        preparationProgress: (Long, Long) -> Unit,
        progress: (Long, Long) -> Unit
    ): AirlingTransfer {
        val resolver = context.contentResolver
        if (cancellationRequested.get()) throw IOException("Transfer cancelled.")
        val metadata = resolver.query(uri, null, null, null, null)?.use { cursor ->
            if (!cursor.moveToFirst()) throw IllegalStateException("Could not read the selected file.")
            val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
            val name = if (nameIndex >= 0) cursor.getString(nameIndex) else null
            val size = if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) cursor.getLong(sizeIndex) else null
            name to size
        } ?: throw IllegalStateException("Could not read the selected file details.")
        val fileName = metadata.first?.takeIf { it.isNotBlank() } ?: "shared-file"
        require(fileName.toByteArray(Charsets.UTF_8).size <= 255 &&
            !fileName.contains('/') && !fileName.contains('\\') &&
            fileName.none { it.isISOControl() }) { "The selected file name is not supported." }
        val size = metadata.second ?: throw IllegalStateException("The selected file does not report a known size.")
        require(size in 0..MAX_FILE_SIZE) { "Airling supports files up to 2 GB." }
        if (cancellationRequested.get()) throw IOException("Transfer cancelled.")

        val digest = MessageDigest.getInstance("SHA-256")
        var prepared = 0L
        resolver.openInputStream(uri)?.use { input ->
            val buffer = ByteArray(1024 * 1024)
            preparationProgress(0L, size)
            while (true) {
                if (cancellationRequested.get()) throw IOException("Transfer cancelled.")
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
                prepared += count
                preparationProgress(prepared.coerceAtMost(size), size)
            }
        } ?: throw IllegalStateException("Could not open the selected file.")
        if (cancellationRequested.get()) throw IOException("Transfer cancelled.")
        require(prepared == size) { "The selected file changed while it was being prepared." }
        val hash = digest.digest().joinToString("") { "%02x".format(it) }

        val body = object : RequestBody() {
            override fun contentType() = "application/octet-stream".toMediaType()
            override fun contentLength() = size
            override fun writeTo(sink: BufferedSink) {
                resolver.openInputStream(uri)?.use { input ->
                    val buffer = ByteArray(64 * 1024)
                    var sent = 0L
                    while (true) {
                        if (cancellationRequested.get()) throw IOException("Transfer cancelled.")
                        val count = input.read(buffer)
                        if (count < 0) break
                        sink.write(buffer, 0, count)
                        sent += count
                        progress(sent, size)
                    }
                    require(sent == size) { "The selected file changed while it was being uploaded." }
                } ?: throw IllegalStateException("Could not reopen the selected file.")
            }
        }
        val request = Request.Builder()
            .url(baseUrl() + "/api/transfers")
            .header("Authorization", "Bearer $token")
            .header("X-Airling-File-Name-Utf8", fileName.toByteArray(Charsets.UTF_8).joinToString("") { "%02x".format(it.toInt() and 0xff) })
            .header("X-Airling-File-Size", size.toString())
            .header("X-Airling-SHA256", hash)
            .post(body)
            .build()
        val call = http.newCall(request)
        activeCall.set(call)
        if (cancellationRequested.get()) call.cancel()
        try {
            call.execute().use { response ->
                if (response.code == 401) throw IllegalStateException("Your Airling session expired. Pair this device again.")
                if (!response.isSuccessful) {
                    val errorJson = try { JSONObject(response.body?.string() ?: "{}") } catch (_: Exception) { JSONObject() }
                    val message = errorJson.optJSONObject("error")?.optString("message")?.takeIf { it.isNotBlank() }
                    throw IllegalStateException(message ?: "The host rejected the upload (HTTP ${response.code}).")
                }
                val json = JSONObject(response.body?.string() ?: "{}")
                require(json.optString("protocolVersion") == "1") { "The host returned an unsupported transfer protocol." }
                val item = json.getJSONObject("transfer")
                val transfer = AirlingTransfer(
                    item.getString("id"), item.getString("fileName"), item.getLong("size"),
                    item.getString("sha256"), item.getString("createdAt")
                )
                require(transfer.fileName == fileName && transfer.size == size && transfer.sha256 == hash) {
                    "The host did not confirm the uploaded file integrity."
                }
                return transfer
            }
        } catch (error: IOException) {
            if (cancellationRequested.get()) throw IllegalStateException("Transfer cancelled.")
            throw error
        } finally {
            activeCall.compareAndSet(call, null)
        }
    }

    fun download(transfer: AirlingTransfer, destination: File, progress: (Long, Long) -> Unit) {
        require(transfer.id.matches(Regex("[0-9a-fA-F-]{36}"))) { "The transfer identifier is invalid." }
        val request = Request.Builder()
            .url(baseUrl() + "/api/transfers/${transfer.id}")
            .header("Authorization", "Bearer $token")
            .get()
            .build()
        val call = http.newCall(request)
        activeCall.set(call)
        if (cancellationRequested.get()) call.cancel()
        try {
            call.execute().use { response ->
                if (response.code == 401) throw IllegalStateException("Your Airling session expired. Pair this device again.")
                if (!response.isSuccessful) throw IllegalStateException("Could not download this file (HTTP ${response.code}).")
                val body = response.body ?: throw IllegalStateException("The host returned an empty file.")
                require(body.contentLength() == transfer.size) { "The downloaded file size does not match its metadata." }
                require(response.header("X-Airling-SHA256")?.equals(transfer.sha256, true) == true) {
                    "The host checksum does not match the transfer metadata."
                }
                val digest = MessageDigest.getInstance("SHA-256")
                var received = 0L
                FileOutputStream(destination).use { output ->
                    body.byteStream().use { input ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            if (cancellationRequested.get()) throw IOException("Transfer cancelled.")
                            val count = input.read(buffer)
                            if (count < 0) break
                            output.write(buffer, 0, count)
                            digest.update(buffer, 0, count)
                            received += count
                            progress(received, transfer.size)
                        }
                        output.fd.sync()
                    }
                }
                val actualHash = digest.digest().joinToString("") { "%02x".format(it) }
                require(received == transfer.size && actualHash.equals(transfer.sha256, true)) {
                    destination.delete()
                    "The downloaded file failed its size or SHA-256 integrity check."
                }
            }
        } catch (error: IOException) {
            destination.delete()
            if (cancellationRequested.get()) {
                throw IllegalStateException("Transfer cancelled.")
            }
            throw error
        } catch (error: Exception) {
            // Never leave an unverified partial file at the caller's destination.
            destination.delete()
            throw error
        } finally {
            activeCall.compareAndSet(call, null)
        }
    }

    private fun baseUrl() = "https://$host:$port"

    private class PinnedTrustManager(private val pinned: X509Certificate) : X509TrustManager {
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
            throw CertificateException("Client certificates are not accepted.")
        }
        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
            val leaf = chain?.firstOrNull() ?: throw CertificateException("The host sent no TLS certificate.")
            leaf.checkValidity()
            if (!leaf.encoded.contentEquals(pinned.encoded)) {
                throw CertificateException("The host certificate does not match the paired device.")
            }
        }
        override fun getAcceptedIssuers() = arrayOf(pinned)
    }

    companion object {
        private const val MAX_FILE_SIZE = 2L * 1024L * 1024L * 1024L
    }
}
