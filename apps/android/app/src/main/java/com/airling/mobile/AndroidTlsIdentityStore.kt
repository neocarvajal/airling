package com.airling.mobile

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.spec.ECGenParameterSpec
import java.util.Date
import javax.net.ssl.KeyManager
import javax.net.ssl.KeyManagerFactory
import java.security.cert.X509Certificate
import javax.security.auth.x500.X500Principal

/**
 * Stable server identity for the Android host.
 *
 * The private key is generated and retained by Android Keystore. Only the
 * public X.509 certificate is exposed so a pairing flow can display/pin its
 * SHA-256 fingerprint.
 */
internal data class AndroidTlsIdentity(
    val certificate: X509Certificate,
    val keyManagers: Array<KeyManager>
) {
    fun sha256Fingerprint(): String =
        MessageDigest.getInstance("SHA-256")
            .digest(certificate.encoded)
            .joinToString(":") { "%02X".format(it) }
}

internal object AndroidTlsIdentityStore {
    // v2 forces regeneration because the original key was not authorized for
    // the raw-digest signing operation used by Android's TLS stack.
    private const val KEY_ALIAS = "airling.android.host.tls.v2"
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val KEY_ALGORITHM = "EC"
    private const val CURVE = "secp256r1"
    private const val CERTIFICATE_VALIDITY_YEARS = 10L

    @Synchronized
    fun loadOrCreate(): AndroidTlsIdentity {
        val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        var privateKey = keyStore.getKey(KEY_ALIAS, null) as? java.security.PrivateKey
        var certificate = keyStore.getCertificate(KEY_ALIAS) as? X509Certificate

        if (privateKey == null || certificate == null || !isUsable(certificate)) {
            if (keyStore.containsAlias(KEY_ALIAS)) keyStore.deleteEntry(KEY_ALIAS)
            generateKeyPair()
            keyStore.load(null)
            privateKey = keyStore.getKey(KEY_ALIAS, null) as? java.security.PrivateKey
            certificate = keyStore.getCertificate(KEY_ALIAS) as? X509Certificate
        }

        requireNotNull(privateKey) {
            "Android Keystore did not return the Airling TLS private key."
        }
        val publicCertificate = requireNotNull(certificate) {
            "Android Keystore did not return the Airling TLS certificate."
        }
        check(isUsable(publicCertificate)) {
            "The Airling Android TLS certificate is not currently valid."
        }

        // Initialize directly from AndroidKeyStore. Keystore-backed private
        // keys are non-exportable and cannot be copied into a software keystore.
        val keyManagerFactory = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm())
        keyManagerFactory.init(keyStore, null)

        return AndroidTlsIdentity(
            certificate = publicCertificate,
            keyManagers = keyManagerFactory.keyManagers
        )
    }

    private fun generateKeyPair() {
        val now = System.currentTimeMillis()
        val generator = KeyPairGenerator.getInstance(KEY_ALGORITHM, KEYSTORE_PROVIDER)
        generator.initialize(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec(CURVE))
                // TLS stacks calculate the transcript digest themselves and
                // ask Android Keystore to sign the pre-digested input.
                .setDigests(KeyProperties.DIGEST_NONE)
                .setCertificateSubject(X500Principal("CN=Airling Android Host"))
                .setCertificateSerialNumber(BigInteger.valueOf(now.coerceAtLeast(1L)))
                .setCertificateNotBefore(Date(now - 24L * 60L * 60L * 1000L))
                .setCertificateNotAfter(Date(now + CERTIFICATE_VALIDITY_YEARS * 365L * 24L * 60L * 60L * 1000L))
                .build()
        )
        generator.generateKeyPair()
    }

    private fun isUsable(certificate: X509Certificate): Boolean = try {
        certificate.checkValidity()
        certificate.publicKey.algorithm.equals(KEY_ALGORITHM, ignoreCase = true)
    } catch (_: Exception) {
        false
    }
}
