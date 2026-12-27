param(
    [Parameter(Mandatory = $true)][string]$SourceRepositoryRoot,
    [Parameter(Mandatory = $true)][string]$BuildRoot,
    [Parameter(Mandatory = $true)][string]$OutputDirectory
)
$ErrorActionPreference = "Stop"
$SourceRepositoryRoot = (Resolve-Path -LiteralPath $SourceRepositoryRoot).Path
$BuildRoot = (Resolve-Path -LiteralPath $BuildRoot).Path
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$OutputDirectory = [System.IO.Path]::GetFullPath($OutputDirectory)
$configPath = Join-Path $SourceRepositoryRoot "apps\windows\src-tauri\tauri.conf.json"
$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
$version = [string]$config.version
if ($version -notmatch '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$') { throw "Invalid stable Airling version: $version" }
$packageVersion = "$version.0"
$identityName = "neocarvajal.AirlingMoveDesktop"
$publisher = "CN=433F5F40-D0B5-4AF7-81B4-0FE6716ADAB3"
$publisherDisplayName = "neocarvajal"
$displayName = "Airling Move Desktop"
$buildConfigPath = Join-Path $BuildRoot "apps\windows\src-tauri\tauri.conf.json"
$buildConfig = Get-Content -LiteralPath $buildConfigPath -Raw | ConvertFrom-Json
if ([string]$buildConfig.version -ne $version) { throw "Existing Windows build version does not match source version ($($buildConfig.version) vs $version)." }

$release = Join-Path $BuildRoot "apps\windows\src-tauri\target\release"
$exe = Join-Path $release "airling-windows.exe"
$resources = Join-Path $BuildRoot "apps\windows\src-tauri\resources"
$node = Join-Path $resources "node.exe"
$serverEntry = Join-Path $resources "airling-server\src\server.mjs"
$serverPackage = Join-Path $resources "airling-server\package.json"
$serverModules = Join-Path $resources "airling-server\node_modules"
$logo = Join-Path $SourceRepositoryRoot "docs\airling-logo-ms.png"
foreach ($file in @($exe, $node, $serverEntry, $serverPackage, $logo)) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing build input: $file. Run pnpm windows:installer first." }
}
if (-not (Test-Path -LiteralPath $serverModules -PathType Container)) { throw "Bundled server node_modules is missing." }
$logoForWindows = Join-Path ([System.IO.Path]::GetTempPath()) ("AirlingMsixLogo-" + [guid]::NewGuid().ToString("N") + ".png")
Copy-Item -LiteralPath $logo -Destination $logoForWindows
Add-Type -AssemblyName System.Drawing
$image = [System.Drawing.Image]::FromFile($logoForWindows)
try {
    if ($image.Width -lt 400 -or $image.Height -lt 400) { throw "Logo must be at least 400x400; found $($image.Width)x$($image.Height)." }
} finally { $image.Dispose() }

$winapp = Get-Command "winapp" -ErrorAction SilentlyContinue
if (-not $winapp) { throw "Windows App Development CLI (winapp) is not available in PowerShell PATH." }
$cliVersion = (& $winapp.Source --version 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $cliVersion -notmatch '0\.9\.0') { throw "Expected winapp 0.9.0; found '$cliVersion'." }

$outputFile = Join-Path $OutputDirectory "Airling_Move_Desktop_$($version)_x64.msix"
$temp = Join-Path ([System.IO.Path]::GetTempPath()) ("AirlingMsix-" + [guid]::NewGuid().ToString("N"))
$layout = Join-Path $temp "Package"
New-Item -ItemType Directory -Path $layout -Force | Out-Null
try {
    Write-Host "=== STAGING EXISTING AIRLING BUILD ==="
    Copy-Item -LiteralPath $exe -Destination (Join-Path $layout "airling-windows.exe")
    Copy-Item -LiteralPath $node -Destination (Join-Path $layout "node.exe")
    Copy-Item -LiteralPath (Join-Path $resources "airling-server") -Destination (Join-Path $layout "airling-server") -Recurse
    $stagedNodeVersion = (& (Join-Path $layout "node.exe") --version 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $stagedNodeVersion -ne "v24.23.0") { throw "Bundled Node.js version check failed: $stagedNodeVersion" }
    $sourceHash = (Get-FileHash -LiteralPath $serverEntry -Algorithm SHA256).Hash
    $copyHash = (Get-FileHash -LiteralPath (Join-Path $layout "airling-server\src\server.mjs") -Algorithm SHA256).Hash
    if ($sourceHash -ne $copyHash) { throw "Staged server source does not match the build worktree." }

    Write-Host "=== GENERATING PACKAGE MANIFEST ==="
    $generateArgs = @("manifest", "generate", $layout, "--package-name", $identityName, "--publisher-name", $publisher, "--version", $packageVersion, "--description", $displayName, "--entrypoint", "airling-windows.exe", "--template", "Packaged", "--logo-path", $logoForWindows, "--if-exists", "Overwrite")
    # winapp 0.9.0 validates --entrypoint relative to its current working directory.
    # Run it from the staged package so the already-copied executable is discoverable.
    Push-Location -LiteralPath $layout
    try {
        & $winapp.Source @generateArgs
        if ($LASTEXITCODE -ne 0) { throw "winapp manifest generate failed ($LASTEXITCODE)." }
    } finally {
        Pop-Location
    }
    $manifest = Get-ChildItem -LiteralPath $layout -File | Where-Object { $_.Name -ieq "Package.appxmanifest" -or $_.Name -ieq "AppxManifest.xml" } | Select-Object -First 1
    if (-not $manifest) { throw "Generated package manifest was not found in $layout." }

    $assetArgs = @("manifest", "update-assets", $logoForWindows, "--manifest", $manifest.FullName)
    & $winapp.Source @assetArgs
    if ($LASTEXITCODE -ne 0) { throw "winapp manifest update-assets failed ($LASTEXITCODE)." }
    Remove-Item -LiteralPath $logoForWindows -Force -ErrorAction SilentlyContinue

    Write-Host "=== CONFIGURING FULL-TRUST DESKTOP MANIFEST ==="
    $xml = New-Object System.Xml.XmlDocument
    $xml.PreserveWhitespace = $true
    $xml.Load($manifest.FullName)
    $package = $xml.DocumentElement
    $foundationNs = "http://schemas.microsoft.com/appx/manifest/foundation/windows10"
    $restrictedNs = "http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
    $uap10Ns = "http://schemas.microsoft.com/appx/manifest/uap/windows10/10"
    $identity = $package.SelectSingleNode("./*[local-name()='Identity']")
    if (-not $identity) { throw "Manifest is missing Identity." }
    if ($identity.GetAttribute("Name") -ne $identityName -or $identity.GetAttribute("Publisher") -ne $publisher) { throw "Manifest identity does not match Partner Center." }
    $identity.SetAttribute("Version", $packageVersion)

    $properties = $package.SelectSingleNode("./*[local-name()='Properties']")
    if (-not $properties) { throw "Manifest is missing Properties." }
    foreach ($propertyName in @("DisplayName", "PublisherDisplayName", "Description")) {
        $propertyNode = $properties.SelectSingleNode("./*[local-name()='$propertyName']")
        if (-not $propertyNode) { $propertyNode = $xml.CreateElement($propertyName, $foundationNs); [void]$properties.AppendChild($propertyNode) }
        switch ($propertyName) {
            "DisplayName" { $propertyNode.InnerText = $displayName }
            "PublisherDisplayName" { $propertyNode.InnerText = $publisherDisplayName }
            "Description" { $propertyNode.InnerText = $displayName }
        }
    }

    $applications = $package.SelectSingleNode("./*[local-name()='Applications']")
    $application = if ($applications) { $applications.SelectSingleNode("./*[local-name()='Application']") } else { $null }
    if (-not $application) { throw "Manifest is missing Application." }
    $application.SetAttribute("Executable", "airling-windows.exe")
    $visualElements = $application.SelectSingleNode(".//*[local-name()='VisualElements']")
    if ($visualElements) { $visualElements.SetAttribute("DisplayName", $displayName) }

    if ([string]::IsNullOrWhiteSpace($package.GetPrefixOfNamespace($uap10Ns))) {
        $uap10Declaration = $xml.CreateAttribute("xmlns", "uap10", "http://www.w3.org/2000/xmlns/")
        $uap10Declaration.Value = $uap10Ns
        [void]$package.Attributes.Append($uap10Declaration)
    }
    $application.SetAttribute("RuntimeBehavior", $uap10Ns, "packagedClassicApp")
    $application.SetAttribute("TrustLevel", $uap10Ns, "mediumIL")
    $rescapPrefix = $package.GetPrefixOfNamespace($restrictedNs)
    if ([string]::IsNullOrWhiteSpace($rescapPrefix)) {
        $rescapDeclaration = $xml.CreateAttribute("xmlns", "rescap", "http://www.w3.org/2000/xmlns/")
        $rescapDeclaration.Value = $restrictedNs
        [void]$package.Attributes.Append($rescapDeclaration)
        $rescapPrefix = "rescap"
    }
    $ignorable = @(([string]$package.GetAttribute("IgnorableNamespaces") -split '\s+') | Where-Object { $_ })
    foreach ($prefix in @("uap10", "rescap")) {
        if ($ignorable -notcontains $prefix) { $ignorable += $prefix }
    }
    $package.SetAttribute("IgnorableNamespaces", ($ignorable -join " "))

    $capabilities = $package.SelectSingleNode("./*[local-name()='Capabilities']")
    if (-not $capabilities) {
        $capabilities = $xml.CreateElement("Capabilities", $foundationNs)
        if ($applications) { [void]$package.InsertBefore($capabilities, $applications) } else { [void]$package.AppendChild($capabilities) }
    }
    $runFullTrust = $capabilities.SelectSingleNode("./*[local-name()='Capability' and @Name='runFullTrust']")
    if (-not $runFullTrust) {
        $runFullTrust = $xml.CreateElement($rescapPrefix, "Capability", $restrictedNs)
        $runFullTrust.SetAttribute("Name", "runFullTrust")
        [void]$capabilities.AppendChild($runFullTrust)
    }

    # Declare camera access so Windows can expose Airling in camera privacy settings.
    # Medium-IL desktop apps should declare privacy-sensitive capabilities for package identity.
    $webcam = $capabilities.SelectSingleNode("./*[local-name()='DeviceCapability' and @Name='webcam']")
    if (-not $webcam) {
        $webcam = $xml.CreateElement("DeviceCapability", $foundationNs)
        $webcam.SetAttribute("Name", "webcam")
        [void]$capabilities.AppendChild($webcam)
    }
    $xml.Save($manifest.FullName)

    Write-Host "=== CREATING UNSIGNED MSIX FOR STORE SUBMISSION ==="
    # winapp must write to a native Windows path; the final destination may be a WSL UNC path.
    $stagedOutputFile = Join-Path $temp "Airling_Move_Desktop_$($version)_x64.msix"
    $packageArgs = @("package", $layout, "--manifest", $manifest.FullName, "--no-sign", "--output", $stagedOutputFile)
    & $winapp.Source @packageArgs
    if ($LASTEXITCODE -ne 0) { throw "winapp package failed ($LASTEXITCODE)." }
    if (-not (Test-Path -LiteralPath $stagedOutputFile -PathType Leaf)) { throw "MSIX output was not created: $stagedOutputFile" }
    $stagedItem = Get-Item -LiteralPath $stagedOutputFile
    if ($stagedItem.Length -le 0) { throw "Generated MSIX is empty." }
    # Copy to a sibling temporary file first; replace the previous package only
    # after the new MSIX has been created and verified in Windows temp.
    $pendingOutputFile = "$outputFile.$([guid]::NewGuid().ToString('N')).tmp"
    try {
        [System.IO.File]::Copy($stagedOutputFile, $pendingOutputFile, $false)
        if (-not (Test-Path -LiteralPath $pendingOutputFile -PathType Leaf)) { throw "MSIX staging copy failed: $pendingOutputFile" }
        Move-Item -LiteralPath $pendingOutputFile -Destination $outputFile -Force
    } finally {
        Remove-Item -LiteralPath $pendingOutputFile -Force -ErrorAction SilentlyContinue
    }
    if (-not (Test-Path -LiteralPath $outputFile -PathType Leaf)) { throw "MSIX was not copied to output directory: $outputFile" }
    $item = Get-Item -LiteralPath $outputFile
    Write-Host "MSIX created: $outputFile"
    Write-Host "Size: $([math]::Round($item.Length / 1MB, 2)) MB"
    Write-Host "SHA256: $((Get-FileHash -LiteralPath $outputFile -Algorithm SHA256).Hash)"
    Write-Host "Existing EXE/MSI outputs and build scripts were not modified."
}
finally {
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}
