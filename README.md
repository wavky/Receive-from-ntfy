<p align="center"><img src="icons/icon.svg" width="96" alt="ntfy 叮 logo" /></p>

# Receive from ntfy

**English** | [简体中文](README.zh-Hans.md) | [繁體中文](README.zh-Hant.md)

A Firefox extension for subscribing to [ntfy](https://ntfy.sh) topics, on ntfy.sh or your own self-hosted server.

<p align="center">
  <img src="screenshots/popup-en-main.png" width="320" alt="Main view screenshot" />
  <img src="screenshots/popup-en-settings.png" width="320" alt="Settings view screenshot" />
</p>
<p align="center">
  <img src="screenshots/board-en.png" width="660" alt="Message center screenshot" />
</p>

## Features

**Supported**

- Subscribe to public ntfy.sh topics; optionally sign in to an ntfy.sh account to read protected topics
- Self-hosted ntfy servers (paste the topic link, e.g. `https://ntfy.example.com/alerts`; sign in with username and password, or an access token)
- Desktop notifications
- Auto-linked URLs in message body
- Priority
- Emoji tags
- Attachment / custom icon indicator
- Action buttons (open link / send request / copy text)
- Message history cache
- Full-page message center in a tab (channel list + message stream, searchable)
- Chinese (Simplified/Traditional) and English UI, follows Firefox's language

**Not supported**

- Sending messages
- Markdown rendering

## Install

Install from [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/receive-from-ntfy/).

If the extension's language doesn't follow after switching Firefox's UI language, restart Firefox.

## Server sign-in

Sign-in details (password or access token) are stored **unencrypted** in the extension's local storage on this computer, and are included in exported backup files. Every connection needs the original credential, and Firefox gives extensions no way to keep secrets in the system keychain, so encrypting it locally would not add real protection. If that concerns you, use an access token (ideally for a read-only account) instead of your password — a token can be revoked at any time.

## License

[MIT](LICENSE)

`emoji-map.js` data is generated from [github/gemoji](https://github.com/github/gemoji) (MIT License).

## Maintainer notes

- `browser_specific_settings.gecko.id` in `manifest.json` (`receive-from-ntfy@wavky`) must never change once submitted to AMO — Mozilla permanently ties all future version updates to this exact ID.
