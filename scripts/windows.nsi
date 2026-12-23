; The release helper compiles this Unicode installer from the exact portable files.
Unicode true
RequestExecutionLevel user
ManifestSupportedOS Win10
ManifestDPIAware true
SetCompressor zlib
SetOverwrite try
CRCCheck force
Name "Stillcut"
Caption "Stillcut Setup"
BrandingText "Stillcut ${APP_VERSION}  /  ${ARCH}"
OutFile "${OUTPUT}"
VIProductVersion "${FILE_VERSION}"
VIAddVersionKey "ProductName" "Stillcut"
VIAddVersionKey "CompanyName" "Stillcut contributors"
VIAddVersionKey "FileDescription" "Stillcut Setup (${ARCH})"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
VIAddVersionKey "LegalCopyright" "Copyright 2026 Stillcut contributors"

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"
!include "WinVer.nsh"

!define APP_ID "app.stillcut.desktop"
!define ARP "Software\Microsoft\Windows\CurrentVersion\Uninstall\Stillcut"
!define LINK "$SMPROGRAMS\Stillcut.lnk"
!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${WIZARD_BITMAP}"
!define MUI_WELCOMEPAGE_TITLE "Install Stillcut"
!define MUI_WELCOMEPAGE_TEXT "Setup installs Stillcut for your Windows account and adds it to the Start menu.$\r$\n$\r$\nIf Stillcut is running, finish your recording and quit from the tray first.$\r$\n$\r$\nYou'll need Microsoft Edge WebView2 Runtime. Screen recording also needs FFmpeg. Both are available separately."
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Stillcut is ready"
!define MUI_FINISHPAGE_TEXT "Open Stillcut to set up capture. The setup notes include links for WebView2 and FFmpeg."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Stillcut.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open Stillcut"
!define MUI_FINISHPAGE_SHOWREADME "$INSTDIR\Read me.txt"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "View setup notes"
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfRestart
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "Remove Stillcut from this account? Your projects, recordings, preferences and other files will stay on this computer."
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Var Passive
Var Restart
Var Update
Var NoShortcut
Var Managed
Var ShortcutOwned
Var Stage

!macro Fail message
  ${If} $Passive != 1
    MessageBox MB_OK|MB_ICONSTOP "${message}" /SD IDOK
  ${EndIf}
  SetErrorLevel 2
  Quit
!macroend

; NSIS handles /S itself. Only parse installer flags before Tauri's /ARGS.
; Do not forward arbitrary command lines, folders or executable names.
Function ParseFlags
  ${GetParameters} $0
  StrCpy $1 ""
  loop:
    StrCpy $2 $0 1
    StrCpy $0 $0 "" 1
    ${If} $2 == " "
    ${OrIf} $2 == ""
      ${If} $1 == "/ARGS"
        Return
      ${ElseIf} $1 == "/P"
        StrCpy $Passive 1
        SetAutoClose true
      ${ElseIf} $1 == "/UPDATE"
        StrCpy $Update 1
      ${ElseIf} $1 == "/R"
        StrCpy $Restart 1
      ${ElseIf} $1 == "/NS"
        StrCpy $NoShortcut 1
      ${EndIf}
      StrCpy $1 ""
    ${Else}
      StrCpy $1 "$1$2"
    ${EndIf}
    StrCmp $2 "" 0 loop
FunctionEnd

Function SkipIfPassive
  StrCmp $Passive 1 0 +2
  Abort
FunctionEnd

Function SkipIfRestart
  Call SkipIfPassive
  StrCmp $Restart 1 0 +2
  Abort
FunctionEnd

!macro Init
  SetShellVarContext current
  SetRegView 64
  ; Keep the destination fixed even when /D or a copied uninstaller is used.
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Stillcut"
  StrCpy $ShortcutOwned 0
  System::Call 'kernel32::CreateMutexW(p0,i0,w"Local\${APP_ID}.Setup")p.r0 ?e'
  Pop $1
  ${If} $0 == 0
  ${OrIf} $1 == 183
    !insertmacro Fail "Stillcut Setup is already running. Close it and try again."
  ${EndIf}
  ; A junction at the product folder could redirect updates or removals.
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR")i.r0'
  ${If} $0 != -1
    IntOp $1 $0 & 0x400
    ${If} $1 != 0
      !insertmacro Fail "Stillcut cannot manage a redirected installation folder."
    ${EndIf}
  ${EndIf}
  ReadRegStr $0 HKCU "${ARP}" "InstallLocation"
  ReadRegStr $1 HKCU "${ARP}" "ManagedBy"
  ReadRegStr $2 HKCU "${ARP}" "DisplayName"
  ${If} $0 == "$INSTDIR"
  ${AndIf} $1 == "${APP_ID}"
    StrCpy $Managed 1
    ReadRegDWORD $ShortcutOwned HKCU "${ARP}" "ShortcutOwned"
  ${ElseIf} $0 != ""
  ${OrIf} $1 != ""
  ${OrIf} $2 != ""
    !insertmacro Fail "A different Stillcut installation is registered. Remove it before installing this version."
  ${EndIf}
!macroend

Function .onInit
  Call ParseFlags
  ${IfNot} ${AtLeastWin10}
    !insertmacro Fail "Stillcut requires Windows 10 or later."
  ${EndIf}
  !if "${ARCH}" == "arm64"
    ${IfNot} ${IsNativeARM64}
      !insertmacro Fail "This installer requires Windows on ARM64. For Intel and AMD PCs, choose the x64 installer."
    ${EndIf}
  !else
    ${IfNot} ${IsNativeAMD64}
      !insertmacro Fail "This installer requires x64 Windows. For Windows on ARM, choose the ARM64 installer."
    ${EndIf}
  !endif
  !insertmacro Init
FunctionEnd

Function un.onInit
  !insertmacro Init
  ${If} $Managed != 1
    !insertmacro Fail "No managed Stillcut installation was found for this account."
  ${EndIf}
FunctionEnd

; These names are the complete install and removal boundary. Never enumerate
; the destination, remove a whole tree or touch data in app-specific folders.
!macro Payload action
  !insertmacro ${action} "Stillcut.exe"
  !insertmacro ${action} "WebView2Loader.dll"
  !insertmacro ${action} "WebView2-LICENSE.txt"
  !insertmacro ${action} "WebView2-NOTICE.txt"
  !insertmacro ${action} "Third-party notices.txt"
  !insertmacro ${action} "Read me.txt"
  !insertmacro ${action} "LICENSE"
  !insertmacro ${action} "NOTICE"
!macroend

!macro AllFiles action
  !insertmacro Payload ${action}
  !insertmacro ${action} "Uninstall.exe"
!macroend

!macro CheckOwner name
  IfFileExists "$INSTDIR\${name}\*.*" conflict
  ${If} $Managed != 1
    IfFileExists "$INSTDIR\${name}" conflict
  ${EndIf}
!macroend

; Probe write access without changing file contents or forcing a running
; capture to stop. Tauri exits immediately after launching its installer.
!macro CheckOpen name
  ${If} ${FileExists} "$INSTDIR\${name}"
    ClearErrors
    FileOpen $0 "$INSTDIR\${name}" a
    IfErrors locked
    FileClose $0
  ${EndIf}
!macroend

!macro WaitForExit
  StrCpy $1 0
  StrCmp $Update 1 0 +2
  StrCpy $1 40
  retry:
    !insertmacro CheckOpen "Stillcut.exe"
    !insertmacro CheckOpen "WebView2Loader.dll"
    !insertmacro CheckOpen "Uninstall.exe"
    Goto ready
  locked:
    ${If} $1 > 0
      IntOp $1 $1 - 1
      Sleep 250
      Goto retry
    ${EndIf}
    ${If} $Passive != 1
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Stillcut files are in use. Finish your recording, quit from the tray and try again." /SD IDCANCEL IDRETRY retry
    ${EndIf}
    SetErrorLevel 2
    Quit
  ready:
!macroend

!macro Extract name
  File "${name}"
  IfErrors failed
!macroend

!macro Replace name
  ${If} ${FileExists} "$INSTDIR\${name}"
    Rename "$INSTDIR\${name}" "$Stage\${name}.old"
    IfErrors rollback
  ${EndIf}
  Rename "$Stage\${name}" "$INSTDIR\${name}"
  IfErrors rollback
!macroend

!macro Restore name
  ; Only remove the new file if it was moved out of the staging area.
  ${IfNot} ${FileExists} "$Stage\${name}"
    Delete "$INSTDIR\${name}"
  ${EndIf}
  ${If} ${FileExists} "$Stage\${name}.old"
    Rename "$Stage\${name}.old" "$INSTDIR\${name}"
  ${EndIf}
!macroend

!macro DiscardOld name
  Delete "$Stage\${name}.old"
!macroend

!macro DiscardNew name
  Delete "$Stage\${name}"
!macroend

Section "Stillcut"
  !insertmacro AllFiles CheckOwner
  !insertmacro WaitForExit
  ClearErrors
  CreateDirectory "$INSTDIR"
  IfErrors unavailable
  GetTempFileName $Stage "$INSTDIR"
  IfErrors unavailable
  Delete "$Stage"
  IfErrors unavailable
  SetOutPath "$Stage"
  IfErrors unavailable
  !insertmacro Payload Extract
  WriteUninstaller "$Stage\Uninstall.exe"
  IfErrors failed
  SetOutPath "$INSTDIR"
  IfErrors failed
  !insertmacro AllFiles Replace

  ; Keep a deleted shortcut deleted on an in-place update.
  ${If} $NoShortcut != 1
  ${AndIfNot} ${FileExists} "${LINK}"
    ${If} $Update != 1
    ${OrIf} $Managed != 1
      CreateShortCut "${LINK}" "$INSTDIR\Stillcut.exe"
      IfErrors rollback
      StrCpy $ShortcutOwned 1
    ${EndIf}
  ${EndIf}
  WriteRegStr HKCU "${ARP}" "ManagedBy" "${APP_ID}"
  WriteRegStr HKCU "${ARP}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${ARP}" "DisplayName" "Stillcut"
  WriteRegStr HKCU "${ARP}" "Publisher" "Stillcut contributors"
  WriteRegStr HKCU "${ARP}" "DisplayIcon" '"$INSTDIR\Stillcut.exe",0'
  WriteRegStr HKCU "${ARP}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${ARP}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${ARP}" "NoModify" 1
  WriteRegDWORD HKCU "${ARP}" "NoRepair" 1
  WriteRegDWORD HKCU "${ARP}" "ShortcutOwned" $ShortcutOwned
  WriteRegDWORD HKCU "${ARP}" "EstimatedSize" ${SIZE_KIB}
  IfErrors registrationFailed
  WriteRegStr HKCU "${ARP}" "DisplayVersion" "${APP_VERSION}"
  IfErrors registrationFailed
  !insertmacro AllFiles DiscardOld
  RMDir "$Stage"
  ${If} $Restart == 1
    Exec '"$INSTDIR\Stillcut.exe"'
  ${EndIf}
  SetErrorLevel 0
  Goto done

  registrationFailed:
    ${If} $Managed != 1
      DeleteRegKey HKCU "${ARP}"
      ${If} $ShortcutOwned == 1
        Delete "${LINK}"
      ${EndIf}
    ${EndIf}
  rollback:
    !insertmacro AllFiles Restore
  failed:
    SetOutPath "$TEMP"
    !insertmacro AllFiles DiscardNew
    RMDir "$Stage"
  unavailable:
    !insertmacro Fail "Setup couldn't install Stillcut. Check free space and write access, close Stillcut and try again."
  conflict:
    !insertmacro Fail "The folder $INSTDIR already contains files with the same names. Move those files to a safe place before installing."
  done:
SectionEnd

!macro Remove name
  Delete "$INSTDIR\${name}"
!macroend

Section "Uninstall"
  !insertmacro WaitForExit
  SetOutPath "$TEMP"
  ClearErrors
  !insertmacro Payload Remove
  IfErrors failed
  ${If} $ShortcutOwned == 1
    Delete "${LINK}"
    IfErrors failed
  ${EndIf}
  Delete "$INSTDIR\Uninstall.exe"
  IfErrors failed
  DeleteRegKey HKCU "${ARP}"
  IfErrors failed
  ; An intentionally non-recursive removal leaves additional files untouched.
  RMDir "$INSTDIR"
  SetErrorLevel 0
  Goto done
  failed:
    !insertmacro Fail "Some Stillcut files are in use or protected. Close Stillcut, check folder permissions and try uninstalling again."
  done:
SectionEnd
