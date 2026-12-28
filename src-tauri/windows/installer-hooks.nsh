; A custom install path (including /D= in silent mode) can bypass the
; product-specific default. Never replace the legacy uninstaller or resources.
!macro NSIS_HOOK_PREINSTALL
  ${If} ${FileExists} "$INSTDIR\my-translator.exe"
  ${OrIf} ${FileExists} "$INSTDIR\MyTranslator.exe"
    ${If} $LANGUAGE == ${LANG_SIMPCHINESE}
      MessageBox MB_ICONSTOP|MB_OK "此文件夹已安装旧版 MyTranslator，请为 Studio 选择其他目录。" /SD IDOK
    ${Else}
      MessageBox MB_ICONSTOP|MB_OK "MyTranslator is installed here. Choose another folder for Studio." /SD IDOK
    ${EndIf}
    SetErrorLevel 2
    Abort
  ${EndIf}
!macroend
