# Windows Code Signing

Airling supports local Authenticode signing for Windows builds. Signing is optional for development builds, but public Windows distribution should use a trusted, publicly trusted code-signing certificate. A self-signed certificate does not establish public trust and is not a Smart App Control workaround.

## What gets signed

When signing is configured, Tauri invokes `scripts/sign-windows.ps1` for the Windows application and installer binaries. The Windows build script also signs the bundled Node.js sidecar when it does not already have a valid Authenticode signature, then verifies the application executable, NSIS installer, and MSI installer against the configured certificate.

The build remains local. No certificate, private key, password, or signing secret belongs in Git or GitHub Releases.

## 1. Obtain a code-signing certificate

Purchase or provision a code-signing certificate from a trusted certificate authority that supports Windows Authenticode signing. Follow that provider's current identity-validation, key-storage, and signing instructions. Certificate availability and issuance requirements vary by country and provider.

Prefer a hardware-backed key, token, HSM, or the provider's managed signing service when available. If the provider supplies a PFX, store it outside the repository and protect its password. Never commit the PFX or password.

## 2. Install the certificate for the current Windows user

For a PFX stored outside the repository, open PowerShell and run:

```powershell
$pfxPath = "$HOME\Documents\AirlingSigning\airling-code-signing.pfx"
$pfxPassword = Read-Host "PFX password" -AsSecureString
$certificate = Import-PfxCertificate -FilePath $pfxPath -CertStoreLocation Cert:\CurrentUser\My -Password $pfxPassword
$certificate | Select-Object Subject, Thumbprint, NotAfter, HasPrivateKey
```

Keep the private key in the Windows certificate store or provider-managed key storage. The build script selects the certificate by thumbprint from `Cert:\CurrentUser\My`.

## 3. Configure the local build environment

Set the thumbprint returned above as a Windows user environment variable:

```powershell
$thumbprint = "PASTE_CERTIFICATE_THUMBPRINT_HERE"
[Environment]::SetEnvironmentVariable("AIRLING_SIGNING_CERT_THUMBPRINT", $thumbprint, "User")
[Environment]::SetEnvironmentVariable("AIRLING_SIGNING_TIMESTAMP_URL", "http://timestamp.digicert.com", "User")
```

Use the timestamp URL recommended by your certificate provider. Close and reopen PowerShell/WSL terminals after setting user variables so new build processes inherit the updated environment.

The signing process uses SHA-256 and a trusted timestamp. The certificate must be valid, include an accessible private key, and be authorized for code signing. The Windows 10/11 SDK `signtool.exe` must be installed.

## 4. Build and verify

From WSL Ubuntu:

```bash
cd ~/airling
git pull --ff-only origin main
pnpm windows:installer
```

If signing is configured, the build fails rather than silently producing unsigned release artifacts when the certificate, private key, SignTool, signing operation, or signature verification is unavailable. It verifies the application executable and every EXE/MSI installer produced by the bundle.

To inspect a resulting file manually in PowerShell:

```powershell
Get-AuthenticodeSignature "C:\path\to\Airling-installer.exe" |
    Format-List Status, StatusMessage, SignerCertificate
```

A valid signature confirms the file's publisher and integrity. It does not guarantee that Smart App Control or SmartScreen will immediately allow a newly published application. Microsoft reputation may take time to build; EV certificates no longer receive an automatic reputation shortcut. Keep using the same certificate for future releases where possible.

## Unsigned development builds

If `AIRLING_SIGNING_CERT_THUMBPRINT` is not configured, the build can still be used for local development, but its Windows artifacts remain unsigned and may be blocked by Smart App Control. Do not ask end users to disable Smart App Control. Do not use self-signed certificates as a public-distribution substitute.
