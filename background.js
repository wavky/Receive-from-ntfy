const NTFY_BASE = "https://ntfy.sh";
const DEFAULT_HISTORY_LIMIT = 20;
const BADGE_COLOR = "#d9534f";

let es = null;
// notificationId -> 消息里附带的跳转链接
const clickTargets = new Map();

async function setStatus(status) {
  await browser.storage.local.set({ status });
}

async function getTopics() {
  const { topics } = await browser.storage.local.get({ topics: [] });
  return topics;
}

function updateBadge(count) {
  browser.browserAction.setBadgeBackgroundColor({ color: BADGE_COLOR });
  browser.browserAction.setBadgeText({ text: count > 0 ? String(count) : "" });
}

function playDing() {
  try {
    const ctx = new AudioContext();
    const now = ctx.currentTime;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.25, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.5);
    gain.connect(ctx.destination);

    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.setValueAtTime(1318.5, now + 0.12);
    osc.connect(gain);
    osc.start(now);
    osc.stop(now + 0.5);
    osc.onended = () => ctx.close();
  } catch (e) {
    // 忽略音频播放失败（比如浏览器策略限制），不影响其它提示方式
  }
}

async function recordMessage(topic, data) {
  const { messages = [], unreadCount = 0, historyLimit = DEFAULT_HISTORY_LIMIT } =
    await browser.storage.local.get({
      messages: [],
      unreadCount: 0,
      historyLimit: DEFAULT_HISTORY_LIMIT
    });

  const entry = {
    id: data.id || `${topic}-${Date.now()}`,
    topic,
    title: data.title || "",
    message: data.message || "",
    time: Date.now(),
    click: data.click || null,
    icon: data.icon || null,
    priority: typeof data.priority === "number" ? data.priority : null,
    tags: Array.isArray(data.tags) ? data.tags : [],
    hasAttachment: Boolean(data.attachment),
    // broadcast 是安卓系统广播，浏览器里没法处理，过滤掉
    actions: Array.isArray(data.actions)
      ? data.actions.filter((a) => a.action !== "broadcast")
      : []
  };

  const nextMessages = [entry, ...messages].slice(0, historyLimit);
  const nextUnread = unreadCount + 1;

  await browser.storage.local.set({
    messages: nextMessages,
    unreadCount: nextUnread
  });
  updateBadge(nextUnread);
}

async function showNotification(topic, data) {
  const { systemNotifyEnabled = true } = await browser.storage.local.get({
    systemNotifyEnabled: true
  });
  if (!systemNotifyEnabled) return;

  const id = `ntfy-${topic}-${data.id || Date.now()}`;
  browser.notifications.create(id, {
    type: "basic",
    iconUrl: data.icon || browser.runtime.getURL("icons/icon.svg"),
    title: `(${browser.i18n.getMessage("notificationBrand")}) ${data.title || topic}`,
    message: data.message || ""
  });
  if (data.click) {
    clickTargets.set(id, data.click);
  }
}

// 断线重连等情况下 SSE 有小概率重复推送同一条消息，用最近见过的 id 兜底去重
const seenMessageIds = new Set();

function isDuplicate(id) {
  if (!id) return false;
  if (seenMessageIds.has(id)) return true;
  seenMessageIds.add(id);
  if (seenMessageIds.size > 200) {
    seenMessageIds.delete(seenMessageIds.values().next().value);
  }
  return false;
}

function handleFrame(topic, raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    return;
  }
  // ntfy 的帧类型：open / keepalive / message，只有 message 需要处理
  if (data.event !== "message") return;
  if (isDuplicate(data.id)) return;

  const msgTopic = data.topic || topic;
  showNotification(msgTopic, data);
  maybePlayDing(data);
  recordMessage(msgTopic, data);
}

async function maybePlayDing(data) {
  const { muteThreshold = "1" } = await browser.storage.local.get({
    muteThreshold: "1"
  });
  // "all" 表示不管优先级一律静音；数字表示 <= 该优先级的消息静音，0 表示不静音
  if (muteThreshold === "all") return;
  const threshold = Number(muteThreshold);
  if (threshold > 0 && typeof data.priority === "number" && data.priority <= threshold) {
    return;
  }
  playDing();
}

// EventSource 理论上会自动重连，但实测碰到过卡在 error 状态一直不恢复的情况。
// 加一层保险：错误状态持续超过这个时间还没自愈，就直接推倒重来，不完全指望它自己恢复
const RECONNECT_WATCHDOG_MS = 20000;
let reconnectWatchdogTimer = null;

function clearReconnectWatchdog() {
  if (reconnectWatchdogTimer) {
    clearTimeout(reconnectWatchdogTimer);
    reconnectWatchdogTimer = null;
  }
}

async function connect() {
  clearReconnectWatchdog();

  if (es) {
    es.close();
    es = null;
  }

  const topics = await getTopics();
  if (topics.length === 0) {
    await setStatus("idle");
    return;
  }

  const url = `${NTFY_BASE}/${topics.map(encodeURIComponent).join(",")}/sse`;
  await setStatus("connecting");

  es = new EventSource(url);

  es.onopen = () => {
    clearReconnectWatchdog();
    setStatus("open");
  };

  es.onmessage = (event) => {
    handleFrame(topics.join(","), event.data);
  };

  es.onerror = () => {
    // EventSource 会自动重连，这里先只更新状态；如果一直没恢复，watchdog 会强制重连
    setStatus("error");
    if (!reconnectWatchdogTimer) {
      reconnectWatchdogTimer = setTimeout(() => {
        reconnectWatchdogTimer = null;
        connect();
      }, RECONNECT_WATCHDOG_MS);
    }
  };
}

browser.notifications.onClicked.addListener((id) => {
  const url = clickTargets.get(id);
  if (url) {
    browser.tabs.create({ url });
  }
  browser.notifications.clear(id);
  clickTargets.delete(id);
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.topics) connect();
  if (changes.unreadCount) updateBadge(changes.unreadCount.newValue || 0);
});

async function init() {
  await connect();
  const { unreadCount = 0 } = await browser.storage.local.get({ unreadCount: 0 });
  updateBadge(unreadCount);
}

// 常驻后台页：脚本被加载本身就等于扩展启动了，不需要再额外监听
// onStartup/onInstalled 去重复触发 init（那样会导致并发开出两条 SSE 连接，收到重复消息）
init();
