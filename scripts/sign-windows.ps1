param(
    [Parameter(Mandatory = $true)][string]$FilePath
)

$ErrorActionPreference = "Stop"

$thumbprint = ($env:AIRLING_SIGNING_CERT_THUMBPRINT -replace '\s', '').ToUpperInvariant()
if ([string]::IsNullOrWhiteSpace($thumbprint)) {
    Write-Warning "Airling Windows signing is not configured. Artifact remains unsigned. Set AIRLING_SIGNING_CERT_THUMBPRINT to enable signing."
    exit 0
}

$certificate = Get-ChildItem Cert:\CurrentUser\My, Cert:\LocalMachine\My -ErrorAction SilentlyContinue |
    Where-Object { $_.Thumbprint -eq $thumbprint } |
    Select-Object -First 1

if (-not $certificate) {
    throw "Signing certificate $thumbprint was not found in the Windows certificate store (CurrentUser\My or LocalMachine\My)."
}
if (-not $certificate.HasPrivateKey) {
    throw "Signing certificate $thumbprint does not have an accessible private key."
}
if (-not (Test-Path -LiteralPath $FilePath -PathType Leaf)) {
    throw "Signing input does not exist: $FilePath"
}

$signtool = Get-Command signtool.exe -ErrorAction SilentlyContinue
if (-not $signtool) {
    $sdkRoot = Join-Path ${env:ProgramFiles(x86)} "Windows Kits\10\bin"
    $candidates = @()
    if (Test-Path $sdkRoot) {
        $candidates = Get-ChildItem $sdkRoot -Directory -ErrorAction SilentlyContinue |
            Sort-Object Name -Descending |
            ForEach-Object {
                $candidate = Join-Path $_.FullName "x64\signtool.exe"
                if (Test-Path $candidate) { Get-Item $candidate }
            }
    }
    $signtool = $candidates | Select-Object -First 1
}
if (-not $signtool) {
    throw "signtool.exe was not found. Install the Windows 10/11 SDK signing tools."
}

$timestampUrl = if ($env:AIRLING_SIGNING_TIMESTAMP_URL) {
    $env:AIRLING_SIGNING_TIMESTAMP_URL
} else {
    "http://timestamp.digicert.com"
}

$signtoolPath = if ($signtool.PSObject.Properties.Name -contains "Source" -and $signtool.Source) { $signtool.Source } else { $signtool.FullName }

Write-Host "Signing $(Split-Path -Leaf $FilePath) with certificate $thumbprint"
& $signtoolPath sign /sha1 $thumbprint /s My /fd SHA256 /tr $timestampUrl /td SHA256 /d "Airling" $FilePath
if ($LASTEXITCODE -ne 0) {
    throw "signtool failed to sign $FilePath (exit code $LASTEXITCODE)."
}

& $signtoolPath verify /pa /v $FilePath
if ($LASTEXITCODE -ne 0) {
    throw "Signature verification failed for $FilePath."
}
