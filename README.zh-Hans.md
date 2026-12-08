<p align="center"><img src="icons/icon.svg" width="96" alt="ntfy 叮 logo" /></p>

# ntfy 叮

[English](README.md) | **简体中文** | [繁體中文](README.zh-Hant.md)

一个用于订阅 [ntfy](https://ntfy.sh) 频道的 Firefox 插件，支持 ntfy.sh 和自建服务器。

<p align="center">
  <img src="screenshots/popup-zh-Hans-main.png" width="320" alt="主界面截图" />
  <img src="screenshots/popup-zh-Hans-settings.png" width="320" alt="设置页截图" />
</p>
<p align="center">
  <img src="screenshots/board-zh-Hans.png" width="660" alt="消息中心截图" />
</p>

## 功能

**支持**

- 订阅 ntfy.sh 公共频道；可选登录 ntfy.sh 账号，读取受保护的频道
- 自建 ntfy 服务器（粘贴频道链接，如 `https://ntfy.example.com/alerts`；可用用户名和密码或访问令牌登录）
- 桌面通知
- 消息正文链接
- 优先级
- emoji 标签
- 附件 / 自定义图标提示
- 操作按钮（打开链接 / 发请求 / 复制文本）
- 历史消息缓存
- 网页版消息中心（频道列表 + 消息流，可搜索）
- 中文（简/繁）、英文界面，跟随 Firefox 语言自动切换

**不支持**

- 发送消息
- Markdown 渲染

## 安装

在 [Firefox Add-ons](https://addons.mozilla.org/zh-CN/firefox/addon/receive-from-ntfy/) 安装。

切换 Firefox 界面语言后插件没跟着变：重启一次 Firefox。

## 服务器登录

登录信息（密码或访问令牌）以**明文**保存在本机的插件存储里，导出的备份文件里也会包含。每次连接都要用到原始凭据，而 Firefox 不给插件提供系统钥匙串这类加密存储，本地加密起不到实际保护作用。介意的话，建议用访问令牌（最好属于只读账号）代替密码，令牌可以随时吊销。

## License

[MIT](LICENSE)

`emoji-map.js` 数据生成自 [github/gemoji](https://github.com/github/gemoji)（MIT License）。
