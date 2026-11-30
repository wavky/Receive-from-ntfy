// 支持直接输入频道名（ntfy.sh 上的频道），也支持粘贴频道链接：
// ntfy.sh/xxx、https://ntfy.sh/xxx，或自建服务器的 https://ntfy.example.com/xxx（可带路径前缀，没写协议按 https）。
// 链接末尾带的接口路径（/json、/sse 等，从 ntfy 文档或 curl 命令里复制来的常见写法）先去掉
const TOPIC_ENDPOINTS = ["json", "sse", "raw", "ws", "auth", "publish", "send", "trigger"];

function extractSubscription(raw) {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { error: browser.i18n.getMessage("errEmptyInput") };
  }

  if (!trimmed.includes("/")) {
    if (!TOPIC_RE.test(trimmed)) {
      return { error: browser.i18n.getMessage("errInvalidTopic") };
    }
    return { key: trimmed };
  }

  const hasScheme = /^https?:\/\//i.test(trimmed);
  let url;
  try {
    url = new URL(hasScheme ? trimmed : `https://${trimmed}`);
  } catch (e) {
    return { error: browser.i18n.getMessage("errInvalidLink") };
  }
  // 没写协议、主机名里也没有点（比如误输入的 foo/bar），不当成服务器地址。
  // 局域网主机名（http://nas/topic）要求写全协议
  if (!hasScheme && !url.hostname.includes(".")) {
    return { error: browser.i18n.getMessage("errInvalidLink") };
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length > 1 && TOPIC_ENDPOINTS.includes(segments[segments.length - 1].toLowerCase())) {
    segments.pop();
  }
  // ntfy.sh 没有路径前缀，频道名就是第一段（兼容旧版本的解析方式）
  const host = url.hostname.toLowerCase();
  if (host === "ntfy.sh" || host === "www.ntfy.sh") {
    const topic = segments[0];
    if (!topic) return { error: browser.i18n.getMessage("errInvalidLink") };
    if (!TOPIC_RE.test(topic)) return { error: browser.i18n.getMessage("errInvalidTopic") };
    return { key: topic };
  }
  const topic = segments.pop();
  if (!topic) {
    return { error: browser.i18n.getMessage("errInvalidLink") };
  }
  if (!TOPIC_RE.test(topic)) {
    return { error: browser.i18n.getMessage("errInvalidTopic") };
  }
  const server = normalizeServer(`${url.protocol}//${url.host}/${segments.join("/")}`);
  if (!server) {
    return { error: browser.i18n.getMessage("errInvalidLink") };
  }
  return { key: makeSubscription(server, topic) };
}

// 界面上的频道名：ntfy.sh 的只显示频道名；其它服务器的悬停提示里带上服务器，方便区分同名频道
function topicName(key) {
  return parseSubscription(key).topic;
}

function topicFullName(key) {
  const { server, topic } = parseSubscription(key);
  return server === DEFAULT_SERVER ? topic : `${serverLabel(server)}/${topic}`;
}

applyI18n();

const form = document.getElementById("add-form");
const input = document.getElementById("topic-input");
const errorEl = document.getElementById("error");
const listEl = document.getElementById("topic-list");
const emptyHint = document.getElementById("empty-hint");
const statusEl = document.getElementById("status");
const topicChipsEl = document.getElementById("topic-chips");
const topicChipsEmpty = document.getElementById("topic-chips-empty");
const topicCountEl = document.getElementById("topic-count");
const messageListEl = document.getElementById("message-list");
const messageEmptyHint = document.getElementById("message-empty-hint");
const systemNotifyToggle = document.getElementById("system-notify-toggle");
const soundLevelInput = document.getElementById("sound-level-input");
const soundLevelLabel = document.getElementById("sound-level-label");
const clearMessagesBtn = document.getElementById("clear-messages");
const historyLimitInput = document.getElementById("history-limit-input");
const historyLimitValueInput = document.getElementById("history-limit-value");
const listHeightInput = document.getElementById("list-height-input");
const mainView = document.getElementById("main-view");
const settingsView = document.getElementById("settings-view");
const viewToggleBtn = document.getElementById("view-toggle");

const SETTINGS_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <line x1="4" y1="21" x2="4" y2="14"></line>
  <line x1="4" y1="10" x2="4" y2="3"></line>
  <line x1="12" y1="21" x2="12" y2="12"></line>
  <line x1="12" y1="8" x2="12" y2="3"></line>
  <line x1="20" y1="21" x2="20" y2="16"></line>
  <line x1="20" y1="12" x2="20" y2="3"></line>
  <line x1="1" y1="14" x2="7" y2="14"></line>
  <line x1="9" y1="8" x2="15" y2="8"></line>
  <line x1="17" y1="16" x2="23" y2="16"></line>
</svg>`;

// 消息列表图标：设置页里用来"返回消息列表"，避免跟"关闭弹窗"的 X 搞混
const MESSAGE_LIST_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <line x1="8" y1="6" x2="21" y2="6"></line>
  <line x1="8" y1="12" x2="21" y2="12"></line>
  <line x1="8" y1="18" x2="21" y2="18"></line>
  <line x1="3" y1="6" x2="3.01" y2="6"></line>
  <line x1="3" y1="12" x2="3.01" y2="12"></line>
  <line x1="3" y1="18" x2="3.01" y2="18"></line>
</svg>`;

const ATTACH_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path>
</svg>`;

// ntfy 官方那套优先级图标的简化版：5/4 红色向上箭头(3/2个)，3 蓝色等号，2/1 灰色向下箭头(2/3个)
const PRIORITY_ICONS = {
  5: {
    color: "#d9534f",
    label: browser.i18n.getMessage("prioUrgent"),
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
      <polyline points="7 10 12 5 17 10"></polyline>
      <polyline points="7 16 12 11 17 16"></polyline>
      <polyline points="7 22 12 17 17 22"></polyline>
    </svg>`
  },
  4: {
    color: "#d9534f",
    label: browser.i18n.getMessage("prioHigh"),
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
      <polyline points="7 12 12 7 17 12"></polyline>
      <polyline points="7 18 12 13 17 18"></polyline>
    </svg>`
  },
  3: {
    color: "#2f80ed",
    label: browser.i18n.getMessage("prioDefault"),
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
      <line x1="5" y1="9" x2="19" y2="9"></line>
      <line x1="5" y1="15" x2="19" y2="15"></line>
    </svg>`
  },
  2: {
    color: "#999",
    label: browser.i18n.getMessage("prioLow"),
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
      <polyline points="7 7 12 12 17 7"></polyline>
      <polyline points="7 13 12 18 17 13"></polyline>
    </svg>`
  },
  1: {
    color: "#999",
    label: browser.i18n.getMessage("prioMin"),
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
      <polyline points="7 5 12 10 17 5"></polyline>
      <polyline points="7 11 12 16 17 11"></polyline>
      <polyline points="7 17 12 22 17 17"></polyline>
    </svg>`
  }
};

// 用 DOMParser 把内置的 SVG 图标字符串转成真实 DOM 节点，避免用 innerHTML 塞标记
// （这些字符串都是硬编码的图标，不含任何用户/网络数据，只是商店审核的自动扫描器不认这个区别，一律不让用 innerHTML）
function svgToElement(svgMarkup) {
  const doc = new DOMParser().parseFromString(svgMarkup, "image/svg+xml");
  return document.importNode(doc.documentElement, true);
}

function setView(view) {
  const showSettings = view === "settings";
  mainView.classList.toggle("hidden", showSettings);
  settingsView.classList.toggle("hidden", !showSettings);
  updateChipTruncation();
  updateServerNameTruncation();
  fitListHeight();
  updateSoundLevelLabel();
  viewToggleBtn.replaceChildren(svgToElement(showSettings ? MESSAGE_LIST_ICON : SETTINGS_ICON));
  viewToggleBtn.title = browser.i18n.getMessage(showSettings ? "backTitle" : "settingsTitle");
}

viewToggleBtn.addEventListener("click", () => {
  const inSettings = !settingsView.classList.contains("hidden");
  setView(inSettings ? "main" : "settings");
});

async function getTopics() {
  const { topics } = await browser.storage.local.get({ topics: [] });
  return topics;
}

async function setTopics(topics) {
  await browser.storage.local.set({ topics });
}

function render(topics) {
  listEl.replaceChildren();
  emptyHint.style.display = topics.length === 0 ? "block" : "none";

  for (const topic of topics) {
    const li = document.createElement("li");

    const name = document.createElement("a");
    name.className = "topic-link topic-list-name";
    name.href = topicPageUrl(topic);
    name.target = "_blank";
    name.rel = "noopener noreferrer";
    name.textContent = topicName(topic);
    name.title = topicFullName(topic);

    // 非 ntfy.sh 的频道在名字下方用小字标出服务器
    const label = document.createElement("span");
    label.className = "topic-label";
    label.appendChild(name);
    const { server } = parseSubscription(topic);
    if (server !== DEFAULT_SERVER) {
      const host = document.createElement("span");
      host.className = "topic-server";
      host.textContent = serverLabel(server);
      label.appendChild(host);
    }

    const removeBtn = document.createElement("button");
    removeBtn.textContent = browser.i18n.getMessage("unsubscribeButton");
    removeBtn.addEventListener("click", async () => {
      const current = await getTopics();
      const remaining = current.filter((t) => t !== topic);
      // 这台服务器的最后一个频道也退订了，就把它的登录凭据一起删掉，不留明文密码在存储和以后的备份里
      const { server: removedServer } = parseSubscription(topic);
      const update = { topics: remaining };
      if (!remaining.some((t) => parseSubscription(t).server === removedServer)) {
        const { serverAuth = {} } = await browser.storage.local.get({ serverAuth: {} });
        if (removedServer in serverAuth) {
          delete serverAuth[removedServer];
          update.serverAuth = serverAuth;
        }
      }
      await browser.storage.local.set(update);
    });

    li.appendChild(label);
    li.appendChild(removeBtn);
    listEl.appendChild(li);
  }

  renderTopicChips(topics);
  renderServers(topics);
  renderStatusTooltip();
  updateServerNameTruncation();
}

// 自建服务器的登录：每个用到的非 ntfy.sh 服务器一项，小圆点是这台服务器的连接状态。
// 登录方式用下拉框明确选（不登录 / 用户名和密码 / 访问令牌），不靠输入内容猜。
// 凭据存在 serverAuth（服务器地址 -> 凭据对象，见 shared.js 的 normalizeCredential），后台监听到变化会重连这台服务器。
// 平时收起，点"服务器登录"展开；刚订阅一个还没设置登录的私服时自动展开，免得找不到入口
const serverSection = document.getElementById("server-section");
const serverAuthToggle = document.getElementById("server-auth-toggle");
const serverAuthPanel = document.getElementById("server-auth-panel");
const serverListEl = document.getElementById("server-list");
let currentServerStatus = {};
let serverAuthExpanded = false;

function setServerAuthExpanded(expanded) {
  serverAuthExpanded = expanded;
  serverAuthPanel.classList.toggle("hidden", !expanded);
  serverAuthToggle.setAttribute("aria-expanded", String(expanded));
  updateServerNameTruncation();
  scheduleFitListHeight();
}

serverAuthToggle.addEventListener("click", () => setServerAuthExpanded(!serverAuthExpanded));

const AUTH_TYPES = [
  { value: "none", key: "authTypeNone" },
  { value: "basic", key: "authTypeBasic" },
  { value: "token", key: "authTypeToken" }
];

function makeAuthInput(type, placeholderKey, value) {
  const el = document.createElement("input");
  el.type = type;
  el.className = "server-credential";
  el.autocomplete = "off";
  el.placeholder = browser.i18n.getMessage(placeholderKey);
  el.value = value || "";
  return el;
}

async function saveCredential(server, credential) {
  const { serverAuth: latest = {} } = await browser.storage.local.get({ serverAuth: {} });
  const normalized = normalizeCredential(credential);
  if (normalized) latest[server] = normalized;
  else delete latest[server];
  await browser.storage.local.set({ serverAuth: latest });
}

const EDIT_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M12 20h9"></path>
  <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
</svg>`;

// 刚订阅、还没设置过登录的私服：直接进入编辑状态，方便第一次填写。只存在弹窗内存里
const pendingEditServers = new Set();

function credentialSummary(credential) {
  if (!credential) return browser.i18n.getMessage("authTypeNone");
  if (credential.type === "basic") return credential.username;
  return browser.i18n.getMessage("authTypeToken");
}

// 每台服务器一项，两种状态：
// - 摘要：一行，右侧显示当前登录方式（用户名 / 访问令牌 / 不登录），点它进入编辑
// - 编辑：下拉框选登录方式 + 输入框 + 登录/取消按钮。打字时不保存，点登录或回车才保存并让后台重连，
//   避免填完用户名切到密码框时就先拿空密码连一次
function renderServerItem(server, credential, editing) {
  const li = document.createElement("li");
  li.dataset.server = server;

  const head = document.createElement("div");
  head.className = "server-head";
  const dot = document.createElement("span");
  dot.className = `status status-${currentServerStatus[server] || "idle"}`;
  dot.dataset.server = server;
  const name = document.createElement("span");
  name.className = "server-name";
  name.textContent = serverLabel(server);
  name.title = server;
  head.append(dot, name);
  li.appendChild(head);

  const rerender = (cred, edit) => {
    li.replaceWith(renderServerItem(server, cred, edit));
    updateServerNameTruncation();
    scheduleFitListHeight();
  };

  if (!editing) {
    const summary = document.createElement("button");
    summary.type = "button";
    summary.className = "server-auth-summary";
    summary.title = browser.i18n.getMessage("editSignInTitle");
    const text = document.createElement("span");
    text.className = "server-auth-summary-text";
    text.textContent = credentialSummary(credential);
    summary.append(text, svgToElement(EDIT_ICON));
    summary.addEventListener("click", () => rerender(credential, true));
    head.appendChild(summary);

    // 连接失败时提示检查登录信息。EventSource 拿不到状态码，分不清是密码错还是网络问题，只能笼统提示
    const hint = document.createElement("p");
    hint.className = "server-error-hint";
    hint.dataset.server = server;
    hint.textContent = browser.i18n.getMessage("serverErrorHint");
    hint.hidden = currentServerStatus[server] !== "error";
    li.appendChild(hint);
    return li;
  }

  const select = document.createElement("select");
  select.className = "server-auth-type";
  for (const t of AUTH_TYPES) {
    const option = document.createElement("option");
    option.value = t.value;
    option.textContent = browser.i18n.getMessage(t.key);
    select.appendChild(option);
  }
  select.value = credential ? credential.type : "none";
  head.appendChild(select);

  // 用 form 包起来，输入框里回车等于点登录
  const form = document.createElement("form");
  form.className = "server-auth-fields";
  const inputs = document.createElement("div");
  inputs.className = "server-auth-inputs";
  const actions = document.createElement("div");
  actions.className = "server-auth-actions";
  const submitBtn = document.createElement("button");
  submitBtn.type = "submit";
  submitBtn.className = "primary-btn";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.textContent = browser.i18n.getMessage("cancelButton");
  actions.append(submitBtn, cancelBtn);
  form.append(inputs, actions);
  li.appendChild(form);

  let readCredential = () => null;

  function renderInputs() {
    inputs.replaceChildren();
    const type = select.value;
    submitBtn.textContent = browser.i18n.getMessage(type === "none" ? "confirmButton" : "signInButton");
    if (type === "basic") {
      const user = makeAuthInput("text", "authUsernamePlaceholder",
        credential && credential.type === "basic" ? credential.username : "");
      const pass = makeAuthInput("password", "authPasswordPlaceholder",
        credential && credential.type === "basic" ? credential.password : "");
      inputs.append(user, pass);
      readCredential = () => {
        if (!user.value.trim()) {
          user.focus();
          return undefined;
        }
        return { type: "basic", username: user.value.trim(), password: pass.value };
      };
    } else if (type === "token") {
      const token = makeAuthInput("password", "authTokenPlaceholder",
        credential && credential.type === "token" ? credential.token : "");
      inputs.append(token);
      readCredential = () => {
        if (!token.value.trim()) {
          token.focus();
          return undefined;
        }
        return { type: "token", token: token.value.trim() };
      };
    } else {
      readCredential = () => null;
    }
    scheduleFitListHeight();
  }

  select.addEventListener("change", renderInputs);
  renderInputs();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const next = readCredential();
    if (next === undefined) return; // 必填项没填，焦点已经移过去
    pendingEditServers.delete(server);
    await saveCredential(server, next);
    rerender(normalizeCredential(next), false);
  });

  cancelBtn.addEventListener("click", () => {
    pendingEditServers.delete(server);
    rerender(credential, false);
  });

  return li;
}

async function renderServers(topics) {
  const servers = [...new Set(topics.map((t) => parseSubscription(t).server))]
    .filter((s) => s !== DEFAULT_SERVER);
  serverSection.classList.toggle("hidden", servers.length === 0);
  const { serverAuth = {} } = await browser.storage.local.get({ serverAuth: {} });

  // 已经在列表里的服务器沿用原来的节点：订阅列表一变就整体重建的话，
  // 用户正在编辑的登录表单（已输入未保存的内容）会被清掉
  const existing = new Map([...serverListEl.children].map((li) => [li.dataset.server, li]));
  const items = servers.map((server) =>
    existing.get(server) ||
    renderServerItem(server, normalizeCredential(serverAuth[server]), pendingEditServers.has(server))
  );
  serverListEl.replaceChildren(...items);
  updateServerNameTruncation();
  scheduleFitListHeight();
}

// 域名太长被截断时末尾渐隐（和频道标签同一套做法），完整地址见悬停提示。
// 收起时量不出宽度，展开时再调一次
function updateServerNameTruncation() {
  if (settingsView.classList.contains("hidden")) return;
  if (!serverAuthExpanded) return;
  for (const name of serverListEl.querySelectorAll(".server-name")) {
    name.classList.toggle("truncated", name.scrollWidth > name.clientWidth);
  }
}

function renderServerStatus(serverStatus) {
  currentServerStatus = serverStatus || {};
  renderStatusTooltip();
  for (const dot of serverListEl.querySelectorAll(".status[data-server]")) {
    dot.className = `status status-${currentServerStatus[dot.dataset.server] || "idle"}`;
  }
  for (const hint of serverListEl.querySelectorAll(".server-error-hint")) {
    hint.hidden = currentServerStatus[hint.dataset.server] !== "error";
  }
  scheduleFitListHeight();
}

// 频道超过这个数量时，标签改成定宽缩略显示，避免订阅多了把消息列表挤到下面去
const COMPACT_CHIP_THRESHOLD = 3;

// 当前筛选的频道（null 表示显示全部）。只存在弹窗内存里，重新打开弹窗就回到全部
let activeTopicFilter = null;
let currentTopics = [];
let currentMessages = [];

function setTopicFilter(topic) {
  activeTopicFilter = topic;
  renderTopicChips(currentTopics);
  renderMessages(currentMessages);
}

function renderTopicChips(topics) {
  currentTopics = topics;
  // 筛选中的频道被退订了，就退出筛选
  if (activeTopicFilter !== null && !topics.includes(activeTopicFilter)) {
    activeTopicFilter = null;
    renderMessages(currentMessages);
  }

  topicChipsEl.replaceChildren();
  topicChipsEmpty.style.display = topics.length === 0 ? "block" : "none";
  topicCountEl.textContent = topics.length > 0 ? `(${topics.length})` : "";
  topicChipsEl.classList.toggle("compact", topics.length > COMPACT_CHIP_THRESHOLD);

  for (const topic of topics) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "topic-chip";
    chip.classList.toggle("active", topic === activeTopicFilter);
    // 自建服务器的频道换成主题绿，和 ntfy.sh 的蓝色区分开
    chip.classList.toggle("private", parseSubscription(topic).server !== DEFAULT_SERVER);
    chip.title = topicFullName(topic);

    // 文字单独包一层：渐变遮罩只加在文字上，不影响标签本身的圆角背景
    const text = document.createElement("span");
    text.className = "topic-chip-text";
    text.textContent = topicName(topic);
    chip.appendChild(text);

    // 左键：切换"只看这个频道"
    chip.addEventListener("click", () => {
      setTopicFilter(activeTopicFilter === topic ? null : topic);
    });
    // 右键：打开频道的 ntfy 网页
    chip.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      browser.tabs.create({ url: topicPageUrl(topic) });
      window.close();
    });

    topicChipsEl.appendChild(chip);
  }

  updateChipTruncation();
  scheduleFitListHeight();
}

// 只给真的被截断的标签加渐变，短名字保持原样。
// 主界面隐藏时（在设置页订阅新频道）量不出宽度，切回主界面时 setView 会再调一次
function updateChipTruncation() {
  if (mainView.classList.contains("hidden")) return;
  for (const text of topicChipsEl.querySelectorAll(".topic-chip-text")) {
    text.classList.toggle("truncated", text.scrollWidth > text.clientWidth);
  }
  // 消息列表里的频道名同理：固定一行，被截断的才加渐隐（全称见悬停提示）
  for (const name of messageListEl.querySelectorAll(".msg-topic")) {
    name.classList.toggle("truncated", name.scrollWidth > name.clientWidth);
  }
}

function renderStatus(status) {
  statusEl.className = `status status-${status || "idle"}`;
}

// 状态灯的悬停提示：逐台列出服务器和它的连接状态。
// ntfy.sh 固定排第一，私服按订阅先后（和设置页"服务器登录"列表同一顺序）
const STATUS_LABEL_KEYS = {
  idle: "statusIdle",
  connecting: "statusConnecting",
  open: "statusOpen",
  error: "statusError"
};

function renderStatusTooltip() {
  const ordered = [...new Set(currentTopics.map((t) => parseSubscription(t).server))];
  const known = Object.keys(currentServerStatus);
  // 刚订阅、后台还没发布状态的服务器也列出来（按未连接显示）；刚退订、后台还没断开的排在最后
  const servers = [...ordered, ...known.filter((s) => !ordered.includes(s))]
    .sort((a, b) => (a === DEFAULT_SERVER ? -1 : b === DEFAULT_SERVER ? 1 : 0));
  const heading = document.createElement("div");
  heading.className = "status-tooltip-title";
  heading.textContent = browser.i18n.getMessage("statusTitle");
  const rows = [heading];
  if (servers.length === 0) {
    const row = document.createElement("div");
    row.textContent = browser.i18n.getMessage("statusIdle");
    rows.push(row);
  }
  for (const server of servers) {
    const status = currentServerStatus[server] || "idle";
    const row = document.createElement("div");
    row.className = "status-tooltip-row";
    const dot = document.createElement("span");
    dot.className = `status status-${status}`;
    // 域名和状态分两栏：域名太长时只截断域名，状态文字始终完整显示在右侧
    const name = document.createElement("span");
    name.className = "status-tooltip-name";
    name.textContent = server === DEFAULT_SERVER
      ? browser.i18n.getMessage("publicServerLabel")
      : serverLabel(server);
    const state = document.createElement("span");
    state.className = "status-tooltip-state";
    state.textContent = browser.i18n.getMessage(STATUS_LABEL_KEYS[status] || "statusIdle");
    row.append(dot, name, state);
    rows.push(row);
  }
  statusTooltipEl.replaceChildren(...rows);
  if (!statusTooltipEl.hidden) positionStatusTooltip();
}

// 自己画的悬停提示，不用原生 title：订阅后状态在 未连接/连接中/已连接 间变化、弹窗高度也在变，
// Firefox 的原生提示在鼠标停着不动时会不出来（实测订阅第一个频道后立刻指向状态灯，等很久都不显示）。
// 用 position: fixed，不撑大页面，不会引起弹窗尺寸变化
const statusTooltipEl = document.getElementById("status-tooltip");
const STATUS_TOOLTIP_DELAY_MS = 300;
let statusTooltipTimer = null;

function positionStatusTooltip() {
  const dot = statusEl.getBoundingClientRect();
  const margin = 8;
  const width = statusTooltipEl.offsetWidth;
  const left = Math.max(margin, Math.min(dot.right + margin - width, window.innerWidth - margin - width));
  statusTooltipEl.style.left = `${left}px`;
  statusTooltipEl.style.top = `${dot.bottom + 10}px`;
}

statusEl.addEventListener("mouseenter", () => {
  clearTimeout(statusTooltipTimer);
  statusTooltipTimer = setTimeout(() => {
    statusTooltipEl.hidden = false;
    positionStatusTooltip();
  }, STATUS_TOOLTIP_DELAY_MS);
});

statusEl.addEventListener("mouseleave", () => {
  clearTimeout(statusTooltipTimer);
  statusTooltipEl.hidden = true;
});

function formatTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return isToday ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

const URL_RE = /(https?:\/\/[^\s<>"']+)/g;

// 把文本里出现的 http(s) 链接转成可点击的 <a>，其余部分保持纯文本
function linkify(text) {
  const frag = document.createDocumentFragment();
  let lastIndex = 0;
  let match;

  URL_RE.lastIndex = 0;
  while ((match = URL_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      frag.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }

    const a = document.createElement("a");
    a.href = match[0];
    a.textContent = match[0];
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    // 避免同时触发外层整行的 msg.click 跳转
    a.addEventListener("click", (e) => e.stopPropagation());
    frag.appendChild(a);

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    frag.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
  return frag;
}

function flashButton(btn, text) {
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = text;
  setTimeout(() => {
    btn.disabled = false;
    btn.textContent = original;
  }, 1200);
}

// 弹窗这种非常规焦点场景下 navigator.clipboard 有时会失败，退回传统的 execCommand 方案
function copyText(text) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    if (!ok) console.error("[ntfy] execCommand(copy) 返回 false");
    return ok;
  } catch (e) {
    console.error("[ntfy] execCommand(copy) 抛出异常", e);
    return false;
  }
}

// 只支持 view/http/copy 三种动作，broadcast(安卓系统广播)在 background.js 里已经过滤掉了
async function runMessageAction(action, btn) {
  try {
    if (action.action === "view" && action.url) {
      await browser.tabs.create({ url: action.url });
      return;
    }
    if (action.action === "http" && action.url) {
      // 目标地址可能不是 ntfy.sh，用 no-cors 避免因为没有对应 host 权限 / 对方没设 CORS 头而报错
      // （反正是"发了就算"的操作按钮，不需要读响应内容）
      await fetch(action.url, {
        method: action.method || "POST",
        headers: action.headers || undefined,
        body: action.body || undefined,
        mode: "no-cors"
      });
      flashButton(btn, browser.i18n.getMessage("actionSent"));
      return;
    }
    if (action.action === "copy") {
      try {
        await navigator.clipboard.writeText(action.value || "");
        flashButton(btn, browser.i18n.getMessage("actionCopied"));
      } catch (e) {
        const ok = copyText(action.value || "");
        flashButton(btn, browser.i18n.getMessage(ok ? "actionCopied" : "actionFailed"));
      }
      return;
    }
  } catch (e) {
    flashButton(btn, browser.i18n.getMessage("actionFailed"));
  }
}

function renderMessages(allMessages) {
  currentMessages = allMessages;
  const messages = activeTopicFilter === null
    ? allMessages
    : allMessages.filter((m) => m.topic === activeTopicFilter);

  messageListEl.replaceChildren();
  messageEmptyHint.style.display = messages.length === 0 ? "block" : "none";
  scheduleFitListHeight();
  // 筛选中时"清除全部"只清当前频道，按钮文字跟着变，免得误删其他频道的消息
  clearMessagesBtn.textContent = browser.i18n.getMessage(
    activeTopicFilter === null ? "clearAllButton" : "clearChannelButton"
  );

  for (const msg of messages) {
    const li = document.createElement("li");

    const top = document.createElement("div");
    top.className = "msg-top";
    const topicSpan = document.createElement("a");
    topicSpan.className = "topic-link msg-topic";
    topicSpan.href = topicPageUrl(msg.topic);
    topicSpan.target = "_blank";
    topicSpan.rel = "noopener noreferrer";
    topicSpan.textContent = topicName(msg.topic);
    topicSpan.title = topicFullName(msg.topic);
    topicSpan.addEventListener("click", (e) => e.stopPropagation());

    const left = document.createElement("span");
    left.className = "msg-left";
    if (msg.priority && PRIORITY_ICONS[msg.priority]) {
      const p = PRIORITY_ICONS[msg.priority];
      const prioIcon = document.createElement("span");
      prioIcon.className = "msg-priority";
      prioIcon.style.color = p.color;
      prioIcon.title = browser.i18n.getMessage("priorityTooltip", [p.label]);
      prioIcon.appendChild(svgToElement(p.svg));
      left.appendChild(prioIcon);
    }
    if (msg.icon) {
      const iconImg = document.createElement("img");
      iconImg.className = "msg-icon";
      iconImg.src = msg.icon;
      iconImg.alt = "";
      left.appendChild(iconImg);
    }
    left.appendChild(topicSpan);

    const right = document.createElement("span");
    right.className = "msg-right";

    if (msg.hasAttachment) {
      const attachIcon = document.createElement("span");
      attachIcon.className = "msg-attach";
      attachIcon.title = browser.i18n.getMessage("hasAttachmentTitle");
      attachIcon.appendChild(svgToElement(ATTACH_ICON));
      right.appendChild(attachIcon);
    }

    const timeSpan = document.createElement("span");
    timeSpan.textContent = formatTime(msg.time);
    right.appendChild(timeSpan);

    const delBtn = document.createElement("button");
    delBtn.className = "msg-delete";
    delBtn.textContent = "×";
    delBtn.title = browser.i18n.getMessage("deleteButtonTitle");
    delBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const { messages: current = [] } = await browser.storage.local.get({ messages: [] });
      await browser.storage.local.set({
        messages: current.filter((m) => m.id !== msg.id)
      });
    });
    right.appendChild(delBtn);

    top.appendChild(left);
    top.appendChild(right);
    li.appendChild(top);

    // 命中 emoji 短码表的标签转成 emoji 前缀（跟 ntfy 官方客户端一致），没命中的当纯文本小标签展示
    const tags = msg.tags || [];
    const emojiPrefix = tags
      .map((t) => EMOJI_MAP[t])
      .filter(Boolean)
      .join("");
    const plainTags = tags.filter((t) => !EMOJI_MAP[t]);

    if (msg.title) {
      const title = document.createElement("div");
      title.className = "msg-title";
      title.textContent = emojiPrefix ? `${emojiPrefix} ${msg.title}` : msg.title;
      li.appendChild(title);
    }

    const body = document.createElement("div");
    body.className = "msg-body";
    // 没有标题时，emoji 前缀直接接在正文前面（跟 ntfy 官方客户端一致），不单独起一行
    if (!msg.title && emojiPrefix) {
      body.appendChild(document.createTextNode(`${emojiPrefix} `));
    }
    body.appendChild(linkify(msg.message));
    li.appendChild(body);

    if (plainTags.length > 0) {
      const tagsRow = document.createElement("div");
      tagsRow.className = "msg-tags";
      for (const tag of plainTags) {
        const chip = document.createElement("span");
        chip.className = "msg-tag-text";
        chip.textContent = tag;
        tagsRow.appendChild(chip);
      }
      li.appendChild(tagsRow);
    }

    if (msg.actions && msg.actions.length > 0) {
      const actionsRow = document.createElement("div");
      actionsRow.className = "msg-actions";
      for (const action of msg.actions) {
        const btn = document.createElement("button");
        btn.className = "msg-action-btn";
        btn.textContent = action.label || action.action;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          runMessageAction(action, btn);
        });
        actionsRow.appendChild(btn);
      }
      li.appendChild(actionsRow);
    }

    // 优先用消息自带的 click 跳转；没有的话如果带附件，点击整行去 ntfy 频道页看附件
    const fallbackUrl = msg.hasAttachment
      ? topicPageUrl(msg.topic)
      : null;
    const clickUrl = msg.click || fallbackUrl;
    if (clickUrl) {
      li.classList.add("clickable");
      li.addEventListener("click", () => {
        browser.tabs.create({ url: clickUrl });
      });
    }

    messageListEl.appendChild(li);
  }
  updateChipTruncation();
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  errorEl.textContent = "";

  const result = extractSubscription(input.value);
  if (result.error) {
    errorEl.textContent = result.error;
    return;
  }
  const topic = result.key;

  const topics = await getTopics();
  if (topics.includes(topic)) {
    errorEl.textContent = browser.i18n.getMessage("errAlreadySubscribed");
    return;
  }

  const { server } = parseSubscription(topic);
  if (server !== DEFAULT_SERVER) {
    const { serverAuth = {} } = await browser.storage.local.get({ serverAuth: {} });
    if (!normalizeCredential(serverAuth[server])) {
      pendingEditServers.add(server);
      setServerAuthExpanded(true);
    }
  }

  await setTopics([...topics, topic]);
  input.value = "";
});

// 感叹号标记在 label 里，点它不要顺带切换勾选框，它只负责悬停显示提示
document.getElementById("system-notify-info").addEventListener("click", (e) => e.preventDefault());

systemNotifyToggle.addEventListener("change", () => {
  browser.storage.local.set({ systemNotifyEnabled: systemNotifyToggle.checked });
});

// 提示音范围滑块：从左到右响铃的消息越来越多，像音量条。
// 滑块位置 → muteThreshold 存储值（"优先级 ≤ N 的消息不响"），存储格式沿用原来下拉框的
const SOUND_LEVELS = [
  { value: "all", key: "muteAll" },
  { value: "4", key: "muteP4" },
  { value: "3", key: "muteP3" },
  { value: "2", key: "muteP2" },
  { value: "1", key: "muteP1" },
  { value: "0", key: "muteNone" }
];

function soundLevelIndex(muteThreshold) {
  const index = SOUND_LEVELS.findIndex((l) => l.value === muteThreshold);
  return index === -1 ? 4 : index;
}

// 档位文字跟着滑块走：以滑块圆点中心为准居中，到两端时贴边，不超出滑块范围
const RANGE_THUMB_WIDTH = 16;

function updateSoundLevelLabel() {
  const index = Number(soundLevelInput.value);
  soundLevelLabel.textContent = browser.i18n.getMessage(SOUND_LEVELS[index].key);

  const trackWidth = soundLevelInput.clientWidth;
  if (trackWidth === 0) return; // 设置页隐藏时量不出宽度，切到设置页时 setView 会再调一次
  const ratio = index / (SOUND_LEVELS.length - 1);
  const thumbCenter = RANGE_THUMB_WIDTH / 2 + ratio * (trackWidth - RANGE_THUMB_WIDTH);
  const labelWidth = soundLevelLabel.offsetWidth;
  const left = Math.min(trackWidth - labelWidth, Math.max(0, thumbCenter - labelWidth / 2));
  soundLevelLabel.style.left = `${left}px`;
}

soundLevelInput.addEventListener("input", updateSoundLevelLabel);
soundLevelInput.addEventListener("change", () => {
  const level = SOUND_LEVELS[Number(soundLevelInput.value)];
  browser.storage.local.set({ muteThreshold: level.value });
});

clearMessagesBtn.addEventListener("click", async () => {
  if (activeTopicFilter === null) {
    await browser.storage.local.set({ messages: [] });
    return;
  }
  const { messages = [] } = await browser.storage.local.get({ messages: [] });
  await browser.storage.local.set({
    messages: messages.filter((m) => m.topic !== activeTopicFilter)
  });
});

async function commitHistoryLimit(limit) {
  historyLimitInput.value = limit;
  historyLimitValueInput.value = limit;

  const { messages = [] } = await browser.storage.local.get({ messages: [] });
  const update = { historyLimit: limit };
  if (messages.length > limit) {
    update.messages = messages.slice(0, limit);
  }
  await browser.storage.local.set(update);
}

// 拖动滑块时实时同步数字框，松手（change）再落盘，避免拖动过程中疯狂写存储
historyLimitInput.addEventListener("input", () => {
  historyLimitValueInput.value = historyLimitInput.value;
});
historyLimitInput.addEventListener("change", () => {
  commitHistoryLimit(clampHistoryLimit(historyLimitInput.value));
});

// 数字框输入时实时同步滑块，失焦/回车（change）再落盘
historyLimitValueInput.addEventListener("input", () => {
  const limit = parseInt(historyLimitValueInput.value, 10);
  if (Number.isFinite(limit)) {
    historyLimitInput.value = limit;
  }
});
historyLimitValueInput.addEventListener("change", () => {
  commitHistoryLimit(clampHistoryLimit(historyLimitValueInput.value));
});

// 用户设定的列表高度；实际生效的高度还要受弹窗剩余空间限制，见 fitListHeight
let userListHeight = DEFAULT_LIST_HEIGHT;

function applyListHeight(height) {
  userListHeight = height;
  fitListHeight();
}

// Firefox 弹窗最高 600px，内容超出后整个弹窗出现竖向滚动条，滚动条再挤占宽度又引出横向滚动条。
// 标题栏、频道标签（订阅越多行数越多）等占的高度不固定，所以不能只靠固定上限：
// 先按用户设定值排版，量出整页超出 600 多少，再从列表高度里扣掉
const POPUP_MAX_HEIGHT = 600;
let fitScheduled = false;

// 设置页不同：订阅列表不单独滚动，超高时设置页整体在弹窗内滚动。
// 以前是订阅列表先自己滚动、压到最小再改成整页滚动，多订阅一个频道滚动方式就跳变，体验不一致

// 重算时会先去掉高度限制量自然高度，那一瞬间滚动区域不再溢出，浏览器会把 scrollTop 清零。
// 状态灯变化（比如私服连不上，每 10 秒重试一次，在连接中/连接失败之间来回切）、收到新消息都会触发重算，
// 不保存滚动位置的话，用户正在往下翻的设置页、消息列表会被反复拉回顶部（实测踩过）
function fitListHeight() {
  const settingsScroll = settingsView.scrollTop;
  const messageScroll = messageListEl.scrollTop;
  fitListHeightInner();
  settingsView.scrollTop = settingsScroll;
  messageListEl.scrollTop = messageScroll;
}

function fitListHeightInner() {
  const root = document.documentElement;
  root.style.setProperty("--message-list-max-height", `${userListHeight}px`);
  root.style.removeProperty("--settings-max-height");
  const overflow = root.scrollHeight - POPUP_MAX_HEIGHT;
  if (overflow <= 0) return;
  // 从列表的实际高度里扣，而不是从上限里扣：列表内容还没撑满上限时（比如订阅 6 个，
  // 列表约 200px、上限 220px），从上限扣出来的值仍大于实际高度，等于没收缩（实测踩过）
  if (!mainView.classList.contains("hidden")) {
    const fitted = Math.max(MIN_LIST_HEIGHT, messageListEl.offsetHeight - overflow);
    root.style.setProperty("--message-list-max-height", `${fitted}px`);
  } else {
    // 设置页整体在弹窗内滚动，弹窗不超过 600px，不出现整页的竖向 + 横向滚动条
    root.style.setProperty("--settings-max-height", `${settingsView.offsetHeight - overflow}px`);
  }
}

// 消息、频道（标签和设置页列表）重新渲染后布局会变，合并到下一帧统一重算一次
function scheduleFitListHeight() {
  if (fitScheduled) return;
  fitScheduled = true;
  requestAnimationFrame(() => {
    fitScheduled = false;
    fitListHeight();
  });
}

function commitListHeight(height) {
  listHeightInput.value = height;
  applyListHeight(height);
  browser.storage.local.set({ messageListHeight: height });
}

// 不显示具体数值（实际高度还受弹窗剩余空间限制，数字没有意义），只在两端标"紧凑/最大"。
// 松手（change）才落盘
listHeightInput.addEventListener("change", () => {
  commitListHeight(clampListHeight(listHeightInput.value));
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.topics) render(changes.topics.newValue || []);
  if (changes.status) renderStatus(changes.status.newValue);
  if (changes.serverStatus) renderServerStatus(changes.serverStatus.newValue);
  if (changes.messages) renderMessages(changes.messages.newValue || []);
});

(async () => {
  const {
    topics,
    status,
    serverStatus,
    messages,
    systemNotifyEnabled,
    muteThreshold,
    historyLimit,
    messageListHeight
  } = await browser.storage.local.get({
    topics: [],
    status: "idle",
    serverStatus: {},
    messages: [],
    systemNotifyEnabled: true,
    muteThreshold: DEFAULT_MUTE_THRESHOLD,
    historyLimit: DEFAULT_HISTORY_LIMIT,
    messageListHeight: DEFAULT_LIST_HEIGHT
  });
  currentServerStatus = serverStatus;
  renderStatusTooltip();
  applyListHeight(messageListHeight);
  listHeightInput.value = messageListHeight;
  render(topics);
  renderStatus(status);
  renderMessages(messages);
  systemNotifyToggle.checked = systemNotifyEnabled;
  soundLevelInput.value = soundLevelIndex(muteThreshold);
  updateSoundLevelLabel();
  historyLimitInput.value = historyLimit;
  historyLimitValueInput.value = historyLimit;

  // 一个频道都没订阅时，直接打开设置页方便新用户找到订阅入口
  setView(topics.length === 0 ? "settings" : "main");

  // 打开弹窗即视为已读，清零角标
  await browser.storage.local.set({ unreadCount: 0 });
})();

// 备份与恢复放在独立标签页里做：Firefox 弹窗一打开文件选择框就会关闭，选好的文件收不到
document.getElementById("open-backup").addEventListener("click", () => {
  browser.tabs.create({ url: browser.runtime.getURL("backup.html") });
  window.close();
});
