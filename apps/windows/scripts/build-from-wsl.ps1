param(
    [Parameter(Mandatory = $true)][string]$RepositoryRoot,
    [Parameter(Mandatory = $true)][string]$OutputDirectory
)

$ErrorActionPreference = "Stop"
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

    # Reuse the target cache from the previous native Windows checkout when present.
    # This keeps Cargo build-script executables under the already-used user-profile path.
    $legacyTarget = Join-Path $env:USERPROFILE "airling\apps\windows\src-tauri\target"
    $worktreeTarget = Join-Path $RepositoryRoot "apps\windows\src-tauri\target"
    if (Test-Path $legacyTarget) {
        $env:CARGO_TARGET_DIR = $legacyTarget
        Write-Host "Reusing Cargo target cache: $env:CARGO_TARGET_DIR"
    }
    else {
        $env:CARGO_TARGET_DIR = $worktreeTarget
        Write-Host "Using fresh Cargo target directory: $env:CARGO_TARGET_DIR"
    }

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
    $installers = Get-ChildItem $bundleRoot -Recurse -File -Include "*.exe", "*.msi" -ErrorAction SilentlyContinue
    if (-not $installers) {
        throw "Build finished but no EXE or MSI installers were found in $bundleRoot."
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
