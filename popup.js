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

function setView(view) {
  hideInfoTooltip();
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

const GRIP_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 16" fill="currentColor">
  <circle cx="3" cy="3" r="1.4"/><circle cx="7" cy="3" r="1.4"/>
  <circle cx="3" cy="8" r="1.4"/><circle cx="7" cy="8" r="1.4"/>
  <circle cx="3" cy="13" r="1.4"/><circle cx="7" cy="13" r="1.4"/>
</svg>`;

// 订阅列表按手柄拖，频道标签整个拖；拖完写回 topics，两处和看板左栏一起按新顺序重绘
// 拖动中别处改了 topics（看板排序、恢复备份）就推迟重绘，否则正在拖的元素被换掉，松手后列表里多出一行
let pendingTopics = null;
const flushPendingRender = () => {
  if (!pendingTopics) return;
  const topics = pendingTopics;
  pendingTopics = null;
  render(topics);
};
const topicListSort = makeSortable(listEl, { item: "li", handle: ".drag-handle", onDragEnd: flushPendingRender });
const topicChipsSort = makeSortable(topicChipsEl, { item: ".topic-chip", axis: "wrap", onDragEnd: flushPendingRender });

function render(topics) {
  if (topicListSort.dragging || topicChipsSort.dragging) {
    pendingTopics = topics;
    return;
  }
  listEl.replaceChildren();
  emptyHint.style.display = topics.length === 0 ? "block" : "none";

  for (const topic of topics) {
    const li = document.createElement("li");
    li.dataset.key = topic;

    // 拖动手柄：只从这里拖，频道名是链接、按钮要能正常点
    const grip = document.createElement("span");
    grip.className = "drag-handle";
    grip.title = browser.i18n.getMessage("dragToReorderTitle");
    grip.appendChild(svgToElement(GRIP_ICON));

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
      // 这个频道收到过的消息由后台监听到 topics 变化后一起删掉（messages 只由后台写，见 background.js）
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

    li.appendChild(grip);
    li.appendChild(label);
    li.appendChild(removeBtn);
    listEl.appendChild(li);
  }

  renderTopicChips(topics);
  renderServers(topics);
  renderStatusTooltip();
  updateServerNameTruncation();
}

// 服务器登录：每个用到的服务器一项（ntfy.sh 排第一，可选登录，给 ntfy.sh 账号读受保护的频道用），小圆点是这台服务器的连接状态。
// 登录方式用下拉框明确选（不登录 / 用户名和密码 / 访问令牌），不靠输入内容猜。
// 凭据存在 serverAuth（服务器地址 -> 凭据对象，见 shared.js 的 normalizeCredential），后台监听到变化会重连这台服务器。
// 平时收起，点"服务器登录"展开；刚订阅一个还没设置登录的私服、或打开弹窗时有私服连接失败，自动展开，免得找不到入口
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

// 和 popup.html 里"系统通知"旁边的感叹号同一个图标
const INFO_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="7" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>`;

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
  // 记下建这一项时的凭据，别处（恢复备份、另一个窗口）改了凭据时 renderServers 据此重建
  li.dataset.credential = JSON.stringify(credential || null);
  if (editing) li.dataset.editing = "1";

  const head = document.createElement("div");
  head.className = "server-head";
  const dot = document.createElement("span");
  dot.className = `status status-${currentServerStatus[server] || "idle"}`;
  dot.dataset.server = server;
  const name = document.createElement("span");
  name.className = "server-name";
  name.textContent = server === DEFAULT_SERVER
    ? browser.i18n.getMessage("publicServerLabel")
    : serverLabel(server);
  name.title = server;
  head.append(dot, name);
  // ntfy.sh 绝大多数人不登录：名字旁边放一个和"系统通知"一样的感叹号，悬停说明这一项是做什么的，免得以为必须填
  if (server === DEFAULT_SERVER) {
    name.classList.add("server-name-fit");
    const info = document.createElement("span");
    info.className = "info-mark server-info";
    info.title = browser.i18n.getMessage("publicServerAuthNote");
    info.appendChild(svgToElement(INFO_ICON));
    head.appendChild(info);
  }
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
    if (credential) hint.dataset.signedIn = "1";
    li.appendChild(hint);
    updateServerHint(hint);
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

// 每台订阅中的服务器一项，ntfy.sh 固定排第一（用来登录 ntfy.sh 账号、读受保护的频道），私服按订阅先后
async function renderServers(topics) {
  const servers = [...new Set(topics.map((t) => parseSubscription(t).server))]
    .sort((a, b) => (a === DEFAULT_SERVER ? -1 : b === DEFAULT_SERVER ? 1 : 0));
  serverSection.classList.toggle("hidden", servers.length === 0);
  const { serverAuth = {} } = await browser.storage.local.get({ serverAuth: {} });

  // 已经在列表里的服务器沿用原来的节点：订阅列表一变就整体重建的话，
  // 用户正在编辑的登录表单（已输入未保存的内容）会被清掉。
  // 不在编辑、但凭据被别处改了的要重建，否则摘要和提示（已登录/没登录）还是旧的
  const existing = new Map([...serverListEl.children].map((li) => [li.dataset.server, li]));
  const items = servers.map((server) => {
    const credential = normalizeCredential(serverAuth[server]);
    const li = existing.get(server);
    if (li && (li.dataset.editing || li.dataset.credential === JSON.stringify(credential))) return li;
    return renderServerItem(server, credential, pendingEditServers.has(server));
  });
  hideInfoTooltip();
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

// 服务器下方的提示：连上了但有频道没有读取权限（partial）时提示检查账号权限；全部频道都没权限（这时服务器是 error）时提示检查登录信息；
// 其它连接失败（断网、宕机、密码错）提示检查登录信息，哪怕它恰好也有没权限的频道
function updateServerHint(hint) {
  const server = hint.dataset.server;
  const status = currentServerStatus[server];
  const own = currentTopics.filter((t) => parseSubscription(t).server === server);
  const allDenied = own.length > 0 && own.every((t) => deniedTopics.has(t));
  hint.hidden = status !== "error" && status !== "partial";
  // 部分频道没权限多半是账号没授权这几个频道；全部没权限多半是没登录或登错了账号
  // ntfy.sh 普通的连接失败多半是网络问题，不让不登录的大多数人去查登录信息
  let key = server === DEFAULT_SERVER ? "statusError" : "serverErrorHint";
  // 没登录时部分频道没权限：要的是登录，不是"检查账号权限"（比如 ntfy.sh 上订了别人设成私有的保留频道）
  if (status === "partial") key = hint.dataset.signedIn ? "serverDeniedHint" : "serverDeniedSignInHint";
  else if (status === "error" && allDenied) key = hint.dataset.signedIn ? "serverAllDeniedHint" : "serverAllDeniedSignInHint";
  hint.textContent = browser.i18n.getMessage(key);
}

// 没有读取权限、后台已经暂停接收的频道（见 background.js 的 checkTopicAccess）：
// 订阅列表里在频道名下方标红字，频道标签变灰、悬停提示里说明原因
let deniedTopics = new Set();

function applyDeniedTopics() {
  const hint = browser.i18n.getMessage("topicDeniedHint");
  for (const li of listEl.querySelectorAll("li[data-key]")) {
    const denied = deniedTopics.has(li.dataset.key);
    const label = li.querySelector(".topic-label");
    let mark = label.querySelector(".topic-denied");
    if (denied && !mark) {
      mark = document.createElement("span");
      mark.className = "topic-denied";
      mark.textContent = browser.i18n.getMessage("topicDeniedLabel");
      mark.title = hint;
      label.appendChild(mark);
    } else if (!denied && mark) {
      mark.remove();
    }
  }
  for (const chip of topicChipsEl.querySelectorAll(".topic-chip[data-key]")) {
    const denied = deniedTopics.has(chip.dataset.key);
    chip.classList.toggle("denied", denied);
    const full = topicFullName(chip.dataset.key);
    chip.title = denied ? `${full}\n${hint}` : full;
  }
  for (const el of serverListEl.querySelectorAll(".server-error-hint")) updateServerHint(el);
  scheduleFitListHeight();
}

function renderServerStatus(serverStatus) {
  currentServerStatus = serverStatus || {};
  renderStatusTooltip();
  for (const dot of serverListEl.querySelectorAll(".status[data-server]")) {
    dot.className = `status status-${currentServerStatus[dot.dataset.server] || "idle"}`;
  }
  for (const hint of serverListEl.querySelectorAll(".server-error-hint")) updateServerHint(hint);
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
    chip.dataset.key = topic;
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

  // 切换筛选也会走到这里整排重建，没权限的标记要每次重新加上（订阅列表的标记幂等，一起刷一遍）
  applyDeniedTopics();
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

const statusTooltip = setupStatusTooltip(statusEl, document.getElementById("status-tooltip"));

function renderStatusTooltip() {
  statusTooltip.update(currentTopics, currentServerStatus);
}

// 未读消息要在列表里真正露出来过才算读过（以前是打开弹窗就全部清零）。
// 设置页挡住时消息列表不显示，自然不会算读过
const readTracker = createReadTracker({
  root: messageListEl,
  isActive: () => !mainView.classList.contains("hidden")
});

function renderMessages(allMessages) {
  currentMessages = allMessages;
  const messages = activeTopicFilter === null
    ? allMessages
    : allMessages.filter((m) => m.topic === activeTopicFilter);

  messageEmptyHint.style.display = messages.length === 0 ? "block" : "none";
  // 筛选中时"清除全部"只清当前频道，按钮文字跟着变，免得误删其他频道的消息。
  // 列表一变（来了新消息、换了筛选），待确认的"确认清除 N 条"也作废，条数已经不对了
  disarmClear();
  readTracker.reset();
  messageListEl.replaceChildren(...messages.map((msg) => {
    const li = renderMessageItem(msg);
    readTracker.observe(li);
    return li;
  }));
  scheduleFitListHeight();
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

// 感叹号（.info-mark）的悬停说明：自己画，不用原生 title——原生提示一点击就消失，用户点感叹号想看说明反而看不到。
// 和状态灯的提示同一套样式（position: fixed 的浮层，不撑大弹窗）。用事件委托，ntfy.sh 那一项的感叹号是动态生成的也能用。
// 页面上写的 title（含 data-i18n-title 翻译过来的）在第一次悬停时挪到 data-tip，免得原生提示和自绘的一起出来
const infoTooltip = document.getElementById("info-tooltip");
let infoTooltipTimer = null;

function showInfoTooltip(mark) {
  // 等待显示的这 0.3 秒里感叹号可能被换掉了（服务器列表重建、切换视图），就不显示
  if (!mark.isConnected || !mark.offsetParent || !mark.dataset.tip) return;
  infoTooltip.textContent = mark.dataset.tip;
  infoTooltip.hidden = false;
  const r = mark.getBoundingClientRect();
  const margin = 8;
  const width = infoTooltip.offsetWidth;
  const left = Math.max(margin, Math.min(r.left + r.width / 2 - width / 2, window.innerWidth - margin - width));
  infoTooltip.style.left = `${left}px`;
  infoTooltip.style.top = `${r.bottom + 6}px`;
}

// 感叹号被移除或隐藏时收不到 mouseout，提示框会一直挂着：重建服务器列表、切换视图时主动收起
function hideInfoTooltip() {
  clearTimeout(infoTooltipTimer);
  infoTooltip.hidden = true;
}

document.addEventListener("mouseover", (e) => {
  const mark = e.target.closest && e.target.closest(".info-mark");
  if (!mark) return;
  if (mark.title) {
    mark.dataset.tip = mark.title;
    mark.removeAttribute("title");
  }
  clearTimeout(infoTooltipTimer);
  infoTooltipTimer = setTimeout(() => showInfoTooltip(mark), STATUS_TOOLTIP_DELAY_MS);
});

document.addEventListener("mouseout", (e) => {
  const mark = e.target.closest && e.target.closest(".info-mark");
  if (!mark || mark.contains(e.relatedTarget)) return;
  hideInfoTooltip();
});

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

// 确认规则和看板一致：清一个频道（筛选中）直接清；清除全部要确认。
// Firefox 的工具栏弹窗里 confirm() 会被拦下来弹不出，所以就地确认：
// 第一次点，按钮变成红色的"确认清除 N 条"，旁边出现"取消"；再点一次才清，点取消或几秒不动就恢复原样
const CLEAR_CONFIRM_MS = 5000;
const clearCancelBtn = document.getElementById("clear-cancel");
let clearArmTimer = null;

function disarmClear() {
  clearTimeout(clearArmTimer);
  clearArmTimer = null;
  clearCancelBtn.hidden = true;
  clearMessagesBtn.classList.remove("danger");
  clearMessagesBtn.textContent = browser.i18n.getMessage(
    activeTopicFilter === null ? "clearAllButton" : "clearChannelButton"
  );
}

clearMessagesBtn.addEventListener("click", () => {
  if (activeTopicFilter !== null) {
    deleteMessages({ topics: [activeTopicFilter] });
    return;
  }
  if (clearArmTimer) {
    disarmClear();
    deleteMessages({ all: true });
    return;
  }
  if (currentMessages.length === 0) return;
  clearMessagesBtn.classList.add("danger");
  clearMessagesBtn.textContent = browser.i18n.getMessage("clearConfirmButton", [String(currentMessages.length)]);
  clearCancelBtn.hidden = false;
  clearArmTimer = setTimeout(disarmClear, CLEAR_CONFIRM_MS);
});

clearCancelBtn.addEventListener("click", disarmClear);

// 条数调小时超出的旧消息由后台截掉（监听 historyLimit 变化，messages 只由后台写）
async function commitHistoryLimit(limit) {
  historyLimitInput.value = limit;
  historyLimitValueInput.value = limit;
  await browser.storage.local.set({ historyLimit: limit });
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
  if (changes.serverAuth && !changes.topics) renderServers(currentTopics);
  if (changes.deniedTopics) {
    deniedTopics = new Set(changes.deniedTopics.newValue || []);
    applyDeniedTopics();
  }
  // 新消息到达时 messages 和 unreadIds 在同一次写入里变：先更新未读，渲染时才知道哪些要高亮
  if (changes.unreadIds) readTracker.setUnread(changes.unreadIds.newValue || []);
  if (changes.messages) renderMessages(changes.messages.newValue || []);
});

(async () => {
  const {
    topics,
    status,
    serverStatus,
    deniedTopics: storedDenied,
    messages,
    unreadIds,
    systemNotifyEnabled,
    muteThreshold,
    historyLimit,
    messageListHeight
  } = await browser.storage.local.get({
    topics: [],
    status: "idle",
    serverStatus: {},
    deniedTopics: [],
    messages: [],
    unreadIds: [],
    systemNotifyEnabled: true,
    muteThreshold: DEFAULT_MUTE_THRESHOLD,
    historyLimit: DEFAULT_HISTORY_LIMIT,
    messageListHeight: DEFAULT_LIST_HEIGHT
  });
  currentServerStatus = serverStatus;
  deniedTopics = new Set(storedDenied);
  renderStatusTooltip();
  applyListHeight(messageListHeight);
  listHeightInput.value = messageListHeight;
  render(topics);
  renderStatus(status);
  readTracker.setUnread(unreadIds);
  renderMessages(messages);
  systemNotifyToggle.checked = systemNotifyEnabled;
  soundLevelInput.value = soundLevelIndex(muteThreshold);
  updateSoundLevelLabel();
  historyLimitInput.value = historyLimit;
  historyLimitValueInput.value = historyLimit;

  // 打开弹窗时有私服连接失败、或有频道没有读取权限，就默认展开"服务器登录"：多半是登录信息或账号权限不对，
  // 直接给出入口和提示。ntfy.sh 只看有没有频道没权限：普通的连接失败多半是网络问题，登录帮不上忙。
  // 只在打开时判断一次，之后状态变化不再自动开合，免得和用户手动收起打架
  const needsSignIn = topics.some((t) => {
    const { server } = parseSubscription(t);
    if (server === DEFAULT_SERVER) return deniedTopics.has(t);
    return serverStatus[server] === "error" || serverStatus[server] === "partial";
  });
  if (needsSignIn) setServerAuthExpanded(true);

  // 一个频道都没订阅时，直接打开设置页方便新用户找到订阅入口
  setView(topics.length === 0 ? "settings" : "main");
})();

// 备份与恢复放在独立标签页里做：Firefox 弹窗一打开文件选择框就会关闭，选好的文件收不到
document.getElementById("open-backup").addEventListener("click", () => {
  browser.tabs.create({ url: browser.runtime.getURL("backup.html") });
  window.close();
});

// 在标签页里打开消息看板。已经开着的话切过去，不重复开：
// extension.getViews 能拿到本插件自己打开的页面（不需要 tabs 权限），让那个页面自己把自己调到前台
const BOARD_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
  <polyline points="15 3 21 3 21 9"></polyline>
  <line x1="10" y1="14" x2="21" y2="3"></line>
</svg>`;

const openBoardBtn = document.getElementById("open-board");
openBoardBtn.appendChild(svgToElement(BOARD_ICON));
openBoardBtn.addEventListener("click", async () => {
  const board = browser.extension.getViews({ type: "tab" })
    .find((view) => view.location.pathname === "/board.html" && typeof view.focusBoard === "function");
  if (board) {
    // 在看板页面自己的上下文里执行，弹窗关掉也不影响它跑完
    board.focusBoard();
  } else {
    await browser.tabs.create({ url: browser.runtime.getURL("board.html") });
  }
  window.close();
});
