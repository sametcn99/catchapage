Unicode true
Name "Catchapage"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\Catchapage"
RequestExecutionLevel user
SetCompressor /SOLID lzma

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Catchapage"
VIAddVersionKey "FileDescription" "Catchapage Setup (${ARCH})"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Catchapage contributors"

!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Catchapage"
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  ClearErrors
  File /oname=Catchapage.new.exe "${PAYLOAD}"
  IfErrors failed
  IfFileExists "$INSTDIR\Catchapage.exe" 0 promote

  ClearErrors
  Delete "$INSTDIR\Catchapage.previous.exe"
  Rename "$INSTDIR\Catchapage.exe" "$INSTDIR\Catchapage.previous.exe"
  IfErrors locked

  promote:
    ClearErrors
    Rename "$INSTDIR\Catchapage.new.exe" "$INSTDIR\Catchapage.exe"
    IfErrors rollback
    Delete "$INSTDIR\Catchapage.previous.exe"
    WriteUninstaller "$INSTDIR\Uninstall.exe"
    CreateShortCut "$SMPROGRAMS\Catchapage.lnk" "$INSTDIR\Catchapage.exe"
    WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "Catchapage"
    WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\Catchapage.exe"
    WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
    WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
    WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
    Goto done

  rollback:
    Rename "$INSTDIR\Catchapage.previous.exe" "$INSTDIR\Catchapage.exe"
    Goto failed
  locked:
    Delete "$INSTDIR\Catchapage.new.exe"
    MessageBox MB_OK|MB_ICONEXCLAMATION "Close Catchapage and stop its background worker before running Setup again." /SD IDOK
    Abort
  failed:
    Delete "$INSTDIR\Catchapage.new.exe"
    MessageBox MB_OK|MB_ICONSTOP "Catchapage Setup could not replace the application files." /SD IDOK
    Abort
  done:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  ClearErrors
  Delete "$INSTDIR\Catchapage.exe"
  IfErrors locked
  Delete "$INSTDIR\Catchapage.previous.exe"
  Delete "$INSTDIR\Catchapage.new.exe"
  Delete "$INSTDIR\Uninstall.exe"
  Delete "$SMPROGRAMS\Catchapage.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  RMDir "$INSTDIR"
  Goto done
  locked:
    MessageBox MB_OK|MB_ICONEXCLAMATION "Close Catchapage and stop its background worker before uninstalling." /SD IDOK
    Abort
  done:
SectionEnd
