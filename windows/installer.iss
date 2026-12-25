; Makes Immich-Setup.exe. Usage: ISCC /DApp=<assembled app folder> /O<output folder> installer.iss
; It installs for the current user only, so it needs no administrator password.

#ifndef App
  #error Pass the assembled app folder with /DApp=
#endif

[Setup]
AppId={{6E1D3C0B-6F0C-4D5B-9C53-2B7A5D1E8F41}
AppName=Immich
AppVersion=4.0.1
AppVerName=Immich
VersionInfoVersion=4.0.1.0
AppPublisherURL=https://github.com/12thpassengineer/immich
DefaultDirName={autopf}\Immich
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.18362
; the name Immich.exe holds while it runs
AppMutex=ImmichForWindows
OutputBaseFilename=Immich-Setup
SetupIconFile=..\web\static\favicon.ico
UninstallDisplayIcon={app}\Immich.exe
LicenseFile=..\LICENSE
WizardStyle=modern
Compression=lzma2/normal
SolidCompression=yes
LZMANumBlockThreads=4

[Tasks]
Name: desktopicon; Description: "Put Immich on the desktop"; Flags: unchecked

[InstallDelete]
; files an older version had and this one does not
Type: filesandordirs; Name: "{app}\server"
Type: filesandordirs; Name: "{app}\build"
Type: filesandordirs; Name: "{app}\runtime"
Type: filesandordirs; Name: "{app}\ui"

[Files]
Source: "{#App}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Immich"; Filename: "{app}\Immich.exe"
Name: "{autodesktop}\Immich"; Filename: "{app}\Immich.exe"; Tasks: desktopicon

[Registry]
; the startup entry, which the app itself adds if the user asks for it
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "Immich"; Flags: uninsdeletevalue dontcreatekey

[Run]
Filename: "{app}\Immich.exe"; Description: "Open Immich"; Flags: nowait postinstall skipifsilent

[Messages]
ConfirmUninstall=Remove Immich from this PC?%n%nYour photos and Immich's database stay where they are.
