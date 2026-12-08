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

// 未读按条记录：unreadIds 是还没"真正出现过"的消息 id（最新的在前），工具栏角标显示它的条数。
// 弹窗和看板里，消息条目滚进可视区域才算读过（ui-common.js 的 createReadTracker），
// 它们不直接改存储，而是发 markRead 消息给后台，由后台统一写。
// messages 同理：新消息写入、删除/清除、退订后的清理、历史条数调小后的截断，都要读改写 messages，
// 弹窗、看板直接改的话会和新消息的写入互相覆盖（新消息丢失，或刚删的又冒回来）。
// 所以 messages 和 unreadIds 都只由后台写，所有写入串在 serial() 这一条队列里依次执行
let unreadIds = [];
let writeQueue = Promise.resolve();

function serial(task) {
  const run = writeQueue.then(task, task);
  writeQueue = run.catch((e) => console.error("[ntfy]", e));
  return run;
}

async function saveUnread(ids) {
  unreadIds = ids;
  await browser.storage.local.set({ unreadIds });
  updateBadge(unreadIds.length);
}

function markRead(ids) {
  return serial(async () => {
    const read = new Set(ids);
    const next = unreadIds.filter((id) => !read.has(id));
    if (next.length !== unreadIds.length) await saveUnread(next);
  });
}

// 在队列里执行：按 keep 过滤当前消息列表，消息和未读一起写回（删掉的消息不再算未读）
function filterMessages(keep) {
  return serial(() => filterMessagesNow(keep));
}

async function filterMessagesNow(keep) {
  const { messages } = await browser.storage.local.get({ messages: [] });
  const next = messages.filter(keep);
  if (next.length === messages.length) return;
  const exists = new Set(next.map((m) => m.id));
  unreadIds = unreadIds.filter((id) => exists.has(id));
  await browser.storage.local.set({ messages: next, unreadIds });
  updateBadge(unreadIds.length);
}

// 弹窗、看板的删除和清除：ids 删指定的几条，topics 删这些频道的全部消息，all 清空
function deleteMessages({ ids, topics, all }) {
  if (all) return filterMessages(() => false);
  const idSet = new Set(Array.isArray(ids) ? ids : []);
  const topicSet = new Set(Array.isArray(topics) ? topics : []);
  return filterMessages((m) => !idSet.has(m.id) && !topicSet.has(m.topic));
}

// 只保留订阅中的频道的消息：退订时连同这个频道的消息一起删掉；
// 旧版本退订时不删消息，启动时也清一遍
// topics 要在队列任务里读：recordMessageNow 也是在队列里按当时的 topics 决定收不收，
// 在队列外读的话，退订后马上又订回来时，会按旧列表删掉订回来之后刚收的消息
function dropUnsubscribedMessages() {
  return serial(async () => {
    const { topics } = await browser.storage.local.get({ topics: [] });
    await filterMessagesNow((m) => topics.includes(m.topic));
  });
}

// 历史条数调小（设置页、恢复备份）后，截掉超出新上限的旧消息
async function applyHistoryLimit() {
  const { historyLimit } = await browser.storage.local.get({ historyLimit: DEFAULT_HISTORY_LIMIT });
  const limit = clampHistoryLimit(historyLimit);
  await serial(async () => {
    const { messages } = await browser.storage.local.get({ messages: [] });
    if (messages.length <= limit) return;
    const next = messages.slice(0, limit);
    const exists = new Set(next.map((m) => m.id));
    unreadIds = unreadIds.filter((id) => exists.has(id));
    await browser.storage.local.set({ messages: next, unreadIds });
    updateBadge(unreadIds.length);
  });
}

function recordMessage(topic, data) {
  return serial(() => recordMessageNow(topic, data));
}

async function recordMessageNow(topic, data) {
  const { messages = [], topics = [], historyLimit = DEFAULT_HISTORY_LIMIT } =
    await browser.storage.local.get({
      messages: [],
      topics: [],
      historyLimit: DEFAULT_HISTORY_LIMIT
    });
  // 刚退订、旧连接还没来得及关时到达的消息不收，否则会在退订清理之后又写进来
  if (!topics.includes(topic)) return false;
  // isDuplicate 记的 id 有上限，挤出去之后 since= 补发的老消息会再来一次：
  // 已经在列表里的不重复写，也不重新算未读
  if (data.id && messages.some((m) => m.id === data.id)) return false;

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
  // 被历史条数挤掉的消息也不再算未读
  const kept = new Set(nextMessages.map((m) => m.id));
  unreadIds = [entry.id, ...unreadIds.filter((id) => id !== entry.id && kept.has(id))];

  // 消息和未读在同一次写入里变，弹窗和看板收到的 onChanged 里两者是一致的
  await browser.storage.local.set({
    messages: nextMessages,
    unreadIds
  });
  updateBadge(unreadIds.length);
  return true;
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

// 断线重连等情况下 SSE 有小概率重复推送同一条消息，用最近见过的 id 兜底去重。
// 记的条数要比历史上限多：用户删掉、清除的消息不在列表里了，只能靠这里挡住 since= 补发；
// 列表里还在的由 recordMessageNow 再查一次
const SEEN_ID_LIMIT = MAX_HISTORY_LIMIT * 2;
const seenMessageIds = new Set();

function isDuplicate(id) {
  if (!id) return false;
  if (seenMessageIds.has(id)) return true;
  seenMessageIds.add(id);
  if (seenMessageIds.size > SEEN_ID_LIMIT) {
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
  // 真写进列表了才弹通知、响提示音：退订残留和补发的重复消息不打扰用户
  recordMessage(key, data).then((recorded) => {
    if (!recorded) return;
    showNotification(key, data);
    maybePlayDing(data);
  }, () => {}); // 写入失败 serial() 已经记了日志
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
// 工具栏的状态灯取所有连接的汇总：全部失败常亮红灯，部分失败（或有频道没有读取权限）红灯闪烁，全部连上才绿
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

// 频道读取权限的探测。ntfy 对多频道订阅逐个检查读权限，只要有一个没权限就给整个请求回 403
// （server_middleware.go 的 authorizeTopic），一个受保护的频道（比如别人在 ntfy.sh 上的保留频道）
// 会拖垮同一服务器的所有频道。EventSource 拿不到状态码，所以连接失败时请求 ntfy 的 /<频道>/auth 查权限：
// 先用一次 /a,b,c/auth 查全部（和 SSE 同样的规则，一个没权限就 403），被拒了才逐个查，
// 把没权限的频道从连接里剔除，其余频道照常收。平常的断网、服务器故障只多花一个请求
// 结果：ok 有权限；denied 没权限（403）；unauthorized 登录信息本身不对（401，是整台服务器的问题，不算到频道头上）；
// unknown 网络错误、限流、5xx 等，说明不了权限，不剔除。
// 凭据和 SSE 一样走 ?auth= 参数：不加 Authorization 头，跨域请求不用预检；ntfy 的错误响应也带 CORS 头，
// 后台页不需要私服的 host 权限也能读到状态码
const PROBE_TIMEOUT_MS = 8000;
// 探测结果不明（断网、限流、5xx）时，最快多久再探一次，之后每次翻倍、最长 10 分钟。
// 连接失败后 watchdog 每 10 秒重试一次，不能每次都探；ntfy.sh 默认每 5 秒才补 1 次请求额度，
// 服务器长时间故障时固定间隔探测加上 SSE 重试，频道多了会把额度耗光，恢复后也被限流连不上
const PROBE_RETRY_MS = 60000;
const PROBE_RETRY_MAX_MS = 10 * 60 * 1000;
// 有频道没权限时，隔一段时间再查一次，服务端放开权限后能自己恢复
const DENIED_RECHECK_MS = 10 * 60 * 1000;

// topics：一个或多个频道名，多个时一起查（逗号拼接）
async function checkTopicAccess(server, topics, auth) {
  const url = `${server}/${topics.map(encodeURIComponent).join(",")}/auth${auth ? `?auth=${auth}` : ""}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(url, { cache: "no-store", credentials: "omit", signal: controller.signal });
    if (res.ok) return "ok";
    if (res.status === 403) return "denied";
    if (res.status === 401) return "unauthorized";
    return "unknown";
  } catch (e) {
    return "unknown";
  } finally {
    clearTimeout(timer);
  }
}

// 找出没权限的频道：先一次查全部，全都有权限（多半是网络或服务器的问题）、登录信息不对、或结果不明，就不用往下查；
// 被拒了就对半分开再查，直到单个频道。一个频道没权限时请求数是 2·log₂N 左右，
// 不像逐个查那样一下发出 N 个请求，耗光 ntfy.sh 的请求额度（之后 SSE 重连也会被限流）。依次发，不并发
async function probeTopics(server, topics, auth) {
  const result = await checkTopicAccess(server, topics, auth);
  if (result !== "denied" || topics.length === 1) return topics.map(() => result);
  const mid = Math.ceil(topics.length / 2);
  const left = await probeTopics(server, topics.slice(0, mid), auth);
  const right = await probeTopics(server, topics.slice(mid), auth);
  return [...left, ...right];
}

class ServerConnection {
  constructor(server) {
    this.server = server;
    this.es = null;
    this.topics = [];
    this.credential = "null"; // 规范化后的凭据 JSON，方便比较有没有变
    this.status = "idle";
    // 本插件主动发起的这次连接还没有结果（没 open 也没 error）。出错后的重试期间 status 保持 error，
    // online 事件靠它分辨"刚发起、正在连"和"已经失败、等着重试"，前者不打断
    this.attempting = false;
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
    this.lastServerTopics = new Set();
    this.lastAliveAt = 0;
    // 这次连接实际订阅的频道（剔除了没权限的）
    this.connectedTopics = [];
    // 没有读取权限的频道名（不含服务器），不放进连接里，见 checkTopicAccess
    this.denied = new Set();
    this.probing = false;
    // 上次探测的结果都是确定的（没有 unknown）：连接成功之前不再探测
    this.probeSettled = false;
    // 结果不明时的退避：这个时间之前不再探测，间隔每次翻倍
    this.probeNotBefore = 0;
    this.probeBackoff = PROBE_RETRY_MS;
    this.recheckTimer = null;
    this.disposed = false;
  }

  get topicsKey() {
    return this.topics.join(",");
  }

  get activeTopics() {
    return this.topics.filter((t) => !this.denied.has(t));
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
      // 尝试到点还没结果，按失败算（首次连接卡住时状态灯不要一直黄着）
      if (this.attempting) {
        this.attempting = false;
        this.setStatus("error");
      }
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
      this.lastServerTopics = new Set(this.connectedTopics);
    }
    // 本机时间：判断上次收到帧是不是"刚才"（放回频道时的补收用，见 connect）
    this.lastAliveAt = Date.now();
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

  // 服务器从订阅里移除了：断开连接，停掉所有定时器，还在路上的探测结果也作废
  dispose() {
    this.disposed = true;
    this.close();
    this.clearRecheck();
  }

  // 退避和"已探测过"的标记清零：连上了、换了凭据或订阅之后，下次失败可以马上探测
  resetProbe() {
    this.probeSettled = false;
    this.probeNotBefore = 0;
    this.probeBackoff = PROBE_RETRY_MS;
  }

  // restored：探测后放回连接的频道（恢复了读取权限）。它们这次重连也补收，
  // 免得放回时这一下断开期间其余频道的消息丢掉；其它频道仍按"上次连着的才补收"
  connect({ restored = new Set() } = {}) {
    this.close();
    const generation = this.generation;
    const topics = this.activeTopics;
    this.connectedTopics = topics;

    // 全部频道都没有读取权限：不建连接，等凭据、订阅变化或定期复查
    if (topics.length === 0) {
      this.attempting = false;
      this.setStatus("error");
      return;
    }

    const params = new URLSearchParams();
    // 补收只在这次的频道都是上次连着的频道时做（剔除了没权限的频道也算），新加的频道没有"断线"可言；
    // 放回恢复了权限的频道时例外（restored），但只在连接刚才还活着时：这样最多补到上次心跳以来的几十秒；
    // 这台服务器之前一直没有连接（比如频道全被剔除）的话，lastServerTime 可能是几小时前，
    // 放回的频道会把这段时间的缓存消息全当新通知弹出来，这时放回的频道不补收（整条连接不带 since）。
    // 同时新订阅的频道不能沾光：它订阅之前的消息不该当成补收弹出来
    const recentlyAlive = Date.now() - this.lastAliveAt < HEARTBEAT_TIMEOUT_MS;
    const resumable = (t) => this.lastServerTopics.has(t) || (recentlyAlive && restored.has(t));
    if (this.lastServerTime !== null && topics.every(resumable)) {
      params.set("since", String(this.lastServerTime - 1));
    }
    const auth = authParam(JSON.parse(this.credential));
    if (auth) params.set("auth", auth);
    const query = params.toString();
    const url = `${this.server}/${topics.map(encodeURIComponent).join(",")}/sse${query ? `?${query}` : ""}`;

    // 出错后的重试（watchdog、心跳超时、网络恢复）保持 error，等真连上再变绿：
    // 否则每 10 秒重试一次，状态灯都会 红 → 黄 → 红 跳一下
    if (this.status !== "error") this.setStatus("connecting");
    this.attempting = true;
    const es = new EventSource(url);
    this.es = es;
    // 这次尝试本身也要有超时：卡在建连（比如路由器重启时 SYN 一直重传）既不 open 也不 error，
    // 不设的话只能等系统 TCP 超时（可能好几分钟）。onopen 时清掉
    this.scheduleWatchdog();

    // 注意：ntfy 的 open 帧是具名 SSE 事件 "open"，和 EventSource 原生的连接建立事件同名，
    // 两者都会进 onopen；原生事件没有 data，parseFrame 会返回 null，noteAlive 只重置心跳计时
    es.onopen = (event) => {
      if (generation !== this.generation) return;
      this.attempting = false;
      // 连上了，下次失败可以重新探测（比如之后在服务端被撤了某个频道的权限）
      this.resetProbe();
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
      this.attempting = false;
      this.clearHeartbeat();
      this.setStatus("error");
      this.scheduleWatchdog();
      this.maybeProbe();
    };
  }

  maybeProbe() {
    if (this.probing || this.probeSettled || Date.now() < this.probeNotBefore) return;
    this.probe();
  }

  // 探测频道的读取权限，更新没权限的频道；有变化就按新的频道集合重连
  // recheck：定期复查。连接正常时也会跑，不动"连接失败后要不要探测"的开关和退避，
  // 否则复查把 probeSettled 置为 true 后，之后再有频道被撤权限导致连接失败，要等下一轮复查才发现
  async probe({ recheck = false } = {}) {
    this.probing = true;
    const topics = this.topics;
    const topicsKey = this.topicsKey;
    const credential = this.credential;
    const auth = authParam(JSON.parse(credential));
    let results;
    try {
      results = await probeTopics(this.server, topics, auth);
    } finally {
      this.probing = false;
    }
    // 探测期间退订了、换了频道或凭据：结果作废，等新的连接失败时再探
    if (this.disposed || this.topicsKey !== topicsKey || this.credential !== credential) return;

    if (!recheck) {
      this.probeSettled = !results.includes("unknown");
      if (!this.probeSettled) {
        this.probeNotBefore = Date.now() + this.probeBackoff;
        this.probeBackoff = Math.min(this.probeBackoff * 2, PROBE_RETRY_MAX_MS);
      }
    }
    const next = new Set(this.denied);
    topics.forEach((t, i) => {
      if (results[i] === "denied") next.add(t);
      // 结果不明的保持原样：断网时不能把没权限的频道误放回连接，也不能把正常的误判成没权限
      else if (results[i] !== "unknown") next.delete(t);
    });
    const restored = new Set([...this.denied].filter((t) => !next.has(t)));
    const changed = restored.size > 0 || [...next].some((t) => !this.denied.has(t));
    this.denied = next;
    this.scheduleRecheck();
    if (!changed) return;
    publishStatus();
    this.connect({ restored });
  }

  scheduleRecheck() {
    if (this.denied.size === 0) {
      this.clearRecheck();
      return;
    }
    if (this.recheckTimer) return;
    this.recheckTimer = setTimeout(() => {
      this.recheckTimer = null;
      if (!this.probing) this.probe({ recheck: true });
      else this.scheduleRecheck();
    }, DENIED_RECHECK_MS);
  }

  clearRecheck() {
    if (this.recheckTimer) {
      clearTimeout(this.recheckTimer);
      this.recheckTimer = null;
    }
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
    const deniedTopics = [];
    for (const [server, conn] of connections) {
      // 连上了、但有频道没有读取权限的服务器也算 partial：其余频道在正常收，个别频道收不到
      serverStatus[server] = conn.status === "open" && conn.denied.size > 0 ? "partial" : conn.status;
      for (const topic of conn.denied) deniedTopics.push(makeSubscription(server, topic));
    }
    const all = Object.values(serverStatus);
    let status = "idle";
    // 全部失败才算 error；只有部分失败时是 partial（同样红灯，但闪烁），提示"还有服务器在正常收消息"
    const errors = all.filter((s) => s === "error").length;
    if (errors > 0) status = errors === all.length ? "error" : "partial";
    else if (all.includes("partial")) status = "partial";
    else if (all.includes("connecting")) status = "connecting";
    else if (all.length > 0) status = "open";
    setStatus(status);
    // deniedTopics：没有读取权限、暂停接收的频道（订阅标识），给弹窗和消息中心标出来
    browser.storage.local.set({ serverStatus, deniedTopics });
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
  // 连接里的频道按名字排：订阅列表拖动排序只改了显示顺序，同一台服务器的频道集合没变，不应该重连
  for (const list of byServer.values()) list.sort();

  for (const [server, conn] of connections) {
    if (!byServer.has(server)) {
      conn.dispose();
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
    // 换了凭据，原来没权限的频道可能有权限了，全部放回去重新试；
    // 只是增减了频道，退订掉的从没权限列表里去掉，其余的继续剔除（新频道没权限的话，连接失败时会探测出来）
    // 换凭据放回去的频道和复查放回的一样处理补收（restored），否则其余频道在重连这一下的消息会丢
    let restored = new Set();
    if (conn.credential !== credential) {
      restored = new Set([...conn.denied].filter((t) => serverTopics.includes(t)));
      conn.denied.clear();
    } else {
      for (const t of conn.denied) if (!serverTopics.includes(t)) conn.denied.delete(t);
    }
    conn.scheduleRecheck();
    conn.resetProbe();
    conn.topics = serverTopics;
    conn.credential = credential;
    conn.connect({ restored });
  }

  publishStatus();
}

// 系统报告网络恢复时立即重连，不干等 watchdog（比如路由器重启后，Firefox 比网络先起来的情况）
window.addEventListener("online", () => {
  for (const conn of connections.values()) {
    // 已连上或正在建立连接的不动，只重连出错的，免得把 watchdog 刚发起的连接打断
    if (conn.es && conn.es.readyState !== EventSource.CLOSED && (conn.status !== "error" || conn.attempting)) continue;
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
  if (changes.topics) dropUnsubscribedMessages();
  if (changes.historyLimit) applyHistoryLimit();
});

// 读入未读记录。旧版本只存了未读条数（unreadCount），那几条就是消息列表最前面的几条
// （最新的在前；打开弹窗会清零），换算成 id 后删掉旧字段
async function loadUnread() {
  const { unreadIds: stored, unreadCount = 0, messages = [] } =
    await browser.storage.local.get({ unreadIds: null, unreadCount: 0, messages: [] });
  if (Array.isArray(stored)) {
    const exists = new Set(messages.map((m) => m.id));
    await saveUnread(stored.filter((id) => exists.has(id)));
    return;
  }
  await saveUnread(messages.slice(0, unreadCount).map((m) => m.id));
  await browser.storage.local.remove("unreadCount");
}

browser.runtime.onMessage.addListener((msg) => {
  if (!msg) return undefined;
  if (msg.type === "markRead" && Array.isArray(msg.ids)) return markRead(msg.ids);
  if (msg.type === "deleteMessages") return deleteMessages(msg);
  return undefined;
});

async function init() {
  // 先读入未读记录（旧版本的未读条数要按清理前的消息列表换算），再清理已退订频道的消息，
  // 最后才连服务器，免得新消息按空的未读列表写进去
  await serial(loadUnread);
  await dropUnsubscribedMessages();
  await syncConnections();
}

// 常驻后台页：脚本被加载本身就等于扩展启动了，不需要再额外监听
// onStartup/onInstalled 去重复触发 init（那样会导致并发开出两条 SSE 连接，收到重复消息）
init();
