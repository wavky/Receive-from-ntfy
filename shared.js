// 弹窗（popup.js）和备份页（backup.js）共用的常量与校验，页面里要先于它们加载

const TOPIC_RE = /^[a-zA-Z0-9_-]+$/;

const DEFAULT_HISTORY_LIMIT = 20;
const MIN_HISTORY_LIMIT = 1;
const MAX_HISTORY_LIMIT = 100;

// 消息列表最大高度（像素）。Firefox 弹窗整体上限 600px，减去标题栏、频道区等，
// 上限取 440；实际高度还会在 popup.js 里按剩余空间自动收缩
const DEFAULT_LIST_HEIGHT = 240;
const MIN_LIST_HEIGHT = 160;
const MAX_LIST_HEIGHT = 440;

// 提示音范围的合法存储值："优先级 ≤ N 的消息不响"，"0" 全响，"all" 全不响
const MUTE_THRESHOLD_VALUES = ["0", "1", "2", "3", "4", "all"];
const DEFAULT_MUTE_THRESHOLD = "1";

function clampHistoryLimit(raw) {
  let limit = parseInt(raw, 10);
  if (!Number.isFinite(limit)) limit = DEFAULT_HISTORY_LIMIT;
  return Math.min(MAX_HISTORY_LIMIT, Math.max(MIN_HISTORY_LIMIT, limit));
}

function clampListHeight(raw) {
  let height = parseInt(raw, 10);
  if (!Number.isFinite(height)) height = DEFAULT_LIST_HEIGHT;
  return Math.min(MAX_LIST_HEIGHT, Math.max(MIN_LIST_HEIGHT, height));
}

function applyI18n() {
  document.title = browser.i18n.getMessage("extName");
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const msg = browser.i18n.getMessage(el.getAttribute("data-i18n"));
    if (msg) el.textContent = msg;
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    const msg = browser.i18n.getMessage(el.getAttribute("data-i18n-placeholder"));
    if (msg) el.placeholder = msg;
  });
  document.querySelectorAll("[data-i18n-title]").forEach((el) => {
    const msg = browser.i18n.getMessage(el.getAttribute("data-i18n-title"));
    if (msg) el.title = msg;
  });
}
