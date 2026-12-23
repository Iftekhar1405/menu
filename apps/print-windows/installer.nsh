; The app adds itself to the programs that start with Windows, so removing
; the app has to take that away. An update removes and installs too, and
; must leave it alone. The name is STARTUP_NAME in src/main/main.ts.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "supermenu KOT Printer"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "supermenu KOT Printer"
    ; Downloaded updates, over a hundred megabytes.
    RMDir /r "$LOCALAPPDATA\supermenu-kot-printer-updater"
  ${endIf}
!macroend
