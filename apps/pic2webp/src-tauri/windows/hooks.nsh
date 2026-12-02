; Pic2WebP 的 NSIS 安装钩子（2026-12-02）
;
; 为什么需要这个文件：装完 1.10.3 实测，`HKCU\Software\Classes\.jpg` 的默认值
; 确实是 `Rocktier JPEG`，但 `.jpg` / `.jpeg` 的 `OpenWithProgids` 键**不存在** ——
; 于是右键「打开方式」列表里看不到 Pic2WebP，只有双击才走我们（且 `.jpeg` 还被
; 画图的 UserChoice 压着）。Windows 的「打开方式」候选来自 OpenWithProgids，
; 默认关联与它无关，Tauri 的 NSIS 模板只写默认值，不写候选。
;
; ProgID 必须与 tauri.conf.json 的 `bundle.fileAssociations[].name` 逐字一致：
; 默认值就是那个字符串，改一边不改另一边等于写了一个不存在的 ProgID。
; 新增扩展名时两处都要加，`tests/redesign.test.mjs` 有判据盯着。

!macro NSIS_HOOK_POSTINSTALL
  ; 图片六组：写「打开方式」候选（值名是 ProgID，数据留空）
  WriteRegStr SHCTX "Software\Classes\.jpg\OpenWithProgids" "Rocktier JPEG" ""
  WriteRegStr SHCTX "Software\Classes\.jpeg\OpenWithProgids" "Rocktier JPEG" ""
  WriteRegStr SHCTX "Software\Classes\.png\OpenWithProgids" "Rocktier PNG" ""
  WriteRegStr SHCTX "Software\Classes\.webp\OpenWithProgids" "Rocktier WebP" ""
  WriteRegStr SHCTX "Software\Classes\.gif\OpenWithProgids" "Rocktier GIF" ""
  WriteRegStr SHCTX "Software\Classes\.bmp\OpenWithProgids" "Rocktier BMP" ""
  WriteRegStr SHCTX "Software\Classes\.tiff\OpenWithProgids" "Rocktier TIFF" ""
  WriteRegStr SHCTX "Software\Classes\.tif\OpenWithProgids" "Rocktier TIFF" ""
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; 卸载时只删自己那一项，不删整个 OpenWithProgids 键 —— 那个键是系统共享的，
  ; 别的程序（含我们自己的旧版本）也在往里写。
  DeleteRegValue SHCTX "Software\Classes\.jpg\OpenWithProgids" "Rocktier JPEG"
  DeleteRegValue SHCTX "Software\Classes\.jpeg\OpenWithProgids" "Rocktier JPEG"
  DeleteRegValue SHCTX "Software\Classes\.png\OpenWithProgids" "Rocktier PNG"
  DeleteRegValue SHCTX "Software\Classes\.webp\OpenWithProgids" "Rocktier WebP"
  DeleteRegValue SHCTX "Software\Classes\.gif\OpenWithProgids" "Rocktier GIF"
  DeleteRegValue SHCTX "Software\Classes\.bmp\OpenWithProgids" "Rocktier BMP"
  DeleteRegValue SHCTX "Software\Classes\.tiff\OpenWithProgids" "Rocktier TIFF"
  DeleteRegValue SHCTX "Software\Classes\.tif\OpenWithProgids" "Rocktier TIFF"
!macroend
