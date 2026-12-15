; Per-user, no elevation, fixed path. No network or process runner needed at install time.
Unicode true
ManifestDPIAware true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!define APPKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Freevibe"
!define APPROOT "$LOCALAPPDATA\Programs\Freevibe"

Name "Freevibe"
BrandingText "Freevibe   ·   ${VERSION}"
OutFile "${OUTPUT}"
InstallDir "${APPROOT}"
SetCompressor /SOLID lzma
SetCompressorDictSize 16
ShowInstDetails nevershow
ShowUninstDetails nevershow
Icon "${ICON}"
UninstallIcon "${ICON}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductName" "Freevibe"
VIAddVersionKey /LANG=1033 "CompanyName" "htsecurity"
VIAddVersionKey /LANG=1033 "FileDescription" "Freevibe Desktop Installer"
VIAddVersionKey /LANG=1033 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Freevibe contributors"
!define MUI_ABORTWARNING
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_WELCOMEPAGE_TITLE "$(Welcome)"
!define MUI_WELCOMEPAGE_TEXT "$(WelcomeInfo)"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\Freevibe.exe"
!define MUI_FINISHPAGE_RUN_TEXT "$(Launch)"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Spanish"

LangString Welcome ${LANG_SPANISH} "Instalar Freevibe"
LangString Welcome ${LANG_ENGLISH} "Install Freevibe"
LangString WelcomeInfo ${LANG_SPANISH} "Todo listo para trabajar con tu agente de IA.$\r$\n$\r$\nFreevibe se instalará solo para tu usuario. Podrás abrirlo desde Inicio o desde el escritorio.$\r$\n$\r$\nSi has usado Freevibe antes, cierra la aplicación para actualizarla. Tus proyectos se conservan."
LangString WelcomeInfo ${LANG_ENGLISH} "Work with your AI agent from one window.$\r$\n$\r$\nFreevibe will be installed just for you. Open it from Start or your desktop.$\r$\n$\r$\nIf you already use Freevibe, close it before updating. Your projects will be kept."
LangString Launch ${LANG_SPANISH} "Abrir Freevibe"
LangString Launch ${LANG_ENGLISH} "Open Freevibe"
LangString BadOS ${LANG_SPANISH} "Esta versión requiere Windows 10 o posterior de 64 bits."
LangString BadOS ${LANG_ENGLISH} "This build requires Windows 10 or later (64 bit)."
LangString FolderBusy ${LANG_SPANISH} "Freevibe no puede usar esta carpeta. Cierra la aplicación y comprueba la instalación anterior."
LangString FolderBusy ${LANG_ENGLISH} "Freevibe cannot use this folder. Close the app and check the previous installation."

Function .onInit
  SetShellVarContext current
  StrCpy $INSTDIR "${APPROOT}"
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "$(BadOS)" /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  SetRegView 64
  ReadRegStr $0 HKCU "${APPKEY}" "InstallLocation"
  ${If} ${FileExists} "$INSTDIR\*.*"
  ${AndIf} $0 != $INSTDIR
    MessageBox MB_OK|MB_ICONSTOP "$(FolderBusy)" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i .r1'
  IntOp $2 $1 & 0x400
  ${If} $1 != -1
  ${AndIf} $2 != 0
    MessageBox MB_OK|MB_ICONSTOP "$(FolderBusy)" /SD IDOK
    SetErrorLevel 3
    Abort
  ${EndIf}
FunctionEnd

Function un.onInit
  SetShellVarContext current
  SetRegView 64
  ReadRegStr $0 HKCU "${APPKEY}" "InstallLocation"
  ${If} $0 != "${APPROOT}"
  ${OrIf} $INSTDIR != $0
    SetErrorLevel 4
    Abort
  ${EndIf}
FunctionEnd

Section "Freevibe"
  SetShellVarContext current
  SetRegView 64
  SetOutPath "$INSTDIR"
  SetOverwrite on
  ; Resuming an interrupted installation only affects our own directory.
  WriteRegStr HKCU "${APPKEY}" "InstallLocation" "$INSTDIR"
  ClearErrors
  File /r "${SOURCE}\*"
  WriteUninstaller "$INSTDIR\Uninstall Freevibe.exe"
  IfErrors failed
  CreateShortcut "$SMPROGRAMS\Freevibe.lnk" "$INSTDIR\Freevibe.exe" "" "$INSTDIR\Freevibe.exe" 0
  CreateShortcut "$DESKTOP\Freevibe.lnk" "$INSTDIR\Freevibe.exe" "" "$INSTDIR\Freevibe.exe" 0
  WriteRegStr HKCU "${APPKEY}" "DisplayName" "Freevibe"
  WriteRegStr HKCU "${APPKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${APPKEY}" "DisplayIcon" "$INSTDIR\Freevibe.exe,0"
  WriteRegStr HKCU "${APPKEY}" "Publisher" "htsecurity"
  WriteRegStr HKCU "${APPKEY}" "UninstallString" '"$INSTDIR\Uninstall Freevibe.exe"'
  WriteRegStr HKCU "${APPKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall Freevibe.exe" /S'
  WriteRegDWORD HKCU "${APPKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${APPKEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${APPKEY}" "EstimatedSize" ${SIZE}
  Goto done
failed:
  SetErrorLevel 5
  MessageBox MB_OK|MB_ICONSTOP "$(FolderBusy)" /SD IDOK
  Abort
done:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  SetRegView 64
  SetOutPath "$TEMP"
  ; Delete only files in this build's manifest. Keep user projects, data and unknown files.
  !include "${MANIFEST}"
  Delete "$SMPROGRAMS\Freevibe.lnk"
  Delete "$DESKTOP\Freevibe.lnk"
  Delete "$INSTDIR\Uninstall Freevibe.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${APPKEY}"
SectionEnd
