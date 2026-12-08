<p align="center"><img src="icons/icon.svg" width="96" alt="ntfy 叮 logo" /></p>

# ntfy 叮

[English](README.md) | [简体中文](README.zh-Hans.md) | **繁體中文**

一個用於訂閱 [ntfy](https://ntfy.sh) 頻道的 Firefox 擴充功能，支援 ntfy.sh 和自架伺服器。

<p align="center">
  <img src="screenshots/popup-zh-Hant-main.png" width="320" alt="主畫面截圖" />
  <img src="screenshots/popup-zh-Hant-settings.png" width="320" alt="設定頁截圖" />
</p>
<p align="center">
  <img src="screenshots/board-zh-Hant.png" width="660" alt="訊息中心截圖" />
</p>

## 功能

**支援**

- 訂閱 ntfy.sh 公開頻道；可選登入 ntfy.sh 帳號，讀取受保護的頻道
- 自架 ntfy 伺服器（貼上頻道連結，例如 `https://ntfy.example.com/alerts`；可用使用者名稱和密碼或存取權杖登入）
- 桌面通知
- 訊息正文連結
- 優先級
- emoji 標籤
- 附件 / 自訂圖示提示
- 操作按鈕（開啟連結 / 發送請求 / 複製文字）
- 歷史訊息快取
- 網頁版訊息中心（頻道清單 + 訊息流，可搜尋）
- 中文（簡/繁）、英文介面，跟隨 Firefox 語言自動切換

**不支援**

- 傳送訊息
- Markdown 渲染

## 安裝

在 [Firefox Add-ons](https://addons.mozilla.org/zh-TW/firefox/addon/receive-from-ntfy/) 安裝。

切換 Firefox 介面語言後外掛沒跟著變：重新啟動 Firefox。

## 伺服器登入

登入資訊（密碼或存取權杖）以**明文**保存在本機的擴充功能儲存空間裡，匯出的備份檔案也會包含。每次連線都要用到原始憑證，而 Firefox 不提供擴充功能系統鑰匙圈這類加密儲存，本機加密起不到實際保護作用。介意的話，建議用存取權杖（最好屬於唯讀帳號）代替密碼，權杖可以隨時撤銷。

## License

[MIT](LICENSE)

`emoji-map.js` 資料生成自 [github/gemoji](https://github.com/github/gemoji)（MIT License）。
