# Android Client

The Android client is a native Kotlin application. The first milestone implements secure QR pairing with the Windows host.

## Pairing flow

1. Scan the pairing QR displayed by the Windows host.
2. Validate the payload type, protocol version, expiry, certificate encoding, and SHA-256 fingerprint.
3. Discover the matching Airling service through Android Network Service Discovery.
4. Validate the service TXT metadata, service name, and port against the scanned payload.
5. Claim the one-time code over HTTPS using the scanned certificate as an explicit trust anchor.
6. Encrypt the returned bearer token, pinned certificate, and host identity using AES-GCM with a non-exportable Android Keystore key.

The OkHttp default hostname verifier remains enabled. The custom trust manager pins the exact certificate and checks its validity period; TLS hostname verification separately checks the certificate SAN against the discovered IPv4 address. mDNS is discovery only and is never treated as authentication.

The QR contains only public pairing material and a short-lived code. It never contains the host private key.

## Development

Open this directory in Android Studio or build it with Gradle 8.11.1 and JDK 17:

    gradle --no-daemon assembleDebug

The Android client supports QR scanning, a bounded mDNS discovery window, certificate pinning, HTTPS pairing, encrypted session persistence, automatic session restoration, authenticated transfer listing, streaming file uploads, and verified streaming downloads. After the first successful pairing, the app restores its session on launch without another QR scan. It first tries the last known host address, then rediscovers the same mDNS service if the address changed; the pinned certificate is still required to authenticate the host. The Available to receive switch controls the live event connection and can be turned off without deleting the pairing. After selecting a file, the user can swipe it upward with a velocity-based launch gesture; a conventional Send a file action remains available for accessibility. The launch surface animates the file leaving the phone, while the paired Windows client animates newly received transfer events. Uploads calculate SHA-256 before sending and the host response is checked against the original file metadata. Downloads are written to a temporary file and checked for the advertised size and SHA-256 before being copied to the user-selected destination. The current resolver selects private IPv4 addresses because the generated host certificate advertises those addresses as IP subject alternative names. Android keeps an authenticated, certificate-pinned WebSocket open while the transfer screen is active. Incoming transfers from Windows trigger a highlighted arrival row and refresh automatically; the connection retries after interruptions and closes when the activity is destroyed. Background transfer delivery after the app is fully stopped remains a future milestone.
