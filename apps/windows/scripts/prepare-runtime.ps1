$ErrorActionPreference = "Stop"

$nodeVersion = "24.23.0"
$archiveName = "node-v$nodeVersion-win-x64.zip"
$archiveUrl = "https://nodejs.org/dist/v$nodeVersion/$archiveName"
$archiveSha256 = "7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772"

$windowsRoot = Split-Path -Parent $PSScriptRoot
$tauriRoot = Join-Path $windowsRoot "src-tauri"
$resourcesRoot = Join-Path $tauriRoot "resources"
$serverRoot = Join-Path $windowsRoot "..\server"
$stagedServerRoot = Join-Path $resourcesRoot "airling-server"
$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("airling-node-" + [guid]::NewGuid().ToString("N"))
$archivePath = Join-Path $tempRoot $archiveName

New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null
New-Item -ItemType Directory -Path $resourcesRoot -Force | Out-Null

try {
    Write-Host "Downloading the pinned Node.js $nodeVersion Windows runtime..."
    Invoke-WebRequest -Uri $archiveUrl -OutFile $archivePath
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    $archiveStream = [System.IO.File]::OpenRead($archivePath)
    try {
        $hashBytes = $sha256.ComputeHash($archiveStream)
        $actualHash = [System.BitConverter]::ToString($hashBytes).Replace("-", "").ToLowerInvariant()
    }
    finally {
        $archiveStream.Dispose()
        $sha256.Dispose()
    }
    if ($actualHash -ne $archiveSha256) {
        throw "Node.js archive checksum mismatch. Expected $archiveSha256, received $actualHash."
    }

    $extractRoot = Join-Path $tempRoot "extracted"
    Expand-Archive -Path $archivePath -DestinationPath $extractRoot -Force
    $nodeSource = Join-Path $extractRoot "node-v$nodeVersion-win-x64\node.exe"
    if (-not (Test-Path $nodeSource -PathType Leaf)) {
        throw "The downloaded Node.js archive does not contain node.exe."
    }

    Copy-Item -Path $nodeSource -Destination (Join-Path $resourcesRoot "node.exe") -Force

    if (Test-Path $stagedServerRoot) {
        Remove-Item -Path $stagedServerRoot -Recurse -Force
    }
    New-Item -ItemType Directory -Path (Join-Path $stagedServerRoot "src") -Force | Out-Null
    Copy-Item -Path (Join-Path $serverRoot "package.json") -Destination $stagedServerRoot
    Copy-Item -Path (Join-Path $serverRoot "src\server.mjs") -Destination (Join-Path $stagedServerRoot "src\server.mjs")

    Write-Host "Installing production-only Airling server dependencies..."
    npm install --omit=dev --no-audit --no-fund --prefix $stagedServerRoot
    if ($LASTEXITCODE -ne 0) {
        throw "Could not install the bundled server dependencies."
    }

    $runtimeVersion = (& (Join-Path $resourcesRoot "node.exe") --version).Trim()
    if ($LASTEXITCODE -ne 0 -or $runtimeVersion -ne "v$nodeVersion") {
        throw "The staged Node.js runtime failed its version check."
    }

    Write-Host "Airling server runtime staged successfully ($runtimeVersion)."
}
finally {
    Remove-Item -Path $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
