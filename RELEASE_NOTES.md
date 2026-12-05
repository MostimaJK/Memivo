# 0.3.14 · Windows x64

便携版包含 Python 与界面依赖。解压后运行 Memivo.exe；系统需要 WebView2。人物与视觉引擎按需安装。权重默认存放在 %LOCALAPPDATA%/Memivo/model，可设置 MEMIVO_MODEL_ROOT 指向其他路径。升级旧版时保留旧权重目录，或将此变量指向旧版 model 文件夹。

# Memivo v0.3.13 Preview

- 單目標分割避免 3 次重複 PNG 編碼，仍保存原有 7 個獨立檔案；多目標輸出保留。
- 遮罩合併減少副本，疊色分塊降低 RAM 暫存；保留原始像素計算。
- SAM3 重用已解碼圖像與尺寸，常駐程序略過未使用的 RGB 回傳及同尺寸 resize。
- 圖片編碼快取限制 48 MiB / 160 項，支援預覽／全圖與並發去重，原始下載不變。
- 輪詢避免堆疊及舊回應覆蓋；日誌增加輸出耗時與 PyTorch 工作程序顯存分配／快取／生命期峰值。
- 新增回歸檢查、可重現 CPU 處理基準及 docs/PERFORMANCE_RESULTS.md。

本機合成圖與模型替身比較：1600×1000 單目標處理中位數 1026→652 ms（5 次），7 個 PNG 字節相同。24MP 疊色跟蹤分配峰值約 1167→104 MiB，非 GPU 顯存或程序總 RAM。這些不是 RTX 5070 Ti／真實 SAM3 推理測速；模型、精度、閾值及自動保存完成語意未變更。

更新完整 ZIP 或同步原始碼後重啟，無需重裝 AI 引擎或模型。Python 回歸、多語系與前端建構通過；實際 Ultralytics Results / Torch CPU / OpenCV 遮罩轉換檢查通過。完整 SAM3 GPU 推理仍需目標設備驗證。
