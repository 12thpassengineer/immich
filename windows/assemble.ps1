# Puts the finished parts together into one folder that runs without installing anything else.
param(
  [Parameter(Mandatory)] [string] $Parts,
  [Parameter(Mandatory)] [string] $App
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repository = Split-Path $PSScriptRoot

New-Item -ItemType Directory $App, "$App\node", "$App\licenses" | Out-Null

# server, website and Immich.exe
tar -xf "$Parts\part-server\server.tar" -C $App
Copy-Item "$Parts\part-scanner\*" "$App\server\node_modules\@immich\walkrs\dist" -Force
Copy-Item "$Parts\part-data\*" "$App\build" -Recurse
Copy-Item "$Parts\part-window\*" $App -Recurse

# programs
Expand-Archive "$Parts\ffmpeg.zip" "$App\ffmpeg"
Move-Item "$Parts\part-postgres" "$App\postgres"
Move-Item "$Parts\part-valkey" "$App\valkey"
Copy-Item (Get-Command node).Source "$App\node\node.exe"
Copy-Item "$App\postgres\bin\vcruntime140*.dll", "$App\postgres\bin\msvcp140.dll" "$App\node"

# the image library that can also read iPhone photos, in place of the one used for building
Expand-Archive "$Parts\part-libvips\libvips.zip" "$Parts\libvips"
$library = Get-ChildItem "$Parts\libvips" -Directory | Select-Object -First 1
Remove-Item "$App\vips\bin" -Recurse
Copy-Item "$($library.FullName)\bin" "$App\vips\bin" -Recurse
Get-ChildItem "$App\vips\bin" -Filter *.exe | Remove-Item

# window and engine
Copy-Item "$repository\windows\ui" "$App\ui" -Recurse
Copy-Item "$repository\web\src\lib\assets\fonts\GoogleSans\GoogleSans.ttf" "$App\ui"
Copy-Item "$repository\design\immich-logo.svg" "$App\ui\logo.svg"
Copy-Item "$repository\windows\runtime" "$App\runtime" -Recurse

# the file types Immich's own server accepts, so counting a folder gives the number Immich will show
$list = @"
import { writeFileSync } from 'node:fs';
import { mimeTypes } from '$(([Uri] "$App\server\dist\utils\mime-types.js").AbsoluteUri)';
const all = mimeTypes.getSupportedFileExtensions();
const video = all.filter((extension) => mimeTypes.isVideo('a' + extension));
writeFileSync(process.argv[2], JSON.stringify({ image: all.filter((extension) => !video.includes(extension)), video }));
"@
Set-Content "$Parts\media-types.mjs" $list
node "$Parts\media-types.mjs" "$App\runtime\media-types.json"

# licences
Copy-Item "$repository\LICENSE" "$App\licenses\Immich.txt"
Copy-Item "$repository\windows\THIRD-PARTY.md" "$App\licenses"

$files = Get-ChildItem $App -Recurse -File
Get-ChildItem $App -Directory | ForEach-Object {
  '{0,-10} {1,6:n0} MB' -f $_.Name, ((Get-ChildItem $_ -Recurse -File | Measure-Object Length -Sum).Sum / 1MB)
}
$longest = $files | Sort-Object { $_.FullName.Length } | Select-Object -Last 1
"{0:n0} files, {1:n0} MB, longest path {2} characters: {3}" -f $files.Count, (($files | Measure-Object Length -Sum).Sum / 1MB), ($longest.FullName.Length - $App.Length - 1), $longest.FullName.Substring($App.Length + 1)
