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

function parseFrame(raw) {
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

function handleFrame(topic, raw) {
  const data = parseFrame(raw);
  if (!data) return;
  noteAlive(data);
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
  // ntfy 对默认优先级（3）的消息不带 priority 字段（实测），缺省时按 3 处理，
  // 否则选"较高及以上才响"时普通消息照样会响
  const priority = typeof data.priority === "number" ? data.priority : 3;
  if (threshold > 0 && priority <= threshold) {
    return;
  }
  playDing();
}

// EventSource 理论上会自动重连，但实测碰到过卡在 error 状态一直不恢复的情况。
// 加一层保险：错误状态持续一段时间还没自愈，就直接推倒重来，不完全指望它自己恢复。
// 固定间隔、不递增：几秒内的短暂抖动 EventSource 自己就能恢复，轮到 watchdog 出手的多半是
// 持续半分钟到十几分钟的真断网，这时网络恢复后多快连上只取决于这个间隔；
// 断网时请求到不了服务器，重试几乎没有开销，没必要为了"别敲打服务器"逐步放慢
const RECONNECT_WATCHDOG_MS = 10000;
let reconnectWatchdogTimer = null;

function clearReconnectWatchdog() {
  if (reconnectWatchdogTimer) {
    clearTimeout(reconnectWatchdogTimer);
    reconnectWatchdogTimer = null;
  }
}

function scheduleReconnectWatchdog() {
  if (reconnectWatchdogTimer) return;
  reconnectWatchdogTimer = setTimeout(() => {
    reconnectWatchdogTimer = null;
    connect();
  }, RECONNECT_WATCHDOG_MS);
}

// 心跳超时：连接建立后网络被切断（拔网线、路由器断电），TCP 往往要好几分钟才判定超时，
// 这期间 EventSource 不报错，状态一直是绿的，但实际已经收不到消息。
// ntfy.sh 每 45 秒发一个 keepalive 帧（实测），超过两个周期一帧都没收到，就认定连接已死，主动重连
const HEARTBEAT_TIMEOUT_MS = 90000;
let heartbeatTimer = null;

function clearHeartbeat() {
  if (heartbeatTimer) {
    clearTimeout(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function resetHeartbeat() {
  clearHeartbeat();
  const generation = connectGeneration;
  heartbeatTimer = setTimeout(() => {
    heartbeatTimer = null;
    if (generation !== connectGeneration) return;
    setStatus("error");
    connect();
  }, HEARTBEAT_TIMEOUT_MS);
}

// 补收断线期间的消息：记下最后一次从服务器收到帧的时间（用服务器给的 time，避免本机时钟偏差），
// 插件自己重连时带上 since=，让 ntfy 把这段时间的消息补发过来。
// since 是严格大于，同一秒内的消息会被漏掉，所以往前退 1 秒，多出来的重复消息由 isDuplicate 挡掉。
// 只在本次运行内、订阅列表没变时才补收：浏览器重启后不补（避免一次性弹出大量旧通知），
// 换了订阅也不补（新频道没有"断线"可言）
let lastServerTime = null;
let lastServerTopicsKey = null;
let currentTopicsKey = null;

function noteAlive(data) {
  if (data && typeof data.time === "number") {
    lastServerTime = data.time;
    lastServerTopicsKey = currentTopicsKey;
  }
  resetHeartbeat();
}

// connect() 中间有 await，watchdog、online 事件、订阅变更可能同时触发它。
// 每次调用领一个序号，await 回来后发现已经有更新的调用，就放弃自己这次，避免并发开出两条 SSE
let connectGeneration = 0;

async function connect() {
  const generation = ++connectGeneration;
  clearReconnectWatchdog();
  clearHeartbeat();

  if (es) {
    es.close();
    es = null;
  }

  const topics = await getTopics();
  if (generation !== connectGeneration) return;
  if (topics.length === 0) {
    await setStatus("idle");
    return;
  }

  const topicsKey = topics.join(",");
  currentTopicsKey = topicsKey;
  let url = `${NTFY_BASE}/${topics.map(encodeURIComponent).join(",")}/sse`;
  if (lastServerTime !== null && lastServerTopicsKey === topicsKey) {
    url += `?since=${lastServerTime - 1}`;
  }
  await setStatus("connecting");
  if (generation !== connectGeneration) return;

  es = new EventSource(url);

  // 注意：ntfy 的 open 帧是具名 SSE 事件 "open"，和 EventSource 原生的连接建立事件同名，
  // 两者都会进 onopen；原生事件没有 data，parseFrame 会返回 null，noteAlive 只重置心跳计时
  es.onopen = (event) => {
    clearReconnectWatchdog();
    setStatus("open");
    noteAlive(parseFrame(event.data));
  };

  es.addEventListener("keepalive", (event) => {
    noteAlive(parseFrame(event.data));
  });

  es.onmessage = (event) => {
    handleFrame(topicsKey, event.data);
  };

  es.onerror = () => {
    // EventSource 会自动重连，这里先只更新状态；如果一直没恢复，watchdog 会强制重连
    clearHeartbeat();
    setStatus("error");
    scheduleReconnectWatchdog();
  };
}

// 系统报告网络恢复时立即重连，不干等 watchdog（比如路由器重启后，Firefox 比网络先起来的情况）
window.addEventListener("online", () => {
  if (es && es.readyState === EventSource.OPEN) return;
  connect();
});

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
