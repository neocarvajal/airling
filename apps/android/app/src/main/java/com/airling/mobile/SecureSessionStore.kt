package com.airling.mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class StoredAirlingSession(
    val host: String,
    val port: Int,
    val serviceName: String,
    val certificateDer: ByteArray,
    val token: String
)

internal object SecureSessionStore {
    private const val PREFS = "airling_secure_session"
    private const val ENTRY = "encrypted_session"
    private const val KEY_ALIAS = "airling.session.encryption.v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"

    fun save(context: Context, session: StoredAirlingSession) {
        val payload = JSONObject()
            .put("host", session.host)
            .put("port", session.port)
            .put("serviceName", session.serviceName)
            .put("certificateDer", Base64.encodeToString(session.certificateDer, Base64.NO_WRAP))
            .put("token", session.token)
            .toString().toByteArray(Charsets.UTF_8)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val encrypted = cipher.doFinal(payload)
        val stored = ByteArray(cipher.iv.size + encrypted.size)
        System.arraycopy(cipher.iv, 0, stored, 0, cipher.iv.size)
        System.arraycopy(encrypted, 0, stored, cipher.iv.size, encrypted.size)
        check(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().putString(ENTRY, Base64.encodeToString(stored, Base64.NO_WRAP)).commit()) {
            "Could not save the encrypted Airling session."
        }
    }

    fun load(context: Context): StoredAirlingSession? {
        val encoded = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(ENTRY, null) ?: return null
        val stored = Base64.decode(encoded, Base64.NO_WRAP)
        require(stored.size > 28) { "The saved Airling session is incomplete." }
        val iv = stored.copyOfRange(0, 12)
        val encrypted = stored.copyOfRange(12, stored.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
        val json = JSONObject(String(cipher.doFinal(encrypted), Charsets.UTF_8))
        val host = json.getString("host")
        val port = json.getInt("port")
        val serviceName = json.getString("serviceName")
        val certificate = Base64.decode(json.getString("certificateDer"), Base64.NO_WRAP)
        val token = json.getString("token")
        require(host.isNotBlank() && port in 1..65535 && serviceName.isNotBlank() && certificate.isNotEmpty() && token.isNotBlank()) {
            "The saved Airling session is invalid."
        }
        return StoredAirlingSession(host, port, serviceName, certificate, token)
    }

    fun clear(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(ENTRY).commit()
    }

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build()
        )
        return generator.generateKey()
    }
}
