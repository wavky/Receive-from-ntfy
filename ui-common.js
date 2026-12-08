// 弹窗（popup.js）和消息看板（board.js）共用的界面渲染：消息卡片、优先级图标、链接识别、操作按钮、状态灯提示。
// 依赖 shared.js（parseSubscription 等）和 emoji-map.js（EMOJI_MAP），页面里要先于本文件加载

// 界面上的频道名：ntfy.sh 的只显示频道名；其它服务器的悬停提示里带上服务器，方便区分同名频道
function topicName(key) {
  return parseSubscription(key).topic;
}

function topicFullName(key) {
  const { server, topic } = parseSubscription(key);
  return server === DEFAULT_SERVER ? topic : `${serverLabel(server)}/${topic}`;
}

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

// 今天的消息只显示时分，其它日期补上月/日（完整时间见悬停提示）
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

// 删除消息交给后台在写入队列里做（{ ids } 指定几条 / { topics } 整个频道 / { all: true } 全部），
// 不在页面里直接读改写 messages：那样会和新消息的写入互相覆盖，见 background.js
function deleteMessages(request) {
  return browser.runtime.sendMessage({ type: "deleteMessages", ...request });
}

// 一条消息渲染成一个 <li class="msg-item">。
// showTopic: 是否在顶部显示频道名（看板里选中了具体频道时不重复显示）
function renderMessageItem(msg, { showTopic = true } = {}) {
  const li = document.createElement("li");
  li.className = "msg-item";
  li.dataset.id = msg.id;

  const top = document.createElement("div");
  top.className = "msg-top";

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
  if (showTopic) {
    const topicLink = document.createElement("a");
    topicLink.className = "topic-link msg-topic";
    topicLink.href = topicPageUrl(msg.topic);
    topicLink.target = "_blank";
    topicLink.rel = "noopener noreferrer";
    topicLink.textContent = topicName(msg.topic);
    topicLink.title = topicFullName(msg.topic);
    topicLink.addEventListener("click", (e) => e.stopPropagation());
    left.appendChild(topicLink);
  }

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
  timeSpan.title = new Date(msg.time).toLocaleString();
  right.appendChild(timeSpan);

  const delBtn = document.createElement("button");
  delBtn.className = "msg-delete";
  delBtn.textContent = "×";
  delBtn.title = browser.i18n.getMessage("deleteButtonTitle");
  delBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    deleteMessages({ ids: [msg.id] });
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

  // 不显示频道名时（看板里只选了一个频道），如果也没有优先级图标、自定义图标，顶部那行左边就什么都没有，
  // 只剩右边的时间，看上去像多了一个空行。只在这种情况下把标题（没有标题就是正文）挪进顶部那行，
  // 和时间排在同一行；有优先级等图标时顶部那行照旧单独一行
  if (!showTopic && left.childElementCount === 0) {
    top.classList.add("msg-top-inline");
    left.appendChild(li.querySelector(".msg-title") || body);
  }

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

  return li;
}

// 状态灯的悬停提示：逐台列出服务器和它的连接状态。
// ntfy.sh 固定排第一，私服按订阅先后（和设置页"服务器登录"列表同一顺序）。
// 自己画的悬停提示，不用原生 title：订阅后状态在 未连接/连接中/已连接 间变化、弹窗高度也在变，
// Firefox 的原生提示在鼠标停着不动时会不出来（实测订阅第一个频道后立刻指向状态灯，等很久都不显示）。
// 用 position: fixed，不撑大页面，不会引起弹窗尺寸变化
const STATUS_LABEL_KEYS = {
  idle: "statusIdle",
  connecting: "statusConnecting",
  open: "statusOpen",
  partial: "statusPartial",
  error: "statusError"
};

const STATUS_TOOLTIP_DELAY_MS = 300;

function setupStatusTooltip(statusEl, tooltipEl) {
  let timer = null;

  function position() {
    const dot = statusEl.getBoundingClientRect();
    const margin = 8;
    const width = tooltipEl.offsetWidth;
    const left = Math.max(margin, Math.min(dot.right + margin - width, window.innerWidth - margin - width));
    tooltipEl.style.left = `${left}px`;
    tooltipEl.style.top = `${dot.bottom + 10}px`;
  }

  statusEl.addEventListener("mouseenter", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      tooltipEl.hidden = false;
      position();
    }, STATUS_TOOLTIP_DELAY_MS);
  });

  statusEl.addEventListener("mouseleave", () => {
    clearTimeout(timer);
    tooltipEl.hidden = true;
  });

  function update(topics, serverStatus) {
    const ordered = [...new Set(topics.map((t) => parseSubscription(t).server))];
    const known = Object.keys(serverStatus);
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
      const status = serverStatus[server] || "idle";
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
    tooltipEl.replaceChildren(...rows);
    if (!tooltipEl.hidden) position();
  }

  return { update };
}

// ---------- 已读追踪 ----------
// 未读消息要真正出现过才算读过：条目滚进可视区域、露出足够多（短的整条可见，长的至少露出一截）。
// 弹窗里被筛选掉的、设置页挡住的，看板里没选中的频道、搜不到的、滚动到下面还没看到的，都不算。
// 读过后通知后台（由后台统一写 unreadIds，见 background.js），高亮再保留几秒淡出，方便看出刚才哪些是新的
const SEEN_MIN_VISIBLE_PX = 40;
const READ_HIGHLIGHT_MS = 4000;
const SEEN_THRESHOLDS = Array.from({ length: 21 }, (_, i) => i / 20);

// root：消息列表所在的滚动容器。
// isActive：当前是否真的有人在看（看板在后台标签页时 IntersectionObserver 照样会报告"可见"，要排除）。
// topInset：滚动容器顶部被吸顶元素挡住的高度（px），从观察区域里扣掉。
//   看板的消息流标题栏是 position: sticky，条目滚到它后面时仍然完整处在滚动容器里，
//   可见比例不变，IntersectionObserver 根本不会再通知，在回调里扣是扣不到的，只能缩小观察区域。
//   窗口尺寸变化可能改变标题栏高度，变了就重建观察器。
// onChange：本地未读集合变了（读过了某些、或存储里的未读更新了）时调用，用来刷新数字
function createReadTracker({ root, isActive = () => true, topInset = () => 0, onChange = () => {} }) {
  let unread = new Set();
  const fading = new Map(); // id -> 淡出计时器
  const visibleNow = new Set(); // 当前露在可视区域里的条目 id
  const sent = new Set(); // 已经发给后台、存储里还没更新过来的
  const observed = new Set(); // 正在观察的条目，重建观察器时要重新挂上

  function onIntersect(entries) {
    for (const entry of entries) {
      const id = entry.target.dataset.id;
      const need = Math.min(SEEN_MIN_VISIBLE_PX, entry.boundingClientRect.height) - 1;
      if (entry.isIntersecting && entry.intersectionRect.height >= need) visibleNow.add(id);
      else visibleNow.delete(id);
    }
    check();
  }

  let inset = null;
  let observer = null;
  function buildObserver() {
    const next = Math.max(0, Math.round(topInset()));
    if (next === inset && observer) return;
    inset = next;
    if (observer) observer.disconnect();
    observer = new IntersectionObserver(onIntersect, {
      root,
      rootMargin: `-${inset}px 0px 0px 0px`,
      threshold: SEEN_THRESHOLDS
    });
    for (const el of observed) observer.observe(el);
  }
  buildObserver();
  window.addEventListener("resize", buildObserver);

  function startFade(id) {
    if (fading.has(id)) return;
    fading.set(id, setTimeout(() => {
      fading.delete(id);
      for (const el of root.querySelectorAll(".msg-item.fresh")) {
        if (el.dataset.id === id) el.classList.remove("fresh");
      }
    }, READ_HIGHLIGHT_MS));
  }

  // 读过就立刻发给后台，不攒批：弹窗随时会被关掉，页面卸载时再发的消息不一定送得到。
  // 同一次检查里看到的几条本来就是一起发的
  function check() {
    if (!isActive()) return;
    const ids = [];
    for (const id of visibleNow) {
      if (!unread.has(id)) continue;
      unread.delete(id);
      sent.add(id);
      startFade(id);
      ids.push(id);
    }
    if (ids.length === 0) return;
    browser.runtime.sendMessage({ type: "markRead", ids }).catch((e) => {
      // 后台没收到（比如扩展正在重载）：放回未读，下次滚动或存储变化时再发，
      // 不然这几条在本页一直算已读，存储里却还是未读，角标消不掉
      console.error("[ntfy] markRead", e);
      for (const id of ids) {
        sent.delete(id);
        unread.add(id);
        clearTimeout(fading.get(id));
        fading.delete(id);
      }
      onChange();
    });
    onChange();
  }

  return {
    // 存储里的未读列表变了。已经发给后台、存储还没更新过来的不再算回未读；
    // 在别处（弹窗/看板另一边）读过的，去掉这里的高亮
    setUnread(ids) {
      const next = new Set(ids);
      for (const id of sent) if (!next.has(id)) sent.delete(id);
      unread = new Set(ids.filter((id) => !sent.has(id)));
      for (const el of root.querySelectorAll(".msg-item")) {
        const id = el.dataset.id;
        el.classList.toggle("fresh", unread.has(id) || fading.has(id));
      }
      check();
    },
    isUnread: (id) => unread.has(id),
    unreadIds: () => [...unread],
    get size() {
      return unread.size;
    },
    // 列表整体重建前调用
    reset() {
      observer.disconnect();
      observed.clear();
      visibleNow.clear();
      // 看板的吸顶标题栏高度随选择变（选具体频道时多一行服务器名），重建列表时按当前高度重算遮挡
      buildObserver();
    },
    // 渲染出的每个条目都交给它观察：未读的（和刚读过、还在淡出的）加高亮。
    // 已读的也要观察，之后它可能变回未读（比如别处的未读记录晚一步同步过来），到时要知道它露没露出来
    observe(li) {
      const id = li.dataset.id;
      if (unread.has(id) || fading.has(id)) li.classList.add("fresh");
      observed.add(li);
      observer.observe(li);
    },
    // 页面回到前台、切换视图后调用，把当前已经露出来的结算掉
    recheck: check
  };
}

// ---------- 拖动排序 ----------
// 订阅顺序就是 topics 数组的顺序：弹窗的订阅列表、频道标签，看板左栏都按它排，拖动任一处都写回 topics。
// 不用 HTML5 拖放（draggable）：拖动时的半透明影像和放下判定由浏览器决定，按钮、标签这类元素表现不一，
// 自己用 pointer 事件做：按下后移动超过几像素才算拖动（不影响普通点击）。
// 拖动时复制一份浮起来跟着鼠标走（ghost），原位置的元素变淡留作占位，随鼠标位置在列表里挪动；
// 松手后按新顺序写存储。ghost 放在同一个容器里（position: fixed 不占位），
// 这样 #topic-list li、.topic-chips.compact 这类依赖父级的样式照样生效
//   item：可拖的元素（要带 data-key），handle：只能从这里拖（不给就是整个 item），
//   axis："y" 竖排列表，只看纵坐标（拖出列表上下两端就放到最前/最后）；"wrap" 横排折行的标签，看鼠标落在哪个标签里
const DRAG_THRESHOLD_PX = 4;

function makeSortable(container, { item, handle = null, axis = "y", onDragEnd = null }) {
  let dragging = false;

  container.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if (handle && !e.target.closest(handle)) return;
    const el = e.target.closest(item);
    if (!el || !container.contains(el) || !el.dataset.key) return;

    const startX = e.clientX;
    const startY = e.clientY;
    const before = keysOf();
    let active = false;
    let ghost = null;
    let offsetX = 0;
    let offsetY = 0;
    let last = null; // 上一次换位的目标

    function keysOf() {
      return [...container.querySelectorAll(item)].map((n) => n.dataset.key).filter(Boolean);
    }

    function move(ev) {
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
        active = true;
        dragging = true;
        const rect = el.getBoundingClientRect();
        offsetX = startX - rect.left;
        offsetY = startY - rect.top;
        ghost = el.cloneNode(true);
        delete ghost.dataset.key;
        ghost.classList.add("drag-ghost");
        ghost.setAttribute("aria-hidden", "true");
        ghost.style.width = `${rect.width}px`;
        ghost.style.height = `${rect.height}px`;
        container.prepend(ghost);
        el.classList.add("dragging");
        document.documentElement.classList.add("sorting");
      }
      ev.preventDefault();
      ghost.style.left = `${ev.clientX - offsetX}px`;
      ghost.style.top = `${ev.clientY - offsetY}px`;
      const others = [...container.querySelectorAll(item)].filter((n) => n !== el && n.dataset.key);
      if (others.length === 0) return;
      // 鼠标在占位（被拖元素自己）上：不动，并清掉 last，之后移进哪一项都能换。
      // 要先于下面"在列表上方/下方"的判断：被拖的换到了第一项，鼠标回到它的占位上时，
      // 按"其余项"算仍然在列表上方，last 一直清不掉，再移进第二项也不换（实测反馈）
      const own = el.getBoundingClientRect();
      const onOwn = ev.clientY >= own.top && ev.clientY <= own.bottom &&
        (axis === "y" || (ev.clientX >= own.left && ev.clientX <= own.right));
      if (onOwn) {
        last = null;
        return;
      }
      // 鼠标移到哪一项上，被拖的就占它的位置：原来在它后面就放到它前面，原来在它前面就放到它后面。
      // 不按目标的左右/上下半区判定：拖到某个标签上就该换到那个位置，半区判定会落到它后面一格（实测反馈）
      let target = null;
      let placeBefore = false;
      if (axis === "y" && ev.clientY < others[0].getBoundingClientRect().top) {
        target = others[0];
        placeBefore = true;
      } else if (axis === "y" && ev.clientY > others[others.length - 1].getBoundingClientRect().bottom) {
        target = others[others.length - 1];
      } else {
        target = others.find((n) => {
          const r = n.getBoundingClientRect();
          const inY = ev.clientY >= r.top && ev.clientY <= r.bottom;
          return axis === "y" ? inY : inY && ev.clientX >= r.left && ev.clientX <= r.right;
        }) || null;
        if (target) placeBefore = Boolean(target.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
      }
      // 鼠标在空隙或占位（被拖元素自己）上：不动。换位后鼠标通常正好落在占位上，
      // 移到别的项上才再换；还停在刚换过的目标上（行高不一时会这样）也不动，免得来回跳
      if (!target) {
        last = null;
        return;
      }
      if (target === last) return;
      const ref = placeBefore ? target : target.nextSibling;
      // 已经在这个位置上（比如鼠标在最后一项下方、被拖的本来就是最后一项）：不算换位，不记 last。
      // 记了的话，鼠标再移进这一项会被当成"刚换过"而不动，被拖的会跳过它（实测反馈）
      if (ref === el || el.nextSibling === ref) return;
      last = target;
      target.parentNode.insertBefore(el, ref);
    }

    function end() {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      if (!active) return;
      ghost.remove();
      el.classList.remove("dragging");
      document.documentElement.classList.remove("sorting");
      dragging = false;
      // 拖动结束时紧跟着的那次 click 不算点击（否则松手就切换了筛选/选中）
      const swallow = (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      const after = keysOf();
      if (after.join("\n") !== before.join("\n")) saveTopicOrder(after);
      if (onDragEnd) onDragEnd();
    }

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  });

  return {
    get dragging() {
      return dragging;
    }
  };
}

// 按拖完的顺序重排 topics。读当前存储再排：拖动期间别处新订阅、退订的频道不会被覆盖掉，
// 不在 keys 里的（新订阅的）保持原来的相对顺序排在后面
async function saveTopicOrder(keys) {
  const { topics } = await browser.storage.local.get({ topics: [] });
  const rank = new Map(keys.map((k, i) => [k, i]));
  const pos = (t) => (rank.has(t) ? rank.get(t) : keys.length + topics.indexOf(t));
  const next = [...topics].sort((a, b) => pos(a) - pos(b));
  if (next.join("\n") === topics.join("\n")) return;
  await browser.storage.local.set({ topics: next });
}
