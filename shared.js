// 弹窗（popup.js）和备份页（backup.js）共用的常量与校验，页面里要先于它们加载

// 和 ntfy 服务端的规则一致：字母、数字、下划线、短横线，最长 64 个字符。
// 超长的频道名 ntfy 直接返回 404，而且同一服务器的频道合并在一条连接里，一个不合法会拖垮整条连接（实测）
const TOPIC_RE = /^[a-zA-Z0-9_-]{1,64}$/;

// 订阅标识（存在 topics 数组里、消息记录的 topic 字段里）：
// ntfy.sh 上的频道只存频道名（和旧版本数据、备份兼容），其它服务器存完整地址 "https://host[/前缀]/频道名"
const DEFAULT_SERVER = "https://ntfy.sh";

// 服务器地址规范化：只认 http/https，去掉末尾斜杠、查询串和锚点；不合法返回 null
function normalizeServer(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch (e) {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  const path = url.pathname.replace(/\/+$/, "");
  const server = `${url.protocol}//${url.host}${path}`;
  return server === "http://ntfy.sh" ? DEFAULT_SERVER : server;
}

function makeSubscription(server, topic) {
  return server === DEFAULT_SERVER ? topic : `${server}/${topic}`;
}

function parseSubscription(key) {
  const i = key.lastIndexOf("/");
  if (i === -1) return { server: DEFAULT_SERVER, topic: key };
  return { server: key.slice(0, i), topic: key.slice(i + 1) };
}

// 把外来的订阅标识（备份文件里的，可能被手动改过）转成规范写法，不合法返回 null
function canonicalSubscription(key) {
  if (typeof key !== "string") return null;
  const i = key.lastIndexOf("/");
  if (i === -1) return TOPIC_RE.test(key) ? key : null;
  const server = normalizeServer(key.slice(0, i));
  const topic = key.slice(i + 1);
  if (!server || !TOPIC_RE.test(topic)) return null;
  return makeSubscription(server, topic);
}

// 自建服务器的登录凭据，两种形式：
//   { type: "basic", username, password }  用户名和密码
//   { type: "token", token }               访问令牌（tk_…）
// 外来的值（存储、备份文件）先过一遍这里，不合法返回 null
function normalizeCredential(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.type === "basic" && typeof raw.username === "string" && raw.username) {
    return {
      type: "basic",
      username: raw.username,
      password: typeof raw.password === "string" ? raw.password : ""
    };
  }
  if (raw.type === "token" && typeof raw.token === "string" && raw.token) {
    return { type: "token", token: raw.token };
  }
  return null;
}

// 频道网页地址（ntfy 自带 Web 界面，私服也有）
function topicPageUrl(key) {
  const { server, topic } = parseSubscription(key);
  return `${server}/${encodeURIComponent(topic)}`;
}

// 界面上显示的服务器名：只显示主机名（含端口）和路径前缀，不显示协议
function serverLabel(server) {
  return server.replace(/^https?:\/\//, "");
}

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
