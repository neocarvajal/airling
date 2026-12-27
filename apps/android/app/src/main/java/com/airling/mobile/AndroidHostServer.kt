package com.airling.mobile

import android.util.Log
import fi.iki.elonen.NanoHTTPD
import java.security.SecureRandom
import javax.net.ssl.SSLContext

/**
 * Minimal HTTPS listener for the native Android host.
 *
 * It intentionally exposes only a health endpoint in this first slice.
 * Pairing, authenticated transfer routes, event streaming, and mDNS endpoint
 * publication are added in later slices; callers must not advertise this
 * listener as a connectable Airling host yet.
 */
internal class AndroidHostServer(
    private val identity: AndroidTlsIdentity
) {
    private var httpd: HostHttpServer? = null

    @Synchronized
    fun start(): Int {
        httpd?.let { running ->
            if (running.isAlive) return running.listeningPort
            httpd = null
        }

        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(identity.keyManagers, null, SecureRandom())

        val server = HostHttpServer(identity.sha256Fingerprint())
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
    fun stop() {
        val server = httpd ?: return
        httpd = null
        server.stop()
        Log.i(TAG, "Android HTTPS listener stopped")
    }

    @Synchronized
    fun isRunning(): Boolean = httpd?.isAlive == true

    private class HostHttpServer(
        private val fingerprint: String
    ) : NanoHTTPD(0) {
        override fun serve(session: IHTTPSession): Response {
            if (session.method == Method.GET && session.uri == "/health") {
                val body = """{"status":"ok","protocolVersion":"1","deviceType":"android","tlsFingerprint":"$fingerprint"}"""
                return newFixedLengthResponse(
                    Response.Status.OK,
                    "application/json; charset=utf-8",
                    body
                ).apply {
                    addHeader("Cache-Control", "no-store")
                    addHeader("X-Content-Type-Options", "nosniff")
                }
            }
            return newFixedLengthResponse(
                Response.Status.NOT_FOUND,
                "application/json; charset=utf-8",
                """{"error":{"code":"NOT_FOUND","message":"This Airling endpoint is not available yet."}}"""
            ).apply {
                addHeader("Cache-Control", "no-store")
                addHeader("X-Content-Type-Options", "nosniff")
            }
        }
    }

    companion object {
        private const val TAG = "AirlingAndroidHost"
    }
}
