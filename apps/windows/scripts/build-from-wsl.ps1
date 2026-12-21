param(
    [Parameter(Mandatory = $true)][string]$RepositoryRoot,
    [Parameter(Mandatory = $true)][string]$OutputDirectory
)

$ErrorActionPreference = "Stop"
$RepositoryRoot = (Resolve-Path $RepositoryRoot).Path
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null

# WSL-launched non-interactive PowerShell may not inherit the same PATH as
# an interactive Windows terminal. Add common pnpm installation locations.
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
    throw "pnpm.cmd was not found in Windows. Install pnpm on Windows (for example: npm install --global pnpm), or add its installation directory to PATH/PNPM_HOME, then retry."
}

Write-Host "Using pnpm: $($pnpmCommand.Source)"

Push-Location $RepositoryRoot
try {
    Write-Host ""
    Write-Host "=== PREPARING BUNDLED WINDOWS RUNTIME ==="
    & $pnpmCommand.Source --filter @airling/windows prepare:runtime
    if ($LASTEXITCODE -ne 0) {
        throw "Windows runtime preparation failed with exit code $LASTEXITCODE."
    }

    Write-Host ""
    Write-Host "=== BUILDING WINDOWS INSTALLERS WITH TAURI ==="
    & $pnpmCommand.Source --filter @airling/windows exec tauri build
    if ($LASTEXITCODE -ne 0) {
        throw "Tauri Windows build failed with exit code $LASTEXITCODE."
    }

    $bundleRoot = Join-Path $RepositoryRoot "apps\windows\src-tauri\target\release\bundle"
    $installers = Get-ChildItem $bundleRoot -Recurse -File -Include "*.exe", "*.msi" -ErrorAction SilentlyContinue
    if (-not $installers) {
        throw "Build finished but no EXE or MSI installers were found."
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
