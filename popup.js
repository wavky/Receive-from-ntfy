const TOPIC_RE = /^[a-zA-Z0-9_-]+$/;
const DEFAULT_HISTORY_LIMIT = 20;
const MIN_HISTORY_LIMIT = 1;
const MAX_HISTORY_LIMIT = 100;
// 消息列表最大高度（像素）。Firefox 弹窗整体上限 600px，减去标题栏、频道区等，
// 上限取 440 基本不会把弹窗撑出滚动条
const DEFAULT_LIST_HEIGHT = 240;
const MIN_LIST_HEIGHT = 160;
const MAX_LIST_HEIGHT = 440;

// 支持直接输入频道名，也支持粘贴完整/不完整的 ntfy.sh 链接
function extractTopic(raw) {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { error: browser.i18n.getMessage("errEmptyInput") };
  }

  const marker = "ntfy.sh/";
  const idx = trimmed.toLowerCase().indexOf(marker);

  let candidate;
  if (idx !== -1) {
    candidate = trimmed.slice(idx + marker.length);
  } else if (/^https?:\/\//i.test(trimmed)) {
    return { error: browser.i18n.getMessage("errNotNtfyLink") };
  } else {
    candidate = trimmed;
  }

  candidate = candidate.split(/[/?#]/)[0].trim();

  if (!TOPIC_RE.test(candidate)) {
    return { error: browser.i18n.getMessage("errInvalidTopic") };
  }
  return { topic: candidate };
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
    name.className = "topic-link";
    name.href = `https://ntfy.sh/${encodeURIComponent(topic)}`;
    name.target = "_blank";
    name.rel = "noopener noreferrer";
    name.textContent = topic;

    const removeBtn = document.createElement("button");
    removeBtn.textContent = browser.i18n.getMessage("unsubscribeButton");
    removeBtn.addEventListener("click", async () => {
      const current = await getTopics();
      await setTopics(current.filter((t) => t !== topic));
    });

    li.appendChild(name);
    li.appendChild(removeBtn);
    listEl.appendChild(li);
  }

  renderTopicChips(topics);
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
    chip.title = topic;

    // 文字单独包一层：渐变遮罩只加在文字上，不影响标签本身的圆角背景
    const text = document.createElement("span");
    text.className = "topic-chip-text";
    text.textContent = topic;
    chip.appendChild(text);

    // 左键：切换"只看这个频道"
    chip.addEventListener("click", () => {
      setTopicFilter(activeTopicFilter === topic ? null : topic);
    });
    // 右键：打开频道的 ntfy.sh 网页
    chip.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      browser.tabs.create({ url: `https://ntfy.sh/${encodeURIComponent(topic)}` });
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
}

function renderStatus(status) {
  statusEl.className = `status status-${status || "idle"}`;
}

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
    topicSpan.className = "topic-link";
    topicSpan.href = `https://ntfy.sh/${encodeURIComponent(msg.topic)}`;
    topicSpan.target = "_blank";
    topicSpan.rel = "noopener noreferrer";
    topicSpan.textContent = msg.topic;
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
      ? `https://ntfy.sh/${encodeURIComponent(msg.topic)}`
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
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  errorEl.textContent = "";

  const result = extractTopic(input.value);
  if (result.error) {
    errorEl.textContent = result.error;
    return;
  }
  const topic = result.topic;

  const topics = await getTopics();
  if (topics.includes(topic)) {
    errorEl.textContent = browser.i18n.getMessage("errAlreadySubscribed");
    return;
  }

  await setTopics([...topics, topic]);
  input.value = "";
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

function clampHistoryLimit(raw) {
  let limit = parseInt(raw, 10);
  if (!Number.isFinite(limit)) limit = DEFAULT_HISTORY_LIMIT;
  return Math.min(MAX_HISTORY_LIMIT, Math.max(MIN_HISTORY_LIMIT, limit));
}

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

function clampListHeight(raw) {
  let height = parseInt(raw, 10);
  if (!Number.isFinite(height)) height = DEFAULT_LIST_HEIGHT;
  return Math.min(MAX_LIST_HEIGHT, Math.max(MIN_LIST_HEIGHT, height));
}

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

function fitListHeight() {
  const root = document.documentElement;
  root.style.setProperty("--message-list-max-height", `${userListHeight}px`);
  if (mainView.classList.contains("hidden")) return;
  const overflow = root.scrollHeight - POPUP_MAX_HEIGHT;
  if (overflow > 0) {
    const fitted = Math.max(MIN_LIST_HEIGHT, userListHeight - overflow);
    root.style.setProperty("--message-list-max-height", `${fitted}px`);
  }
}

// 消息、频道标签重新渲染后布局会变，合并到下一帧统一重算一次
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
  if (changes.messages) renderMessages(changes.messages.newValue || []);
});

(async () => {
  const {
    topics,
    status,
    messages,
    systemNotifyEnabled,
    muteThreshold,
    historyLimit,
    messageListHeight
  } = await browser.storage.local.get({
    topics: [],
    status: "idle",
    messages: [],
    systemNotifyEnabled: true,
    muteThreshold: "1",
    historyLimit: DEFAULT_HISTORY_LIMIT,
    messageListHeight: DEFAULT_LIST_HEIGHT
  });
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
