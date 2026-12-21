param(
    [Parameter(Mandatory = $true)][string]$RepositoryRoot
)

$ErrorActionPreference = "Stop"
$windowsRoot = Join-Path (Resolve-Path $RepositoryRoot).Path "apps\windows"

$nodeVersion = "24.23.0"
$archiveName = "node-v$nodeVersion-win-x64.zip"
$archiveUrl = "https://nodejs.org/dist/v$nodeVersion/$archiveName"
$archiveSha256 = "7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772"

$tauriRoot = Join-Path $windowsRoot "src-tauri"
$resourcesRoot = Join-Path $tauriRoot "resources"
$serverRoot = Join-Path $windowsRoot "..\server"
$stagedServerRoot = Join-Path $resourcesRoot "airling-server"
$cacheRoot = Join-Path $env:LOCALAPPDATA "Airling\BuildCache"
$nodeCacheRoot = Join-Path $cacheRoot "node-v$nodeVersion-win-x64"
$cachedNodeExe = Join-Path $nodeCacheRoot "node.exe"
$serverPackageJson = Join-Path $serverRoot "package.json"
$serverHash = (Get-FileHash -Path $serverPackageJson -Algorithm SHA256).Hash.ToLowerInvariant()
$serverCacheRoot = Join-Path $cacheRoot "server-$serverHash"
$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("airling-node-" + [guid]::NewGuid().ToString("N"))
$archivePath = Join-Path $tempRoot $archiveName

New-Item -ItemType Directory -Path $cacheRoot -Force | Out-Null
New-Item -ItemType Directory -Path $resourcesRoot -Force | Out-Null
New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null

try {
    $cachedVersion = $null
    if (Test-Path $cachedNodeExe) {
        $cachedVersion = (& $cachedNodeExe --version).Trim()
    }

    if ($cachedVersion -eq "v$nodeVersion") {
        Write-Host "Reusing cached Node.js $nodeVersion runtime."
    }
    else {
        Write-Host "Downloading and validating Node.js $nodeVersion for the build cache..."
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

        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip = [System.IO.Compression.ZipFile]::OpenRead($archivePath)
        try {
            $nodeEntry = $zip.GetEntry("node-v$nodeVersion-win-x64/node.exe")
            if ($null -eq $nodeEntry) {
                throw "The downloaded Node.js archive does not contain node.exe."
            }
            New-Item -ItemType Directory -Path $nodeCacheRoot -Force | Out-Null
            $nodeOutput = [System.IO.File]::Create($cachedNodeExe)
            $nodeInput = $nodeEntry.Open()
            try {
                $nodeInput.CopyTo($nodeOutput)
            }
            finally {
                $nodeInput.Dispose()
                $nodeOutput.Dispose()
            }
        }
        finally {
            $zip.Dispose()
        }

        if ((& $cachedNodeExe --version).Trim() -ne "v$nodeVersion") {
            throw "Cached Node.js runtime failed its version check."
        }
    }

    if (-not (Test-Path (Join-Path $serverCacheRoot "node_modules"))) {
        Write-Host "Installing production-only server dependencies into the persistent build cache..."
        if (Test-Path $serverCacheRoot) {
            Remove-Item -Path $serverCacheRoot -Recurse -Force
        }
        New-Item -ItemType Directory -Path $serverCacheRoot -Force | Out-Null
        Copy-Item -Path $serverPackageJson -Destination $serverCacheRoot
        npm install --omit=dev --no-audit --no-fund --prefix $serverCacheRoot
        if ($LASTEXITCODE -ne 0) {
            throw "Could not install the bundled server dependencies."
        }
    }
    else {
        Write-Host "Reusing cached Airling server production dependencies."
    }

    if (Test-Path $stagedServerRoot) {
        Remove-Item -Path $stagedServerRoot -Recurse -Force
    }
    New-Item -ItemType Directory -Path (Join-Path $stagedServerRoot "src") -Force | Out-Null
    Copy-Item -Path $serverPackageJson -Destination $stagedServerRoot
    Write-Host "Staging the current Airling server source from the repository."
    $serverSource = Join-Path $serverRoot "src\server.mjs"
    $stagedServerSource = Join-Path $stagedServerRoot "src\server.mjs"
    Copy-Item -Path $serverSource -Destination $stagedServerSource
    $sourceHash = (Get-FileHash -Path $serverSource -Algorithm SHA256).Hash
    $stagedHash = (Get-FileHash -Path $stagedServerSource -Algorithm SHA256).Hash
    if ($sourceHash -ne $stagedHash) {
        throw "The staged Airling server source does not match the repository."
    }
    Copy-Item -Path (Join-Path $serverCacheRoot "node_modules") -Destination $stagedServerRoot -Recurse
    Copy-Item -Path $cachedNodeExe -Destination (Join-Path $resourcesRoot "node.exe") -Force

    $runtimeVersion = (& (Join-Path $resourcesRoot "node.exe") --version).Trim()
    if ($LASTEXITCODE -ne 0 -or $runtimeVersion -ne "v$nodeVersion") {
        throw "The staged Node.js runtime failed its version check."
    }

    Write-Host "Airling server runtime staged successfully ($runtimeVersion)."
    Write-Host "Persistent build cache: $cacheRoot"
}
finally {
    Remove-Item -Path $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
