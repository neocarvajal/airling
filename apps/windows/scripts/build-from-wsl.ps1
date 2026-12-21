param(
    [Parameter(Mandatory = $true)][string]$RepositoryRoot,
    [Parameter(Mandatory = $true)][string]$OutputDirectory
)

$ErrorActionPreference = "Stop"

# WSL-launched PowerShell may not inherit Windows user-scoped signing variables.
foreach ($variableName in @("AIRLING_SIGNING_CERT_THUMBPRINT", "AIRLING_SIGNING_TIMESTAMP_URL")) {
    if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($variableName, "Process"))) {
        $userValue = [Environment]::GetEnvironmentVariable($variableName, "User")
        if (-not [string]::IsNullOrWhiteSpace($userValue)) {
            [Environment]::SetEnvironmentVariable($variableName, $userValue, "Process")
        }
    }
}
$RepositoryRoot = (Resolve-Path $RepositoryRoot).Path
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null

# WSL-launched non-interactive PowerShell may not inherit the interactive PATH.
$pnpmDirectories = @(
    $env:PNPM_HOME,
    (Join-Path $env:APPDATA "npm"),
    (Join-Path $env:LOCALAPPDATA "pnpm"),
    (Join-Path $env:ProgramFiles "nodejs")
) | Where-Object { $_ -and (Test-Path $_) }

foreach ($directory in $pnpmDirectories) {
    if (($env:PATH -split ';') -notcontains $directory) {
        $env:PATH = "$directory;$env:PATH"
    }
}

$pnpmCommand = Get-Command "pnpm.cmd" -ErrorAction SilentlyContinue
if (-not $pnpmCommand) {
    throw "pnpm.cmd was not found in Windows. Install pnpm on Windows and ensure its installation directory is in PATH/PNPM_HOME."
}

Write-Host "Using pnpm: $($pnpmCommand.Source)"

Push-Location $RepositoryRoot
try {
    Write-Host ""
    Write-Host "=== INSTALLING / VALIDATING WORKSPACE DEPENDENCIES ==="
    & $pnpmCommand.Source install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) {
        throw "pnpm install failed with exit code $LASTEXITCODE."
    }

    Write-Host ""
    Write-Host "=== PREPARING BUNDLED WINDOWS RUNTIME (PERSISTENT CACHE) ==="
    $runtimeScript = Join-Path $RepositoryRoot "apps\windows\scripts\prepare-runtime.ps1"
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $runtimeScript -RepositoryRoot $RepositoryRoot
    if ($LASTEXITCODE -ne 0) {
        throw "Windows runtime preparation failed with exit code $LASTEXITCODE."
    }

    $signingThumbprint = ($env:AIRLING_SIGNING_CERT_THUMBPRINT -replace '\s', '').ToUpperInvariant()
    $nodeRuntime = Join-Path $RepositoryRoot "apps\windows\src-tauri\resources\node.exe"
    if (-not [string]::IsNullOrWhiteSpace($signingThumbprint)) {
        $nodeSignature = Get-AuthenticodeSignature -FilePath $nodeRuntime
        if ($nodeSignature.Status -eq "NotSigned") {
            $signScript = Join-Path $RepositoryRoot "scripts\sign-windows.ps1"
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $signScript $nodeRuntime
            if ($LASTEXITCODE -ne 0) {
                throw "Could not sign the bundled Node.js runtime."
            }
        }
        elseif ($nodeSignature.Status -ne "Valid") {
            throw "The bundled Node.js runtime has an invalid Authenticode signature: $($nodeSignature.Status)."
        }
    }

    # Keep all build output inside the dedicated airling-build worktree.
    # Never read from, write to, or clean the user's original Windows checkout.
    $env:CARGO_TARGET_DIR = Join-Path $RepositoryRoot "apps\windows\src-tauri\target"
    Write-Host "Using isolated Cargo target directory: $env:CARGO_TARGET_DIR"

    $cargoDirectories = @((Join-Path $env:USERPROFILE ".cargo\bin"))
    if ($env:CARGO_HOME) {
        $cargoDirectories += Join-Path $env:CARGO_HOME "bin"
    }
    $cargoDirectories = $cargoDirectories | Where-Object {
        Test-Path (Join-Path $_ "cargo.exe")
    }

    foreach ($directory in $cargoDirectories) {
        if (($env:PATH -split ';') -notcontains $directory) {
            $env:PATH = "$directory;$env:PATH"
        }
    }

    $cargoCommand = Get-Command "cargo.exe" -ErrorAction SilentlyContinue
    if (-not $cargoCommand) {
        throw "cargo.exe was not found. Install Rust with rustup in Windows and ensure %USERPROFILE%\.cargo\bin contains cargo.exe."
    }

    Write-Host "Using Cargo: $($cargoCommand.Source)"

    Write-Host ""
    Write-Host "=== BUILDING WINDOWS INSTALLERS WITH TAURI ==="
    & $pnpmCommand.Source --filter @airling/windows exec tauri build
    if ($LASTEXITCODE -ne 0) {
        throw "Tauri Windows build failed with exit code $LASTEXITCODE."
    }

    $bundleRoot = Join-Path $env:CARGO_TARGET_DIR "release\bundle"
    $tauriConfigPath = Join-Path $RepositoryRoot "apps\windows\src-tauri\tauri.conf.json"
    $artifactVersion = (Get-Content -LiteralPath $tauriConfigPath -Raw | ConvertFrom-Json).version
    if ([string]::IsNullOrWhiteSpace($artifactVersion)) {
        throw "Could not determine the Airling version from tauri.conf.json."
    }
    $versionPattern = "_" + [regex]::Escape($artifactVersion) + "_"
    $installers = @(Get-ChildItem $bundleRoot -Recurse -File -Include "*.exe", "*.msi" -ErrorAction SilentlyContinue |
        Where-Object { $_.BaseName -match $versionPattern })
    if (-not $installers) {
        throw "Build finished but no EXE or MSI installers for Airling $artifactVersion were found in $bundleRoot."
    }

    Write-Host "Only packaging Airling $artifactVersion installers; older cached bundle outputs will be ignored."
    $signingThumbprint = ($env:AIRLING_SIGNING_CERT_THUMBPRINT -replace '\s', '').ToUpperInvariant()
    if (-not [string]::IsNullOrWhiteSpace($signingThumbprint)) {
        $nodeFinalSignature = Get-AuthenticodeSignature -FilePath $nodeRuntime
        if ($nodeFinalSignature.Status -ne "Valid") {
            throw "The bundled Node.js runtime is not Authenticode-valid: $($nodeFinalSignature.Status)."
        }

        $signatureTargets = @(
            (Join-Path $env:CARGO_TARGET_DIR "release\airling-windows.exe")
        ) + @($installers | ForEach-Object { $_.FullName })

        foreach ($signatureTarget in $signatureTargets) {
            if (-not (Test-Path -LiteralPath $signatureTarget -PathType Leaf)) {
                throw "Expected signed Windows artifact was not found: $signatureTarget"
            }
            $signature = Get-AuthenticodeSignature -FilePath $signatureTarget
            if ($signature.Status -ne "Valid" -or $signature.SignerCertificate.Thumbprint -ne $signingThumbprint) {
                throw "Authenticode signature is missing, invalid, or from the wrong certificate: $signatureTarget (status: $($signature.Status))."
            }
            Write-Host "Verified signature: $signatureTarget"
        }
    }
    Write-Host ""
    Write-Host "=== COPYING INSTALLERS TO WSL OUTPUT DIRECTORY ==="
    foreach ($installer in $installers) {
        Copy-Item -LiteralPath $installer.FullName -Destination (Join-Path $OutputDirectory $installer.Name) -Force
        Write-Host "Created: $($installer.Name)"
    }
}
finally {
    Pop-Location
}
