; SPDX-License-Identifier: AGPL-3.0-or-later
; Copyright (c) 2026 Adrien Conrath

; The Windows installer, compiled by scripts/desktop/windows/package.mjs, which defines Version,
; Architecture, Source, Icon, OutputName and Compression.

#if Architecture == "arm64"
  ; The bundled runtime is an x64 program, which Windows 10 cannot run on ARM.
  #define MinVersion "10.0.22000"
  #define Allowed "arm64"
#else
  #define MinVersion "10.0.19041"
  #define Allowed "x64os"
#endif

[Setup]
AppId=Omnesis.Desktop
AppName=Omnesis
AppVersion={#Version}
AppVerName=Omnesis {#Version}
AppPublisher=Omnesis
AppPublisherURL=https://omnesis.dev
AppSupportURL=https://omnesis.dev/docs
VersionInfoVersion={#Version}
OutputBaseFilename={#OutputName}
SetupIconFile={#Icon}
UninstallDisplayIcon={app}\Omnesis.exe
WizardStyle=modern dynamic
Compression={#Compression}
SolidCompression=yes
LZMANumBlockThreads=4
SetupArchitecture=x64
ArchitecturesAllowed={#Allowed}
ArchitecturesInstallIn64BitMode={#Allowed}
MinVersion={#MinVersion}

; One account's own folder, so no administrator is asked. The path is fixed: the command that
; starts the library at sign-in contains it, and Windows ignores one longer than 260 characters.
PrivilegesRequired=lowest
DefaultDirName={autopf}\Omnesis
DisableDirPage=yes
DisableProgramGroupPage=yes

; [Code] stops Omnesis in the order it needs.
CloseApplications=no
; Omnesis would inherit the mitigation from an installer that starts it, and then could not follow
; the junctions inside the owner's folders. Without an administrator it protects nothing here.
RedirectionGuard=no

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"

[Messages]
ConfirmUninstall=Remove Omnesis from this computer?%n%nYour library stays where it is. Install Omnesis again to open it. To erase the library, do that in Omnesis first, under Settings.

[CustomMessages]
StillRunning=Omnesis could not stop its library. Try again, or continue and end it at once. The library recovers the next time it opens.
InUse=Some files of Omnesis are still in use. Close the programs that use them, then install again.
Stopping=Stopping Omnesis...
Cleaning=Removing the previous version...

[Files]
Source: "{#Source}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\Omnesis"; Filename: "{app}\Omnesis.exe"; AppUserModelID: "Omnesis.Desktop"

[Run]
Filename: "{app}\Omnesis.exe"; Description: "Open Omnesis"; Flags: nowait postinstall skipifsilent; Check: NothingWasOpen
Filename: "{app}\Omnesis.exe"; Flags: nowait; Check: WindowWasOpen
Filename: "{app}\Omnesis.exe"; Parameters: "--background"; Flags: nowait; Check: WindowWasHidden
Filename: "{app}\runtime\omnesis.exe"; Parameters: "desktop system-start"; WorkingDir: "{%USERPROFILE}"; Flags: nowait runhidden; Check: OnlyLibraryRan

[UninstallDelete]
Type: filesandordirs; Name: "{app}\runtime"

[Code]
const
  { What `Omnesis.exe --quit` answers. One that did not end in time is ended below. }
  DidNotClose = 1;
  ClosedOpen = 10;
  ClosedHidden = 11;

var
  Closed: Integer;
  LibraryRan, Moved, Installed: Boolean;

function Previous: String;
begin
  Result := ExpandConstant('{app}') + '.previous';
end;

{ How many processes run a program below Folder, after ending each of them when asked. }
function ProcessesIn(Folder: String; Finish: Boolean): Integer;
var
  Locator, Service, Found, Item: Variant;
  Index: Integer;
  Path: String;
begin
  Result := 0;
  Folder := Lowercase(AddBackslash(Folder));
  Locator := CreateOleObject('WbemScripting.SWbemLocator');
  Service := Locator.ConnectServer('.', 'root\cimv2');
  Found := Service.ExecQuery('SELECT ProcessId, ExecutablePath FROM Win32_Process');
  for Index := 0 to Found.Count - 1 do
  begin
    Item := Found.ItemIndex(Index);
    if VarIsNull(Item.ExecutablePath) then Continue;
    Path := Lowercase(Item.ExecutablePath);
    { The uninstaller waits in the same folder. }
    if (Pos(Folder, Path) <> 1) or (Pos('unins', ExtractFileName(Path)) = 1) then Continue;
    Result := Result + 1;
    if not Finish then Continue;
    Log('Ending ' + Path);
    try
      Item.Terminate(1);
    except
      { It ended by itself meanwhile. The caller looks again. }
      Log(GetExceptionMessage);
    end;
  end;
end;

function Run(FileName, Parameters: String): Integer;
begin
  if not Exec(FileName, Parameters, '', SW_HIDE, ewWaitUntilTerminated, Result) then Result := -1;
  Log(Format('%s %s: %d', [FileName, Parameters, Result]));
end;

{ Closes the window, drains the library, and ends whatever still runs from the folder. }
function StopOmnesis(Folder, StopCommand: String): Boolean;
var
  Attempt: Integer;
begin
  Result := False;
  Closed := Run(Folder + '\Omnesis.exe', '--quit');
  LibraryRan := ProcessesIn(Folder + '\runtime', False) > 0;
  while Run(Folder + '\runtime\omnesis.exe', StopCommand) <> 0 do
    case SuppressibleMsgBox(CustomMessage('StillRunning'), mbError, MB_ABORTRETRYIGNORE, IDIGNORE) of
      IDABORT: Exit;
      IDIGNORE: Break;
    end;
  for Attempt := 1 to 20 do
  begin
    if ProcessesIn(Folder, True) = 0 then
    begin
      Result := True;
      Exit;
    end;
    Sleep(500);
  end;
end;

{ A file can stay in use for a moment after its process ended. }
function Move(Source, Target: String): Boolean;
var
  Attempt: Integer;
begin
  for Attempt := 1 to 20 do
  begin
    Result := RenameFile(Source, Target);
    if Result then Exit;
    Sleep(500);
  end;
end;

{ The installed version is set aside as a whole, so that no old file mixes with the new ones and a
  failed or cancelled update can put it back. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Folder: String;
begin
  Result := '';
  Folder := ExpandConstant('{app}');
  if not FileExists(Folder + '\runtime\desktop-runtime.json') then
  begin
    { Nothing is installed, or what an interrupted installation left. }
    if DirExists(Folder) and not DelTree(Folder, True, True, True) then Result := CustomMessage('InUse');
    Exit;
  end;
  WizardForm.PreparingLabel.Caption := CustomMessage('Stopping');
  WizardForm.PreparingLabel.Visible := True;
  WizardForm.Refresh;
  if StopOmnesis(Folder, 'desktop system-stop') then
  begin
    DelTree(Previous, True, True, True);
    Moved := Move(Folder, Previous);
  end;
  if not Moved then Result := CustomMessage('InUse');
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep <> ssPostInstall then Exit;
  Installed := True;
  if not DirExists(Previous) then Exit;
  WizardForm.StatusLabel.Caption := CustomMessage('Cleaning');
  DelTree(Previous, True, True, True);
end;

function WindowWasOpen: Boolean;
begin
  Result := (Closed = ClosedOpen) or (Closed = DidNotClose);
end;

function WindowWasHidden: Boolean;
begin
  Result := Closed = ClosedHidden;
end;

function NothingWasOpen: Boolean;
begin
  Result := not WindowWasOpen and not WindowWasHidden;
end;

function OnlyLibraryRan: Boolean;
begin
  Result := LibraryRan and NothingWasOpen;
end;

{ The last page would stay behind the window that the update has opened again. }
function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PageID = wpFinished) and not NothingWasOpen;
end;

{ Starts again what an update that did not happen has stopped. }
procedure Reopen(Folder: String);
var
  Code: Integer;
begin
  if WindowWasOpen then Exec(Folder + '\Omnesis.exe', '', '', SW_SHOWNORMAL, ewNoWait, Code)
  else if WindowWasHidden then Exec(Folder + '\Omnesis.exe', '--background', '', SW_SHOWNORMAL, ewNoWait, Code)
  else if LibraryRan then Exec(Folder + '\runtime\omnesis.exe', 'desktop system-start', '', SW_HIDE, ewNoWait, Code);
end;

procedure DeinitializeSetup;
var
  Folder: String;
begin
  if Installed or (Closed = 0) and not LibraryRan and not Moved then Exit;
  Folder := ExpandConstant('{app}');
  if Moved then
  begin
    DelTree(Folder, True, True, True);
    if not Move(Previous, Folder) then Exit;
  end;
  Reopen(Folder);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Folder: String;
begin
  if CurUninstallStep <> usUninstall then Exit;
  Folder := ExpandConstant('{app}');
  if not StopOmnesis(Folder, 'desktop system-stop --forget-login') then
  begin
    SuppressibleMsgBox(CustomMessage('InUse'), mbError, MB_OK, IDOK);
    Abort;
  end;
  Run(Folder + '\Omnesis.exe', '--unregister');
end;
