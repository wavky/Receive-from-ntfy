// shared.js 先于本文件加载，提供 DEFAULT_SERVER、parseSubscription 等
const BADGE_COLOR = "#d9534f";

// notificationId -> 消息里附带的跳转链接
const clickTargets = new Map();

async function setStatus(status) {
  await browser.storage.local.set({ status });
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
    title: `(${browser.i18n.getMessage("notificationBrand")}) ${data.title || data.topic}`,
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

function handleFrame(server, data) {
  // ntfy 的帧类型：open / keepalive / message，只有 message 需要处理
  if (data.event !== "message" || !data.topic) return;
  if (isDuplicate(data.id)) return;

  const key = makeSubscription(server, data.topic);
  showNotification(key, data);
  maybePlayDing(data);
  recordMessage(key, data);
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

// 每个服务器一条 SSE 连接（同一服务器的多个频道合并成 /a,b,c/sse 一条），各自独立重连、心跳、补收。
// 工具栏的状态灯取所有连接的汇总：有一条出错就红，全部连上才绿
const connections = new Map(); // server -> ServerConnection

// EventSource 理论上会自动重连，但实测碰到过卡在 error 状态一直不恢复的情况。
// 加一层保险：错误状态持续一段时间还没自愈，就直接推倒重来，不完全指望它自己恢复。
// 固定间隔、不递增：几秒内的短暂抖动 EventSource 自己就能恢复，轮到 watchdog 出手的多半是
// 持续半分钟到十几分钟的真断网，这时网络恢复后多快连上只取决于这个间隔；
// 断网时请求到不了服务器，重试几乎没有开销，没必要为了"别敲打服务器"逐步放慢
const RECONNECT_WATCHDOG_MS = 10000;

// 心跳超时：连接建立后网络被切断（拔网线、路由器断电），TCP 往往要好几分钟才判定超时，
// 这期间 EventSource 不报错，状态一直是绿的，但实际已经收不到消息。
// ntfy 默认每 45 秒发一个 keepalive 帧（实测 ntfy.sh 如此，私服 keepalive-interval 默认也是 45s），
// 超过两个周期一帧都没收到，就认定连接已死，主动重连
const HEARTBEAT_TIMEOUT_MS = 90000;

// EventSource 没法加请求头，ntfy 支持把 Authorization 头的值做 base64（URL 安全、去掉补位 =）后放进 ?auth= 参数。
// 服务端用 RawURLEncoding 解码，普通 base64 里的 + / 会解不出来
function base64Utf8(text) {
  let bin = "";
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}

function authParam(credential) {
  const cred = normalizeCredential(credential);
  if (!cred) return null;
  const header = cred.type === "token"
    ? `Bearer ${cred.token}`
    : `Basic ${base64Utf8(`${cred.username}:${cred.password}`)}`;
  return base64Utf8(header).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

class ServerConnection {
  constructor(server) {
    this.server = server;
    this.es = null;
    this.topics = [];
    this.credential = "null"; // 规范化后的凭据 JSON，方便比较有没有变
    this.status = "idle";
    this.watchdogTimer = null;
    this.heartbeatTimer = null;
    // connect() 中间有 await，watchdog、online 事件、订阅变更可能同时触发它。
    // 每次调用领一个序号，发现已经有更新的调用，就放弃自己这次，避免并发开出两条 SSE
    this.generation = 0;
    // 补收断线期间的消息：记下最后一次从服务器收到帧的时间（用服务器给的 time，避免本机时钟偏差），
    // 插件自己重连时带上 since=，让 ntfy 把这段时间的消息补发过来。
    // since 是严格大于，同一秒内的消息会被漏掉，所以往前退 1 秒，多出来的重复消息由 isDuplicate 挡掉。
    // 只在本次运行内、频道列表没变时才补收：浏览器重启后不补（避免一次性弹出大量旧通知），
    // 换了订阅也不补（新频道没有"断线"可言）
    this.lastServerTime = null;
    this.lastServerTopicsKey = null;
  }

  get topicsKey() {
    return this.topics.join(",");
  }

  setStatus(status) {
    this.status = status;
    publishStatus();
  }

  clearWatchdog() {
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  scheduleWatchdog() {
    if (this.watchdogTimer) return;
    this.watchdogTimer = setTimeout(() => {
      this.watchdogTimer = null;
      this.connect();
    }, RECONNECT_WATCHDOG_MS);
  }

  clearHeartbeat() {
    if (this.heartbeatTimer) {
      clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  resetHeartbeat() {
    this.clearHeartbeat();
    const generation = this.generation;
    this.heartbeatTimer = setTimeout(() => {
      this.heartbeatTimer = null;
      if (generation !== this.generation) return;
      this.setStatus("error");
      this.connect();
    }, HEARTBEAT_TIMEOUT_MS);
  }

  noteAlive(data) {
    if (data && typeof data.time === "number") {
      this.lastServerTime = data.time;
      this.lastServerTopicsKey = this.topicsKey;
    }
    this.resetHeartbeat();
  }

  close() {
    this.generation++;
    this.clearWatchdog();
    this.clearHeartbeat();
    if (this.es) {
      this.es.close();
      this.es = null;
    }
  }

  connect() {
    this.close();
    const generation = this.generation;
    const topicsKey = this.topicsKey;

    const params = new URLSearchParams();
    if (this.lastServerTime !== null && this.lastServerTopicsKey === topicsKey) {
      params.set("since", String(this.lastServerTime - 1));
    }
    const auth = authParam(JSON.parse(this.credential));
    if (auth) params.set("auth", auth);
    const query = params.toString();
    const url = `${this.server}/${this.topics.map(encodeURIComponent).join(",")}/sse${query ? `?${query}` : ""}`;

    this.setStatus("connecting");
    const es = new EventSource(url);
    this.es = es;

    // 注意：ntfy 的 open 帧是具名 SSE 事件 "open"，和 EventSource 原生的连接建立事件同名，
    // 两者都会进 onopen；原生事件没有 data，parseFrame 会返回 null，noteAlive 只重置心跳计时
    es.onopen = (event) => {
      if (generation !== this.generation) return;
      this.clearWatchdog();
      this.setStatus("open");
      this.noteAlive(parseFrame(event.data));
    };

    es.addEventListener("keepalive", (event) => {
      if (generation !== this.generation) return;
      this.noteAlive(parseFrame(event.data));
    });

    es.onmessage = (event) => {
      if (generation !== this.generation) return;
      const data = parseFrame(event.data);
      if (!data) return;
      this.noteAlive(data);
      handleFrame(this.server, data);
    };

    es.onerror = () => {
      if (generation !== this.generation) return;
      // EventSource 会自动重连，这里先只更新状态；如果一直没恢复，watchdog 会强制重连。
      // 认证失败（401/403）时 EventSource 不会自动重连，也是靠 watchdog 每 10 秒重试
      this.clearHeartbeat();
      this.setStatus("error");
      this.scheduleWatchdog();
    };
  }
}

// 汇总状态写进存储：status 给工具栏弹窗的状态灯，serverStatus 给设置页里每个服务器的小圆点
let publishScheduled = false;

function publishStatus() {
  if (publishScheduled) return;
  publishScheduled = true;
  Promise.resolve().then(() => {
    publishScheduled = false;
    const serverStatus = {};
    for (const [server, conn] of connections) serverStatus[server] = conn.status;
    const all = Object.values(serverStatus);
    let status = "idle";
    if (all.includes("error")) status = "error";
    else if (all.includes("connecting")) status = "connecting";
    else if (all.length > 0) status = "open";
    setStatus(status);
    browser.storage.local.set({ serverStatus });
  });
}

// 按当前订阅和凭据同步连接：多出来的服务器断开，新的服务器连上，
// 频道或凭据变了的服务器重连，没变的不动（不打断它正在进行的连接）
let syncGeneration = 0;

async function syncConnections() {
  const generation = ++syncGeneration;
  const { topics, serverAuth } = await browser.storage.local.get({ topics: [], serverAuth: {} });
  if (generation !== syncGeneration) return;

  const byServer = new Map();
  for (const key of topics) {
    const { server, topic } = parseSubscription(key);
    // 旧版本没校验长度，存储里可能有超长频道名：跳过它，免得拖垮同一服务器的其他频道
    if (!TOPIC_RE.test(topic)) continue;
    if (!byServer.has(server)) byServer.set(server, []);
    byServer.get(server).push(topic);
  }

  for (const [server, conn] of connections) {
    if (!byServer.has(server)) {
      conn.close();
      connections.delete(server);
    }
  }

  for (const [server, serverTopics] of byServer) {
    let conn = connections.get(server);
    const credential = JSON.stringify(normalizeCredential(serverAuth[server]));
    if (!conn) {
      conn = new ServerConnection(server);
      connections.set(server, conn);
    } else if (conn.topicsKey === serverTopics.join(",") && conn.credential === credential) {
      continue;
    }
    conn.topics = serverTopics;
    conn.credential = credential;
    conn.connect();
  }

  publishStatus();
}

// 系统报告网络恢复时立即重连，不干等 watchdog（比如路由器重启后，Firefox 比网络先起来的情况）
window.addEventListener("online", () => {
  for (const conn of connections.values()) {
    // 已连上或正在建立连接的不动，只重连出错的，免得把 watchdog 刚发起的连接打断
    if (conn.es && conn.es.readyState !== EventSource.CLOSED && conn.status !== "error") continue;
    conn.connect();
  }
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
  if (changes.topics || changes.serverAuth) syncConnections();
  if (changes.unreadCount) updateBadge(changes.unreadCount.newValue || 0);
});

async function init() {
  await syncConnections();
  const { unreadCount = 0 } = await browser.storage.local.get({ unreadCount: 0 });
  updateBadge(unreadCount);
}

// 常驻后台页：脚本被加载本身就等于扩展启动了，不需要再额外监听
// onStartup/onInstalled 去重复触发 init（那样会导致并发开出两条 SSE 连接，收到重复消息）
init();
