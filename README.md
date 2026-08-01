<p align="center"><img src="icons/icon.svg" width="96" alt="ntfy 叮 logo" /></p>

# Receive from ntfy

**English** | [简体中文](README.zh-Hans.md) | [繁體中文](README.zh-Hant.md)

A Firefox extension for subscribing to public [ntfy.sh](https://ntfy.sh) topics.

<p align="center">
  <img src="screenshots/popup-en-main.png" width="320" alt="Main view screenshot" />
  <img src="screenshots/popup-en-settings.png" width="320" alt="Settings view screenshot" />
</p>

## Features

**Supported**

- Subscribe to public ntfy.sh topics
- Desktop notifications
- Auto-linked URLs in message body
- Priority
- Emoji tags
- Attachment / custom icon indicator
- Action buttons (open link / send request / copy text)
- Message history cache
- Chinese (Simplified/Traditional) and English UI, follows Firefox's language

**Not supported**

- Account login
- Self-hosted / private ntfy servers
- Sending messages
- Markdown rendering

## Install

Install from [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/receive-from-ntfy/).

If the extension's language doesn't follow after switching Firefox's UI language, restart Firefox.

## License

[MIT](LICENSE)

`emoji-map.js` data is generated from [github/gemoji](https://github.com/github/gemoji) (MIT License).

## Maintainer notes

- `browser_specific_settings.gecko.id` in `manifest.json` (`receive-from-ntfy@wavky`) must never change once submitted to AMO — Mozilla permanently ties all future version updates to this exact ID.
