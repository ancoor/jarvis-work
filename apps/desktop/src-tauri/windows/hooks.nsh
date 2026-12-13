; Tauri NSIS installer hooks (bundle.windows.nsis.installerHooks).
; Design: docs/design/INSTALLER-DOCKER-FLOW.md, section "NSIS".

!macro NSIS_HOOK_PREINSTALL
  Push $0
  Push $1

  ; Is JARVIS running? find exits 0 when the process line is present.
  nsExec::ExecToStack 'cmd /c tasklist /FI "IMAGENAME eq jarvis-desktop.exe" /NH | find /I "jarvis-desktop.exe"'
  Pop $0
  Pop $1
  StrCmp $0 "0" jarvis_pre_running jarvis_pre_done

  jarvis_pre_running:
    ; /SD IDOK: in silent mode (/S) there is no box and the answer is OK.
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "JARVIS is running and has to be closed before it can be updated.$\n$\nClick OK to close it now. Anything you are working on is saved." /SD IDOK IDOK jarvis_pre_close
    Abort

  jarvis_pre_close:
    ; Polite close first (no /F), give it a few seconds, then force what is left.
    nsExec::Exec 'taskkill /IM "jarvis-desktop.exe"'
    Pop $0
    Sleep 4000
    nsExec::Exec 'taskkill /F /IM "jarvis-desktop.exe"'
    Pop $0
    ; The engine process normally exits with the app; make sure no file stays locked.
    nsExec::Exec 'taskkill /F /IM "jarvis-api.exe"'
    Pop $0
    Sleep 500

  jarvis_pre_done:
  Pop $1
  Pop $0
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Push $0
  Push $1

  ; Silent install (/S): ask nothing, write nothing. The app asks on first launch.
  IfSilent jarvis_post_done

  IfFileExists "$PROGRAMFILES64\Docker\Docker\Docker Desktop.exe" jarvis_post_done

  MessageBox MB_YESNO|MB_ICONQUESTION "Docker Desktop was not found on this computer.$\n$\nJARVIS uses it to keep your private database. JARVIS can set it up for you the first time it opens. It is free for personal use and small businesses, needs administrator permission, and may need a restart.$\n$\nClick Yes to let JARVIS install it for you, or No if you will do it yourself." IDYES jarvis_post_yes
  StrCpy $1 '{"dockerInstall":false}'
  Goto jarvis_post_write

  jarvis_post_yes:
    StrCpy $1 '{"dockerInstall":true}'

  jarvis_post_write:
    CreateDirectory "$LOCALAPPDATA\ai.jarvis.desktop"
    ClearErrors
    FileOpen $0 "$LOCALAPPDATA\ai.jarvis.desktop\installer-choice.json" w
    IfErrors jarvis_post_done
    FileWrite $0 $1
    FileClose $0

  jarvis_post_done:
  Pop $1
  Pop $0
!macroend

; Uninstall. Tauri's own confirm page has the "Delete the application data" checkbox (unchecked by default); its state is
; $DeleteAppDataCheckboxState (1 = ticked). Only when it is ticked do we also remove what JARVIS created outside its folders:
; its database container + volume, its keychain entries and models, via `jarvis-desktop.exe --purge-data` (see purge.rs).
; Tauri itself then deletes %LOCALAPPDATA%\ai.jarvis.desktop on the same checkbox. Not ticked, or updating (/UPDATE), or a
; silent (/S) or passive (/P) uninstall, where the page never shows and the state stays empty: everything is kept.
!macro NSIS_HOOK_PREUNINSTALL
  StrCmp $UpdateMode "1" jarvis_un_done
  StrCmp $DeleteAppDataCheckboxState "1" 0 jarvis_un_done

  Push $0
  DetailPrint "Removing JARVIS data..."
  ; The purge must not fight a running app or engine for the database.
  nsExec::Exec 'taskkill /F /IM "${MAINBINARYNAME}.exe"'
  Pop $0
  nsExec::Exec 'taskkill /F /IM "jarvis-api.exe"'
  Pop $0
  Sleep 1500
  ; Exit 0 = removed, 1 = something remains (Docker off; see %TEMP%\jarvis-purge.log), 3 = refused (adopted developer data, nothing deleted).
  nsExec::Exec '"$INSTDIR\${MAINBINARYNAME}.exe" --purge-data'
  Pop $0
  DetailPrint "JARVIS data removal finished (code $0). Details: %TEMP%\jarvis-purge.log"
  Pop $0

  jarvis_un_done:
!macroend
