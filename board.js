// 消息看板：左边频道列表，右边选中频道（或全部）的消息流，可按关键词搜索。
// 读 storage.local、靠 storage.onChanged 实时刷新，和弹窗同一套机制；
// 只有"读过了哪些消息"要发消息给后台（由后台统一写 unreadIds）

applyI18n();

const BRAND = browser.i18n.getMessage("extName");

const statusEl = document.getElementById("status");
const channelListEl = document.getElementById("channel-list");
const streamEl = document.getElementById("stream");
const streamNameEl = document.getElementById("stream-name");
const streamServerEl = document.getElementById("stream-server");
const searchEl = document.getElementById("search");
const searchClearBtn = document.getElementById("search-clear");
const clearBtn = document.getElementById("clear");

// 清除按钮的几种文字长短不一（清除全部 / 清除此频道 / 清除所选频道 / 清除搜索结果），
// 直接换文字的话按钮宽度跟着变，左边的搜索框就会跳。所以几种文字都叠放在按钮里（同一个网格格子），
// 只显示当前那种，按钮宽度始终等于最长的那种，换语言也一样
const CLEAR_LABEL_KEYS = ["clearAllButton", "clearChannelButton", "boardClearSelectedButton", "boardClearResultsButton"];
const clearLabels = new Map(CLEAR_LABEL_KEYS.map((key) => {
  const span = document.createElement("span");
  span.textContent = browser.i18n.getMessage(key);
  return [key, span];
}));
clearBtn.replaceChildren(...clearLabels.values());

function setClearLabel(key) {
  for (const [k, span] of clearLabels) span.classList.toggle("active", k === key);
}
const messageListEl = document.getElementById("message-list");
const messageEmptyEl = document.getElementById("message-empty");

const statusTooltip = setupStatusTooltip(statusEl, document.getElementById("status-tooltip"));

let topics = [];
let messages = [];
let serverStatus = {};
// 没有读取权限、后台已经暂停接收的频道（订阅标识），见 background.js 的 checkTopicAccess
let deniedTopics = new Set();
// 选中的频道（订阅标识）。空集合表示"全部频道"。
// 普通点击单选；⌘ 点击（Windows/Linux 上 Ctrl 点击）把频道加入/移出选择，可以同时看几个频道
const selected = new Set();
let query = "";

function isVisible() {
  return document.visibilityState === "visible";
}

function inCurrentView(msg) {
  return selected.size === 0 || selected.has(msg.topic);
}

// 未读和弹窗、工具栏角标是同一份（存储里的 unreadIds）：
// 消息条目真正滚进消息流的可视区域、且看板在前台时才算读过。
// 看板在后台标签页时 IntersectionObserver 照样会报告"可见"，所以要加 isVisible 判断
// 消息流的标题栏（频道名、搜索框）是吸顶的，滚到它后面的条目被挡住，不算露出。
// 吸顶的参照是滚动容器的内容区（扣掉内边距），标题栏 top 是负的内边距，吸顶时正好贴着容器顶边，
// 挡住的高度 = 自身高度 + top + 容器上内边距（实测 52 = 52 - 16 + 16）
const streamHeadEl = document.querySelector(".stream-head");
const readTracker = createReadTracker({
  root: streamEl,
  isActive: isVisible,
  topInset: () => streamHeadEl.offsetHeight
    + (parseFloat(getComputedStyle(streamHeadEl).top) || 0)
    + (parseFloat(getComputedStyle(streamEl).paddingTop) || 0),
  onChange: () => {
    renderChannels();
    updateTitle();
  }
});

function updateTitle() {
  const n = readTracker.size;
  document.title = n > 0 ? `(${n}) ${BRAND}` : BRAND;
}

// 回到前台时，把已经露在屏幕上的未读结算掉
document.addEventListener("visibilitychange", () => {
  if (isVisible()) readTracker.recheck();
});

// 弹窗里点"打开看板"时，如果看板已经开着，弹窗会调用这个函数把它切到前台
window.focusBoard = async () => {
  const tab = await browser.tabs.getCurrent();
  await browser.tabs.update(tab.id, { active: true });
  await browser.windows.update(tab.windowId, { focused: true });
};

// ---------- 左栏：频道列表 ----------

// Mac 上 Ctrl 点击是右键菜单，用 ⌘；其它平台用 Ctrl（两个键都认，这里只决定提示文字）
const MULTI_SELECT_KEY = /Mac/.test(navigator.platform) ? "⌘" : "Ctrl";

function unseenCount(key) {
  let n = 0;
  for (const m of messages) {
    if (readTracker.isUnread(m.id) && (key === null || m.topic === key)) n++;
  }
  return n;
}

function buildChannelItem(key) {
  const li = document.createElement("li");
  // "全部频道"不带 key，不参与拖动排序
  if (key !== null) li.dataset.key = key;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "channel";
  btn.classList.toggle("active", key === null ? selected.size === 0 : selected.has(key));

  const label = document.createElement("span");
  label.className = "channel-label";
  const name = document.createElement("span");
  name.className = "channel-name";
  if (key === null) {
    name.textContent = browser.i18n.getMessage("boardAllChannels");
    label.appendChild(name);
  } else {
    const { server } = parseSubscription(key);
    btn.classList.toggle("private", server !== DEFAULT_SERVER);
    btn.title = topicFullName(key);
    name.textContent = topicName(key);
    label.appendChild(name);
    // 和弹窗一致，只有私服频道在名字下方标出服务器，ntfy.sh 的不重复写
    if (server !== DEFAULT_SERVER) {
      const sub = document.createElement("span");
      sub.className = "channel-server";
      sub.textContent = serverLabel(server);
      label.appendChild(sub);
    }
    // 没有读取权限、已暂停接收的频道：整项变灰，原因写在悬停提示里
    if (deniedTopics.has(key)) {
      btn.classList.add("denied");
      btn.title = `${topicFullName(key)}\n${browser.i18n.getMessage("topicDeniedHint")}`;
    }
  }
  btn.appendChild(label);

  // 这个频道所在的服务器连接失败、或这个频道没有读取权限时，在右侧标一个红点。
  // 正常时不显示，免得满列表的绿点
  if (key !== null) {
    const { server } = parseSubscription(key);
    if (deniedTopics.has(key)) {
      const dot = document.createElement("span");
      dot.className = "status status-error channel-status";
      dot.title = browser.i18n.getMessage("topicDeniedHint");
      btn.appendChild(dot);
    } else if (serverStatus[server] === "error") {
      const dot = document.createElement("span");
      dot.className = "status status-error channel-status";
      // 私服多半是登录信息不对（EventSource 拿不到状态码，只能笼统提示），和弹窗设置页的提示一致
      dot.title = browser.i18n.getMessage(server === DEFAULT_SERVER ? "statusError" : "serverErrorHint");
      btn.appendChild(dot);
    }
  }

  const n = unseenCount(key);
  if (n > 0) {
    const badge = document.createElement("span");
    badge.className = "channel-badge";
    badge.textContent = String(n);
    btn.appendChild(badge);
  }

  btn.addEventListener("click", (e) => select(key, e.metaKey || e.ctrlKey));
  li.appendChild(btn);
  return li;
}

// 左栏整个频道项可拖动排序，和弹窗共用 topics 的顺序。
// 拖动中新消息到达也要重绘左栏（未读数），重绘会把正在拖的元素换掉，所以推迟到松手后
let channelsRenderPending = false;
const channelSort = makeSortable(channelListEl, {
  item: "li[data-key]",
  onDragEnd() {
    if (!channelsRenderPending) return;
    channelsRenderPending = false;
    renderChannels();
  }
});

function renderChannels() {
  if (channelSort.dragging) {
    channelsRenderPending = true;
    return;
  }
  const items = [buildChannelItem(null)];
  const divider = document.createElement("li");
  divider.className = "channel-divider";
  items.push(divider);
  for (const key of topics) items.push(buildChannelItem(key));
  if (topics.length > 1) {
    const hint = document.createElement("li");
    hint.className = "channel-hint";
    hint.textContent = browser.i18n.getMessage("boardMultiSelectHint", [MULTI_SELECT_KEY]);
    items.push(hint);
  }
  channelListEl.replaceChildren(...items);
}

// ---------- 右栏：消息流 ----------

// 只搜消息内容（标题、正文、标签）。不搜频道名：频道在左栏选，搜频道名会把整个频道的消息都搜出来
function matches(msg, q) {
  if (!q) return true;
  const hay = [msg.title, msg.message, ...(msg.tags || [])]
    .join("\n").toLowerCase();
  return hay.includes(q);
}

// 当前消息流里显示的消息（搜索中的"清除搜索结果"要用）
let currentShown = [];

function renderStream({ keepScroll = true } = {}) {
  const scrollTop = streamEl.scrollTop;

  // 选中的频道按左栏顺序排
  const picked = topics.filter((t) => selected.has(t));
  if (picked.length === 1) {
    const [key] = picked;
    streamNameEl.textContent = topicName(key);
    streamNameEl.href = topicPageUrl(key);
    streamNameEl.title = topicFullName(key);
    streamServerEl.textContent = serverLabel(parseSubscription(key).server);
  } else {
    // "全部频道"或多个频道：没有对应的单个频道页，不显示成链接
    streamNameEl.removeAttribute("href");
    if (picked.length === 0) {
      streamNameEl.textContent = browser.i18n.getMessage("boardAllChannels");
      streamNameEl.title = "";
      streamServerEl.textContent = "";
    } else {
      streamNameEl.textContent = picked.map(topicName).join(" · ");
      streamNameEl.title = picked.map(topicFullName).join("\n");
      streamServerEl.textContent = browser.i18n.getMessage("boardSelectedCount", [String(picked.length)]);
    }
  }

  const inView = messages.filter(inCurrentView);
  const q = query.trim().toLowerCase();
  const shown = inView.filter((m) => matches(m, q));

  // 搜索中只清搜到的这些（被过滤掉、没看到的不动），按钮文字跟着变
  setClearLabel(
    q ? "boardClearResultsButton"
      : picked.length === 0 ? "clearAllButton"
        : picked.length === 1 ? "clearChannelButton" : "boardClearSelectedButton"
  );
  clearBtn.disabled = shown.length === 0;
  currentShown = shown;

  readTracker.reset();
  messageListEl.replaceChildren(...shown.map((msg) => {
    // 只选了一个频道时不重复显示频道名
    const li = renderMessageItem(msg, { showTopic: picked.length !== 1 });
    readTracker.observe(li);
    return li;
  }));

  let empty = null;
  if (topics.length === 0 && messages.length === 0) empty = "boardNoChannelsHint";
  else if (inView.length === 0) empty = "noMessagesHint";
  else if (shown.length === 0) empty = "boardNoMatchHint";
  messageEmptyEl.hidden = empty === null;
  if (empty) messageEmptyEl.textContent = browser.i18n.getMessage(empty);

  streamEl.scrollTop = keepScroll ? scrollTop : 0;
}

// toggle: ⌘/Ctrl 点击，把这个频道加入或移出选择；点"全部频道"总是回到全部
function select(key, toggle) {
  if (key === null) {
    if (selected.size === 0) return;
    selected.clear();
  } else if (toggle) {
    if (selected.has(key)) selected.delete(key);
    else selected.add(key);
  } else {
    if (selected.size === 1 && selected.has(key)) return;
    selected.clear();
    selected.add(key);
  }
  renderChannels();
  renderStream({ keepScroll: false });
}

function setQuery(value) {
  query = value;
  searchClearBtn.hidden = value === "";
  renderStream({ keepScroll: false });
}

searchEl.addEventListener("input", () => setQuery(searchEl.value));

// 搜索框右侧的 ×：清掉关键词，焦点留在搜索框里方便重新输入。Esc 也能清
searchClearBtn.addEventListener("click", () => {
  searchEl.value = "";
  setQuery("");
  searchEl.focus();
});

searchEl.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && searchEl.value) {
    e.preventDefault();
    searchEl.value = "";
    setQuery("");
  }
});

// 删除交给后台在写入队列里做（见 ui-common.js 的 deleteMessages）
// 确认规则（和弹窗一致）：一次只清一个频道的不确认，范围一眼就清楚，也最常用；
// 跨频道的（清除全部、清除所选频道、清除搜索结果）都确认，写明条数
function confirmClear(count) {
  return confirm(browser.i18n.getMessage("clearMessagesConfirm", [String(count)]));
}

clearBtn.addEventListener("click", () => {
  if (query.trim()) {
    // 只清搜到的这些（被过滤掉、没看到的不动）
    const ids = currentShown.map((m) => m.id);
    if (confirmClear(ids.length)) deleteMessages({ ids });
    return;
  }
  const count = messages.filter(inCurrentView).length;
  if (selected.size === 0) {
    if (confirmClear(count)) deleteMessages({ all: true });
    return;
  }
  if (selected.size > 1 && !confirmClear(count)) return;
  deleteMessages({ topics: [...selected] });
});

// 选中的频道被退订了（在弹窗里退订的），从选择里去掉；全去掉了就是回到"全部"
function validateSelection() {
  for (const key of selected) {
    if (!topics.includes(key)) selected.delete(key);
  }
}

function renderStatus(status) {
  statusEl.className = `status status-${status || "idle"}`;
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  let dirty = false;
  if (changes.topics) {
    topics = changes.topics.newValue || [];
    statusTooltip.update(topics, serverStatus);
    dirty = true;
  }
  // 新消息到达时 messages 和 unreadIds 在同一次写入里变：先更新未读，渲染时才知道哪些要高亮。
  // 只有未读变了（读过了几条）不重建消息流：重建会清掉正在拖选的文字、按钮上"已复制"之类的提示，
  // 左栏数字和标题刷新一下就够，别处读过的高亮由 setUnread 自己去掉
  if (changes.unreadIds) {
    readTracker.setUnread(changes.unreadIds.newValue || []);
    updateTitle();
    renderChannels();
  }
  if (changes.messages) {
    messages = changes.messages.newValue || [];
    dirty = true;
  }
  if (changes.status) renderStatus(changes.status.newValue);
  if (changes.serverStatus) {
    serverStatus = changes.serverStatus.newValue || {};
    statusTooltip.update(topics, serverStatus);
    renderChannels();
  }
  if (changes.deniedTopics) {
    deniedTopics = new Set(changes.deniedTopics.newValue || []);
    renderChannels();
  }
  if (dirty) {
    const before = selected.size;
    validateSelection();
    renderChannels();
    // 选择因为退订而变了，滚动位置回到顶部
    renderStream({ keepScroll: before === selected.size });
  }
});

(async () => {
  const stored = await browser.storage.local.get({
    topics: [],
    messages: [],
    status: "idle",
    serverStatus: {},
    deniedTopics: [],
    unreadIds: []
  });
  topics = stored.topics;
  messages = stored.messages;
  serverStatus = stored.serverStatus;
  deniedTopics = new Set(stored.deniedTopics);
  readTracker.setUnread(stored.unreadIds);
  renderStatus(stored.status);
  statusTooltip.update(topics, serverStatus);
  updateTitle();
  renderChannels();
  renderStream();
})();
