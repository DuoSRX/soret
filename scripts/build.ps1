# Run in PowerShell on Windows x86_64 with Blood 0.0.30 and the Windows SDK.
[CmdletBinding()]
param([switch]$Wasm, [switch]$Package, [string]$Version = $env:SORET_VERSION)

$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
    function Invoke-SoretBuild {
        & blood build @args
        if ($LASTEXITCODE -ne 0) { throw "Blood build failed ($LASTEXITCODE)" }
    }

    $previousCPU = $env:BLOOD_CPU
    if (!$previousCPU) { $env:BLOOD_CPU = 'x86-64' }
    Invoke-SoretBuild soret.server.main --opt 3 --lto thin -o ./soret-server.exe
    Invoke-SoretBuild soret.mcp.main --opt 3 --lto thin -o ./soret-mcp.exe
    Invoke-SoretBuild soret.cli.main --opt 3 --lto thin -o ./soret-cli.exe
    # Omit --lto thin on Windows desktop: ThinLTO prunes Blood's built-in f16 helpers
    # (__extendhfsf2 / __truncsfhf2) before x86-64 codegen lowers ui's half-float ops.
    Invoke-SoretBuild soret.desktop.main --opt 3 -o ./soret-desktop.exe
    $env:BLOOD_CPU = $null
    if ($Wasm -or $Package) {
        Invoke-SoretBuild soret.wasm --target wasm32-unknown-unknown --emit cdylib --opt 3 -o ./web/soret.wasm
    }
    if ($Package) {
        if (!$Version) { $Version = '0.2.0' }
        if ($Version -notmatch '^v?[0-9][0-9A-Za-z.+-]*\z') { throw "Invalid release version: $Version" }
        $work = Join-Path $env:TEMP ("soret-" + [guid]::NewGuid())
        $stage = Join-Path $work "soret-$Version-windows-x86_64"
        try {
            New-Item -ItemType Directory -Force dist, "$stage/assets" | Out-Null
            Copy-Item soret-desktop.exe, soret-server.exe, soret-mcp.exe, soret-cli.exe, README.md, LICENSE $stage
            Copy-Item assets/icon.svg "$stage/assets/"
            Copy-Item web "$stage/web" -Recurse
            Remove-Item "$stage/web/tests" -Recurse -Force
            $archive = 'dist/soret-windows-x86_64.zip'
            Compress-Archive -Path $stage -DestinationPath $archive -Force
            Write-Host "Packaged $archive"
        } finally {
            if (Test-Path $work) { Remove-Item $work -Recurse -Force }
        }
    }
} finally {
    $env:BLOOD_CPU = $previousCPU
    Pop-Location
}
