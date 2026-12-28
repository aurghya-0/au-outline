; Stop the MCP stdio sidecar before replacing or removing app files. MCP clients
; can leave it running independently of the desktop app, locking the executable.
!macro STOP_MCP_SIDECAR
  nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /IM "au-outline-mcp.exe"'
  Pop $0
  Pop $0
  Sleep 400
  nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /IM "au-outline-mcp.exe"'
  Pop $0
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro STOP_MCP_SIDECAR
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro STOP_MCP_SIDECAR
!macroend
