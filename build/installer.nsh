; tamago NSISインストーラーのカスタム処理（electron-builderが自動で取り込む）。
;
; 手動実行で既存のtamagoが見つかったときだけ、インストール先選択の後に
; 確認画面を出す:
;   - そのまま上書き更新（設定・ブックマークを残す）
;   - 一回消して入れ直す（旧版をアンインストールし、ユーザーデータ
;     %APPDATA%\tamago も消してから新規インストール）
;   - キャンセル（画面のキャンセルボタン）
; 自動アップデートはサイレント実行（/S）なので、IfSilent で必ず素通りし、
; 今まで通り上書き更新する。新規インストール時も画面は出さない。

!include "nsDialogs.nsh"
!include "LogicLib.nsh"

!ifndef BUILD_UNINSTALLER
Var TamagoExistingVersion
Var TamagoExistingDir
Var TamagoInstallMode
Var TamagoRadioOverwrite
Var TamagoRadioClean
!endif

!macro customInit
  StrCpy $TamagoInstallMode "overwrite"
  StrCpy $TamagoExistingVersion ""
  StrCpy $TamagoExistingDir ""
  ; サイレント実行（自動アップデート）では検出も確認もしない
  IfSilent tamagoInitDone
  ; 既存インストールをレジストリから探す（ユーザー単位→マシン単位の順）
  ReadRegStr $TamagoExistingVersion HKCU "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
  ReadRegStr $TamagoExistingDir HKCU "${UNINSTALL_REGISTRY_KEY}" "InstallLocation"
  ${If} $TamagoExistingDir == ""
    ReadRegStr $TamagoExistingVersion HKLM "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
    ReadRegStr $TamagoExistingDir HKLM "${UNINSTALL_REGISTRY_KEY}" "InstallLocation"
  ${EndIf}
  ; InstallLocationが無くてもアンインストーラーの場所から推測する
  ${If} $TamagoExistingDir == ""
    ReadRegStr $0 HKCU "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
    ${If} $0 == ""
      ReadRegStr $0 HKLM "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
    ${EndIf}
    ${If} $0 != ""
      ; "$INSTDIR\Uninstall tamago.exe" の形からフォルダを取り出す
      StrCpy $1 $0 1
      ${If} $1 == '"'
        StrCpy $0 $0 "" 1
      ${EndIf}
      ${GetParent} $0 $TamagoExistingDir
    ${EndIf}
  ${EndIf}
  tamagoInitDone:
!macroend

!ifndef BUILD_UNINSTALLER
!macro customPageAfterChangeDir
  Page custom TamagoExistingPageCreate TamagoExistingPageLeave
!macroend

Function TamagoExistingPageCreate
  ; サイレント実行・既存なしのときは画面を出さない
  IfSilent tamagoPageSkip
  ${If} $TamagoExistingDir == ""
    Goto tamagoPageSkip
  ${EndIf}
  ${IfNot} ${FileExists} "$TamagoExistingDir\Uninstall ${PRODUCT_FILENAME}.exe"
    Goto tamagoPageSkip
  ${EndIf}

  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 0 100% 36u "この端末には既に tamago $TamagoExistingVersion がインストールされています。$\r$\n新しいバージョン ${VERSION} の入れ方を選んでください。"
  Pop $0

  ${NSD_CreateRadioButton} 0 44u 100% 14u "そのまま上書き更新する（設定・ブックマークを残す）"
  Pop $TamagoRadioOverwrite
  ${NSD_Check} $TamagoRadioOverwrite

  ${NSD_CreateRadioButton} 0 64u 100% 14u "一回消して入れ直す（設定・ブックマークも消える）"
  Pop $TamagoRadioClean

  ${NSD_CreateLabel} 0 88u 100% 52u "「一回消して入れ直す」を選ぶと、旧版をアンインストールし、ユーザーデータ（%APPDATA%\tamago：設定・ブックマーク・履歴・ダウンロード記録・セッション）も削除してから新規インストールします。元に戻せません。$\r$\nやめる場合は「キャンセル」を押してください。"
  Pop $0

  nsDialogs::Show
  Return

  tamagoPageSkip:
  Abort
FunctionEnd

Function TamagoExistingPageLeave
  ${NSD_GetState} $TamagoRadioClean $0
  ${If} $0 != ${BST_CHECKED}
    StrCpy $TamagoInstallMode "overwrite"
    Return
  ${EndIf}
  StrCpy $TamagoInstallMode "clean"

  MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "旧版のtamagoとユーザーデータ（%APPDATA%\tamago）を削除して入れ直します。$\r$\n設定・ブックマーク・履歴は元に戻せません。$\r$\n$\r$\ntamagoが起動している場合は先に終了してください。続けますか？" IDOK tamagoCleanStart
  Abort

  tamagoCleanStart:
  ; 旧版をサイレントアンインストールする。_?= でアンインストーラーの
  ; 自己コピーを止め、終了まで確実に待つ。
  ExecWait '"$TamagoExistingDir\Uninstall ${PRODUCT_FILENAME}.exe" /S _?=$TamagoExistingDir' $0
  ; 残ったインストールフォルダとユーザーデータを消す
  RMDir /r "$TamagoExistingDir"
  RMDir /r "$APPDATA\tamago"
  RMDir /r "$LOCALAPPDATA\tamago-updater"
  ${If} ${FileExists} "$TamagoExistingDir\${PRODUCT_FILENAME}.exe"
    MessageBox MB_OK|MB_ICONEXCLAMATION "旧版を削除できませんでした。tamagoが起動していないか確認して、もう一度お試しください。"
    Abort
  ${EndIf}
FunctionEnd
!endif
