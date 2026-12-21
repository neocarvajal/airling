$ErrorActionPreference = "Stop"

param(
    [Parameter(Mandatory = $true)][string]$RepositoryRoot,
    [Parameter(Mandatory = $true)][string]$OutputDirectory
)

$RepositoryRoot = (Resolve-Path $RepositoryRoot).Path
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null

Push-Location $RepositoryRoot
try {
    Write-Host ""
    Write-Host "=== INSTALLING WINDOWS WORKSPACE DEPENDENCIES ==="
    & pnpm.cmd install --no-frozen-lockfile
    if ($LASTEXITCODE -ne 0) {
        throw "pnpm install failed with exit code $LASTEXITCODE."
    }

    Write-Host ""
    Write-Host "=== BUILDING WINDOWS INSTALLERS ==="
    & pnpm.cmd --filter @airling/windows build:installer
    if ($LASTEXITCODE -ne 0) {
        throw "Windows installer build failed with exit code $LASTEXITCODE."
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
