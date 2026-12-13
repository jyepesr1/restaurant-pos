; The Windows installer of the hub (task 1.13, ADR-003). Built by build.ts, which passes
; VERSION, STAGE (the folder with app, hub, node, faro-hub.exe/.xml, tools) and OUT.
;
; Installs to Program Files\Faro and keeps the data in ProgramData\Faro\data, which survives
; reinstalling and uninstalling. Installing over an existing copy is the update: it stops the
; service, replaces the program and starts it again; the hub migrates the database on startup.

Unicode true
ManifestDPIAware true
SetCompressor /SOLID lzma

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"

!ifndef VERSION
  !error "Run build.ts: it passes VERSION, STAGE and OUT"
!endif
!ifndef STAGE
  !error "Run build.ts: it passes VERSION, STAGE and OUT"
!endif
!ifndef OUT
  !error "Run build.ts: it passes VERSION, STAGE and OUT"
!endif

!define SERVICE "faro-hub"
!define PORT "4000"
; 127.0.0.1 and not localhost: on Windows «localhost» tries IPv6 (::1) first, and the hub listens
; only on IPv4; with a 2 s timeout each check could expire before trying IPv4 (pilot, 13-dec-2026).
!define URL "http://127.0.0.1:${PORT}"
!define FIREWALL_RULE "Faro (PC de caja)"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Faro"

Name "Faro"
OutFile "${OUT}"
InstallDir "$PROGRAMFILES64\Faro"
RequestExecutionLevel admin
BrandingText "Faro ${VERSION}"
ShowInstDetails show
VIProductVersion "${VERSION}.0.0"
VIAddVersionKey /LANG=1034 "ProductName" "Faro"
VIAddVersionKey /LANG=1034 "FileDescription" "Instalador de Faro para el PC de caja"
VIAddVersionKey /LANG=1034 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1034 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1034 "LegalCopyright" "Faro"

!define MUI_ICON "${STAGE}/faro.ico"
!define MUI_UNICON "${STAGE}/faro.ico"
!define MUI_ABORTWARNING

Var Data           ; ProgramData\Faro\data
Var Edge           ; msedge.exe, or empty
Var FreshData      ; 1 when there was no database before this install

!define MUI_WELCOMEPAGE_TITLE "Faro ${VERSION} para el PC de caja"
!define MUI_WELCOMEPAGE_TEXT "Este programa deja Faro funcionando en este PC: arranca solo al prender el equipo, atiende a los celulares de los meseros y a las impresoras, y sube cada cambio a la nube.$\r$\n$\r$\nSi Faro ya estaba instalado, esto lo actualiza y conserva todos los datos. Hazlo después del cierre de caja: Faro se detiene unos segundos."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Faro quedó instalado"
!define MUI_FINISHPAGE_TEXT "Faro ya está funcionando en este PC. La dirección para abrirlo en los celulares está en Faro: Personal y roles → Equipos, «Para conectar un celular»."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Abrir Faro"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenFaro
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Spanish"

Function .onInit
  ; With "all", $APPDATA is ProgramData and the shortcuts are for every user of the PC.
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Faro necesita Windows de 64 bits." /SD IDOK
    Abort
  ${EndIf}
  SetShellVarContext all
  SetRegView 64
  StrCpy $Data "$APPDATA\Faro\data"
FunctionEnd

Function un.onInit
  SetShellVarContext all
  SetRegView 64
FunctionEnd

Function FindEdge
  StrCpy $Edge ""
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe" ""
  ${If} $0 == ""
    SetRegView 32
    ReadRegStr $0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe" ""
    SetRegView 64
  ${EndIf}
  ${If} $0 == ""
    StrCpy $0 "$PROGRAMFILES32\Microsoft\Edge\Application\msedge.exe"
  ${EndIf}
  ${If} ${FileExists} $0
    StrCpy $Edge $0
  ${EndIf}
FunctionEnd

; The register opens Faro in its own Edge window (no address bar); without Edge, Explorer opens the
; address in the default browser.
!macro FaroShortcut ROUTE
  ${If} $Edge != ""
    CreateShortcut "${ROUTE}" "$Edge" "--app=${URL}" "$INSTDIR\faro.ico" 0
  ${Else}
    CreateShortcut "${ROUTE}" "$WINDIR\explorer.exe" "${URL}" "$INSTDIR\faro.ico" 0
  ${EndIf}
!macroend

Function StopService
  ${If} ${FileExists} "$INSTDIR\faro-hub.exe"
    DetailPrint "Deteniendo Faro…"
    nsExec::ExecToLog '"$INSTDIR\faro-hub.exe" stop'
    Pop $0
    nsExec::ExecToLog '"$INSTDIR\faro-hub.exe" uninstall'
    Pop $0
    ; WinSW returns once the service stopped; this gives Windows time to release node.exe.
    Sleep 2000
  ${EndIf}
FunctionEnd

; Waits up to about 3 minutes for the hub to answer on /api/health (the first start on Windows can
; be slow, with the antivirus checking every file). Leaves 1 or 0 on the stack.
Function WaitForHub
  StrCpy $1 0
  ${Do}
    nsExec::ExecToStack 'powershell -NoProfile -NonInteractive -Command "try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 ${URL}/api/health).StatusCode } catch { 0 }"'
    Pop $0
    Pop $2
    ${If} $2 == "200$\r$\n"
    ${OrIf} $2 == "200"
      Push 1
      Return
    ${EndIf}
    IntOp $1 $1 + 1
    ${If} $1 >= 90
      Push 0
      Return
    ${EndIf}
    Sleep 2000
  ${Loop}
FunctionEnd

Section "Faro" SecFaro
  SectionIn RO
  Call StopService

  ${IfNot} ${FileExists} "$Data\pos.sqlite"
    StrCpy $FreshData 1
  ${Else}
    StrCpy $FreshData 0
  ${EndIf}

  ; The program: the old app and hub go first, their file names change in each version.
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\hub"
  SetOutPath "$INSTDIR"
  File /r "${STAGE}/*"

  ; The data folder: only Windows (SYSTEM) and administrators can read it, because it has the PIN
  ; key and the cloud credential. The logs next to it are readable by everyone.
  CreateDirectory "$Data"
  CreateDirectory "$APPDATA\Faro\logs"
  nsExec::ExecToLog 'icacls "$Data" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F'
  Pop $0

  ; A PC without data asks, when Faro opens, for the Faro account of whoever manages the
  ; restaurant and downloads it from the cloud (task 1.12, ADR-018): nothing is copied by hand.

  DetailPrint "Instalando el servicio de Faro…"
  nsExec::ExecToLog '"$INSTDIR\faro-hub.exe" install'
  Pop $0
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "No se pudo instalar el servicio de Faro (código $0). Los detalles están en la lista de arriba." /SD IDOK
    Abort
  ${EndIf}

  ; The phones reach the hub only from the local network, on any network profile (the restaurant
  ; Wi-Fi is often marked as public).
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="${FIREWALL_RULE}"'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="${FIREWALL_RULE}" dir=in action=allow protocol=TCP localport=${PORT} remoteip=localsubnet profile=any program="$INSTDIR\node\node.exe"'
  Pop $0

  DetailPrint "Arrancando Faro…"
  nsExec::ExecToLog '"$INSTDIR\faro-hub.exe" start'
  Pop $0
  Call WaitForHub
  Pop $0
  ${If} $0 != 1
    MessageBox MB_ICONINFORMATION "Faro quedó instalado y todavía está arrancando: la primera vez puede tardar unos minutos. Ábrelo en un rato con el ícono Faro del escritorio. Si no abre, mándale a Faro los archivos de menú Inicio → Faro → Registros de Faro." /SD IDOK
  ${EndIf}
  ${If} $FreshData == 1
    MessageBox MB_ICONINFORMATION "Ahora abre Faro en este PC y entra con el correo y la contraseña de tu cuenta de Faro: elige tu restaurante y la sede, y Faro baja la carta, el plano, el personal y lo que esté abierto." /SD IDOK
  ${EndIf}

  Call FindEdge
  CreateDirectory "$SMPROGRAMS\Faro"
  !insertmacro FaroShortcut "$SMPROGRAMS\Faro\Faro.lnk"
  !insertmacro FaroShortcut "$DESKTOP\Faro.lnk"
  CreateShortcut "$SMPROGRAMS\Faro\Nueva contraseña del administrador.lnk" "$INSTDIR\tools\reset-admin.cmd" "" "$INSTDIR\faro.ico" 0
  CreateShortcut "$SMPROGRAMS\Faro\Registros de Faro.lnk" "$APPDATA\Faro\logs"
  CreateShortcut "$SMPROGRAMS\Faro\Desinstalar Faro.lnk" "$INSTDIR\uninstall.exe"

  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "DisplayName" "Faro (PC de caja)"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "Publisher" "Faro"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\faro.ico"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKLM "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Section "Que el PC no se duerma (conectado a la corriente)" SecAwake
  ; If the PC sleeps, the phones lose the register and the kitchen stops printing.
  nsExec::ExecToLog 'powercfg /change standby-timeout-ac 0'
  Pop $0
  nsExec::ExecToLog 'powercfg /change hibernate-timeout-ac 0'
  Pop $0
SectionEnd

Section "Abrir Faro al iniciar sesión en este PC" SecStartup
  !insertmacro FaroShortcut "$SMSTARTUP\Faro.lnk"
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecFaro} "Faro y su servicio, que arranca con Windows."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecAwake} "Recomendado: si el PC se duerme, los celulares pierden la caja y la cocina deja de imprimir."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecStartup} "Abre la caja de Faro al entrar a Windows."
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Function OpenFaro
  ; Through Explorer, so Faro does not open with the installer's administrator rights.
  Exec '"$WINDIR\explorer.exe" "$SMPROGRAMS\Faro\Faro.lnk"'
FunctionEnd

Section "Uninstall"
  nsExec::ExecToLog '"$INSTDIR\faro-hub.exe" stop'
  Pop $0
  nsExec::ExecToLog '"$INSTDIR\faro-hub.exe" uninstall'
  Pop $0
  Sleep 2000
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="${FIREWALL_RULE}"'
  Pop $0
  Delete "$DESKTOP\Faro.lnk"
  Delete "$SMSTARTUP\Faro.lnk"
  RMDir /r "$SMPROGRAMS\Faro"
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\hub"
  RMDir /r "$INSTDIR\node"
  RMDir /r "$INSTDIR\tools"
  Delete "$INSTDIR\faro-hub.*"
  Delete "$INSTDIR\faro.ico"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKLM "${UNINSTALL_KEY}"
  ; The data stays, but never a password nobody read.
  Delete "$APPDATA\Faro\data\admin-pin.txt"
  MessageBox MB_ICONINFORMATION "Faro se desinstaló. Los datos del restaurante siguen en $APPDATA\Faro\data: si vuelves a instalar Faro, los usa." /SD IDOK
SectionEnd
