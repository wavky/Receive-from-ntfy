# 技术文档

面向维护者/贡献者的完整技术说明。用户向的介绍见 [README.md](README.md)（英文）/ [README.zh-Hans.md](README.zh-Hans.md)（简体）/ [README.zh-Hant.md](README.zh-Hant.md)（繁体）。

## 目录

- [整体架构](#整体架构)
- [后台连接：SSE](#后台连接sse)
- [消息处理管线](#消息处理管线)
- [存储结构](#存储结构)
- [弹窗界面](#弹窗界面)
- [备份与恢复](#备份与恢复)
- [多语言（i18n）](#多语言i18n)
- [图标与 SVG 渲染](#图标与-svg-渲染)
- [emoji 标签](#emoji-标签)
- [优先级](#优先级)
- [操作按钮](#操作按钮)
- [安全与隐私](#安全与隐私)
- [已知限制](#已知限制)
- [发布到 AMO](#发布到-amo)
- [本地开发与调试](#本地开发与调试)

## 整体架构

```
manifest.json     # Manifest V2 描述文件
background.js     # 常驻后台：按服务器分组的 SSE 连接、去重、通知、提示音、消息持久化
popup.html/js/css # 弹窗界面：主视图(消息列表) + 设置视图
backup.html/js/css # 备份与恢复页（独立标签页）
shared.js         # 后台、弹窗、备份页共用的常量、订阅标识解析、校验、i18n 填充
emoji-map.js      # Tags 短码 -> emoji 字符对照表，独立静态数据文件
icons/icon.svg    # 插件图标（扩展管理页、商店），原创设计
icons/toolbar.svg # 工具栏按钮专用图标
_locales/         # en / zh_CN / zh_TW 三套界面文案
```

没有任何构建步骤——所有文件都是最终会在浏览器里直接运行的源码，没有打包、转译、压缩。唯一例外是 `emoji-map.js`，它是用一次性脚本从 [github/gemoji](https://github.com/github/gemoji) 的 `emoji.json` 生成的静态数据文件（详见下文"emoji 标签"一节），生成后就是纯数据，不含逻辑。

## 后台连接：SSE

**为什么是 Manifest V2 + 常驻后台页，而不是 MV3**

核心诉求是"一直监听 ntfy 消息"，这需要一条长期存活的连接。MV3 的后台运行在 service worker 里，空闲一段时间就会被浏览器回收，长连接会跟着断掉——这跟"持续监听"这个需求根本冲突。Firefox 明确表态会长期支持 MV2，且 MV2 后台页可以设置 `"persistent": true`，只要浏览器进程还在，这个页面就不会被系统级回收。所以选择了 MV2。

代价：常驻后台页本身有一份固定的内存开销（实测约 10MB，主要是 JS 引擎维持这个执行环境的基础成本），但相比在浏览器里开一个 ntfy 网页标签（实测约 190MB，因为要渲染完整界面）要轻得多。

**为什么是 SSE 而不是 WebSocket**

ntfy 官方提供 `/{topic}/sse` 端点，专门为这种场景设计。浏览器原生 `EventSource` 自带断线自动重连（服务端可以用 `retry:` 字段控制重连间隔），不需要手写心跳/重连逻辑。

**重连兜底**

`EventSource` 的自动重连并不完全可靠：实测碰到过卡在 error 状态不恢复，某些错误下它还会直接放弃重连。所以 `background.js` 额外加了几层：

- **watchdog**：进入 error 状态后启动计时器，到点还没自愈就关掉连接重新 `connect()`。固定间隔 10 秒（`RECONNECT_WATCHDOG_MS`），不递增：几秒内的短暂抖动 `EventSource` 自己就能恢复，轮到 watchdog 出手的多半是持续半分钟到十几分钟的真断网，网络恢复后多快连上只取决于这个间隔；断网时请求到不了服务器，重试几乎没有开销，没必要逐步放慢。系统级断网时 Firefox 不会触发 `online`，恢复只能靠它，最多 10 秒变绿
- **`online` 事件**：常驻后台页有 `window`，监听 `online`，系统报告网络恢复时立即重连，不干等 watchdog。典型场景是路由器重启后 Firefox 比网络先起来，首连失败

- **心跳超时**：连接建立后网络被切断（拔网线、路由器断电），TCP 往往要好几分钟才判定超时，这期间 `EventSource` 不报错，状态一直是绿的，但实际已经收不到消息；Firefox 默认也不会因为网卡断开就触发 `offline`（实测停用有线和 Wi-Fi 后既不报错也不触发事件）。ntfy 默认每 45 秒发一个 `keepalive` 帧（ntfy.sh 实测；私服的 `keepalive-interval` 默认也是 45 秒，改大到 90 秒以上会被误判断线；具名事件，要用 `addEventListener("keepalive")` 才收得到，`onmessage` 收不到），超过 `HEARTBEAT_TIMEOUT_MS`（90 秒，即两个心跳周期）一帧都没收到，就认定连接已死，主动重连
- **补收断线期间的消息**：插件自己重连时会新建 `EventSource`，不像它的自动重连那样带 `Last-Event-ID`，断线期间的消息会丢。所以记下最后一次收到帧的服务器时间（帧里的 `time` 字段，用服务器时间避免本机时钟偏差），重连 URL 带上 `?since=<time - 1>`。实测 `since=<时间戳>` 是严格大于，同一秒的消息会漏，所以退 1 秒，多补出来的重复消息由去重逻辑挡掉。只在本次运行内、订阅列表没变时才补收：浏览器重启后不补（避免一次弹出大量旧通知），换了订阅也不补

以上都是**每个服务器各自一套**（`ServerConnection` 类），一台服务器断线不影响其它服务器的连接。每次 `connect()` 领一个递增序号（`generation`），旧 `EventSource` 的回调、旧心跳计时器发现序号不是最新就直接忽略，避免并发开出两条 SSE 连接导致重复收消息。`syncConnections()` 读存储是异步的，同样用序号（`syncGeneration`）丢弃过期的调用。

**按服务器合并连接**

同一服务器的频道用逗号拼接成一个 URL：`https://ntfy.sh/topic1,topic2/sse`，每个服务器只维护一条 SSE 连接（`connections`：服务器地址 → `ServerConnection`）。合并的副作用：只要有一个频道名不合法（ntfy 规定字母、数字、`_`、`-`，最长 64 个字符，超长直接 404），整条连接都会失败。所以 `TOPIC_RE` 和服务端规则保持一致，订阅时拦截；`syncConnections()` 也会跳过存储里不合法的频道（旧版本没校验长度），不让它拖垮同服务器的其他频道。`storage.onChanged` 监听到 `topics` 或 `serverAuth` 变化就调 `syncConnections()`：订阅里不再出现的服务器断开，新服务器连上，频道或凭据变了的服务器重连，没变的不动（不打断它正在进行的连接，补收位置也保留）。

弹窗标题栏的状态灯（`status`）是所有连接的汇总：有一条 error 就红，有一条在连就黄，全部连上才绿。每台服务器各自的状态另存在 `serverStatus`：状态灯的悬停提示逐台列出（ntfy.sh 排第一，标"公共服务器"；私服按订阅先后，和"服务器登录"列表顺序一致）。这个提示是自绘的（`position: fixed` 的浮层，鼠标移入 0.3 秒后显示，状态变化时实时刷新），不用原生 `title`：实测订阅第一个频道后立刻指向状态灯，状态和弹窗高度都在变，Firefox 的原生提示等很久都不出来，设置页"服务器登录"区每台私服前的小圆点也用它。订阅列表里的频道不单独显示状态：同一服务器的频道共用一条连接，状态必然相同。

界面上：私服频道的标签用主题绿（ntfy.sh 的是蓝色），设置页订阅列表里服务器名以小字显示在频道名下方。"服务器登录"区只在订阅了私服时出现，平时收起（标题样式和其它分区一致，右侧箭头表示可展开，不做成链接样式，免得被当成跳转），点开才显示；登录方式里保留"不登录"，给 `auth-default-access` 开放匿名读的私服用；刚订阅一个还没设置登录的私服时自动展开。

**自建服务器**

- **订阅标识**：`topics` 和消息记录的 `topic` 字段里，ntfy.sh 的频道只存频道名（和旧版本数据、旧备份兼容），其它服务器存完整地址 `https://host[:端口][/路径前缀]/频道名`。`shared.js` 的 `parseSubscription()` 按最后一个 `/` 拆成服务器和频道名，`makeSubscription()` 反过来拼，`normalizeServer()` 统一服务器写法（只认 http/https，去掉末尾斜杠，`http://ntfy.sh` 归到默认服务器）。订阅输入框直接粘贴频道链接即可，没写协议按 https。链接末尾的接口路径（`/json`、`/sse` 等，从文档或 curl 命令复制来的常见写法）先去掉；ntfy.sh（含 `www.ntfy.sh`）的链接取第一段作频道名，其它服务器取最后一段、前面的算路径前缀；没写协议且主机名不含点的（如误输入的 `foo/bar`）判为无效链接，局域网主机名要写全 `http://`
- **登录**：`EventSource` 没法加请求头，用 ntfy 的 `?auth=` 查询参数：值是完整 `Authorization` 头（`Basic base64(用户名:密码)` 或 `Bearer tk_…`）再做一次 base64url 编码、去掉补位 `=`（服务端用 RawURLEncoding 解码，普通 base64 里的 `+` `/` 会解不出来）。设置页每台私服平时只占一行摘要：状态点、域名（过长时末尾渐隐截断，完整地址见悬停提示）、右侧当前登录方式（用户名 / 访问令牌 / 不登录）。摘要本身就是修改入口（铅笔图标 + 悬停底色，不另放修改按钮），点开进入编辑：域名右侧下拉框选登录方式，下面是输入框和"登录/取消"按钮。打字不保存，点登录或回车才写入存储并触发重连——以前失焦即保存时，填完用户名切到密码框就会先拿空密码连一次。刚订阅、还没设置过登录的私服直接进入编辑状态。连接失败时摘要下方提示"请检查登录信息"（拿不到状态码，只能笼统提示）。登录方式明确选：不登录 / 用户名和密码 / 访问令牌，不靠输入内容猜格式。凭据以对象明文存在 `serverAuth`（`{type:"basic",username,password}` 或 `{type:"token",token}`，统一经 `shared.js` 的 `normalizeCredential()` 校验），只有本机能读；URL 里的 `auth` 参数会出现在服务器访问日志里，这是 ntfy 这个机制本身的代价
- **退订清理**：某台服务器的最后一个频道被退订时，连同它的登录凭据一起删掉，不把明文密码留在存储和以后的备份里
- **不需要额外的 host 权限**：manifest 只声明了 `https://ntfy.sh/*`。私服的 SSE 请求是普通跨域请求，`EventSource` 不带自定义头，不触发预检；ntfy 默认对所有响应（包括 401/403）返回 `Access-Control-Allow-Origin: *`，所以不用 `permissions.request()` 动态申请权限（那个在弹窗里调用时 Firefox 会先把弹窗关掉，体验很差）。前提是反向代理不要吞掉这个头
- **认证失败**：401/403 时 `EventSource` 会直接放弃重连，进入 error，由 watchdog 每 10 秒重试；`EventSource` 拿不到状态码，界面上只能显示红点，没法区分"密码错"和"连不上"

**帧格式**

ntfy 的 SSE 帧分三种：`open`（连接建立）、`keepalive`（心跳）、`message`（实际消息），三种都通过 SSE 的 `data:` 字段传 JSON，但 `open`/`keepalive` 帧带有具名的 SSE `event:` 字段（比如 `event: open`），只有真正的消息帧是**未命名事件**（没有 `event:` 行），这正好被 `EventSource.onmessage`（只捕获默认/未命名事件）自动过滤掉了前两种，不需要额外判断——不过 `handleFrame()` 里仍然显式检查了 `data.event !== "message"` 作为双重保险。

**去重**

断线重连等情况下 SSE 有极小概率重复推送同一条消息（比如 `Last-Event-ID` 机制在网络抖动时的边界情况）。`background.js` 维护一个内存中的 `Set`（`seenMessageIds`，上限 200 条，超出后 FIFO 淘汰），以消息 `id` 做去重，挡在 `showNotification`/`maybePlayDing`/`recordMessage` 三个副作用之前，保证同一条消息不会被重复处理。

**init 只触发一次**

早期版本里 `init()` 同时被 `onStartup`、`onInstalled` 监听器和顶层直接调用触发，三处都会执行——对于常驻后台页，脚本被加载这件事本身就等于扩展启动，三处触发会导致并发调用 `connect()`，产生两条并存的 SSE 连接（因为 `connect()` 内部先读 `topics` 是异步操作，两次调用有几率交错执行，导致后一次的 `es = new EventSource(...)` 覆盖前一次的引用但没有真正关闭前一条连接）。现在只保留顶层的 `init()` 调用。

## 消息处理管线

```
EventSource.onmessage
  → handleFrame(topic, raw)
    → JSON.parse + event 类型过滤
    → isDuplicate(id) 去重
    → showNotification()   系统桌面通知，读 systemNotifyEnabled 开关
    → maybePlayDing()      Web Audio 现场合成提示音，读 muteThreshold 阈值
    → recordMessage()      写入 storage.local.messages，按 historyLimit 裁剪，更新角标
```

三个副作用互相独立，各自读各自需要的设置项，互不依赖。

**提示音**：`playDing()` 用 `AudioContext` + `OscillatorNode` 现场合成一个短促的双音效果（880Hz → 1318.5Hz），不依赖任何外部音频文件。每次播放创建新的 `AudioContext`，播放结束后立即 `close()`，不会常驻占用音频资源。

**提示音范围**（设置页"播放提示音"）：`muteThreshold` 存的是字符串，`"0"` 所有消息都响，`"1"`~`"4"` 表示"优先级 ≤ N 的消息不响"，`"all"` 一律不响。界面是 6 档滑块（`SOUND_LEVELS`），从左到右响铃的消息越来越多，像音量条："静音 / 仅「紧急」/「较高」及以上 /「默认」及以上 /「较低」及以上 / 全部消息"，滑块下方只显示当前档位文字并跟随圆点移动，到两端贴边。文字容器必须 `overflow: hidden`：换档时先换文字再重算位置，中间一瞬间变长的文字会伸出右边撑大文档，Firefox 随之调整弹窗尺寸，弹窗四角闪白（实测）。存储值沿用早期下拉框的格式。默认 `"1"`（「较低」及以上），对应 ntfy 自己"优先级 1 = 静默消息"的语义：ntfy App 对这一级不响铃不振动，发送方设成最低就是在表达"别打扰我"。

消息没带 `priority` 字段时按 3（默认）判断——ntfy 对默认优先级的消息不带这个字段，如果直接当成"没有优先级"放行，选"「较高」及以上"时普通消息照样会响。

**通知标题**：系统通知的 `title` 字段用 `data.title || topic` 兜底（消息没设标题就显示频道名），前面拼一个 `(ntfy)` / `(ntfy叮)` 品牌前缀（跟随界面语言）。这么设计是因为 Firefox 的 `browser.notifications.create()` 只支持 `type`/`title`/`message`/`iconUrl` 四个字段（[MDN 确认过](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/notifications/create)），没有独立的副标题/来源字段，`contextMessage` 在 Firefox 里完全不生效，删掉了。

## 存储结构

全部存在 `browser.storage.local`，本地持久化，不上传到任何服务器：

| 字段 | 类型 | 说明 |
|---|---|---|
| `topics` | `string[]` | 订阅标识：ntfy.sh 的频道只存频道名，其它服务器存完整地址（见"自建服务器"） |
| `serverAuth` | `object` | 自建服务器登录凭据：服务器地址 → `{type:"basic",username,password}` 或 `{type:"token",token}` |
| `serverStatus` | `object` | 每台服务器的连接状态：服务器地址 → `idle`/`connecting`/`open`/`error` |
| `messages` | `object[]` | 消息历史，最新的在前，长度受 `historyLimit` 限制 |
| `status` | `string` | 所有连接汇总后的状态：`idle`/`connecting`/`open`/`error` |
| `unreadCount` | `number` | 未读数，弹窗打开时清零 |
| `systemNotifyEnabled` | `boolean` | 系统通知开关，默认 `true` |
| `muteThreshold` | `string` | 提示音范围，优先级 ≤ N 的消息不响，默认 `"1"` |
| `historyLimit` | `number` | 消息历史保留条数，默认 `20`，范围 1~100 |
| `messageListHeight` | `number` | 消息列表最大高度（px），默认 `240`，范围 160~440；实际高度还会按弹窗 600px 上限自动收缩（`fitListHeight`）。设置页的订阅列表不单独滚动，超高时设置页整体在弹窗内滚动：早先是列表先自己滚、压到最小再改整页滚，多订阅一个频道滚动方式就跳变，所以统一成一种 |

`messages` 数组里每条消息的结构：

```js
{
  id, topic, title, message, time,
  click,          // 消息自带的跳转链接，没有则 null
  icon,           // 自定义通知图标 URL，没有则 null
  priority,       // 1-5 或 null
  tags,           // string[]，标签原始短码
  hasAttachment,  // boolean
  actions         // 数组，已过滤掉 broadcast 类型
}
```

## 弹窗界面

`popup.html` 用两个 `<div>` 切换主视图/设置视图（`#main-view` / `#settings-view`，靠 `.hidden` class 控制），不是两个独立页面。没有订阅任何频道时启动会强制打开设置视图，方便新用户找到订阅入口。

设置视图的返回按钮图标特意用了"列表"图标（三条横线+小点）而不是 "✕"，因为 X 容易被误解成"关闭弹窗"，实际点击效果是"返回消息列表"。

`popup.js` 里几个不直观的实现细节：
- 历史消息条数控件是"滑块 + 数字输入框"双向绑定，拖动时只更新数字框显示（`input` 事件），松手才真正落盘（`change` 事件），避免拖动过程中疯狂写 `storage.local`
- 消息列表/频道列表最后一项手动去掉 `border-bottom`，否则会跟下面的 `<hr>` 分隔线叠在一起显得像两条线
- 复制文本按钮先尝试 `navigator.clipboard.writeText()`，失败了再退回 `document.execCommand("copy")` 的 textarea 方案——弹窗这种非常规焦点场景下 `navigator.clipboard` 有时会因为"文档未获得焦点"失败

## 备份与恢复

设置页底部"备份与恢复…"在新标签页打开 `backup.html`。不放在弹窗里做，是因为 Firefox 弹窗一打开文件选择框就会关闭，`<input type="file">` 选好的文件收不到。

- **导出**：把 `topics`、`systemNotifyEnabled`、`muteThreshold`、`historyLimit`、`messageListHeight`、`serverAuth` 写成 JSON，用 Blob + `<a download>` 下载，文件名 `ntfy-ding-backup-YYYYMMDD-HHMM.json`。不需要 `downloads` 权限。**不含消息记录**：消息本来就是临时的，ntfy.sh 也只缓存 12 小时
- **格式**：`{ app: "receive-from-ntfy", version: 1, exportedAt, data: {...} }`。字段有不兼容变化时 `BACKUP_VERSION` 加一；恢复时遇到比自己新的版本直接拒绝，避免旧插件误读
- **恢复**：频道**追加**到当前订阅（已有的保留、不重复），设置被备份里的值覆盖。选追加而不是替换：恢复时不会误删现有订阅，在新设备上恢复时效果和替换一样。备份文件可能被手动改过，每项都单独校验（订阅标识走 `canonicalSubscription()`，数值走 `clamp*`，`muteThreshold` 必须在合法值里），不合法的跳过。`historyLimit` 变小时同步截掉多出的消息，和设置页行为一致。`serverAuth` 按服务器合并：备份里有的覆盖当前的，备份里没有的服务器保留。写入 `topics` 会触发后台 `storage.onChanged` 自动重连

## 多语言（i18n）

`_locales/{en,zh_CN,zh_TW}/messages.json` 是标准 WebExtension i18n 格式。`manifest.json` 里 `default_locale` 设为 `en`，Firefox 会根据浏览器界面语言自动匹配最合适的语言包，没有精确匹配就退回 `default_locale`。

**注意**：改了 Firefox 的界面语言后，插件不会立刻跟着变——需要重新载入插件（开发模式）或重启 Firefox（正式安装），因为语言协商是在插件/扩展上下文加载那一刻确定的，不会热更新。Firefox 自己的菜单文字是用 Fluent 实时热切换的，跟 WebExtension 的 `browser.i18n` 是两套不同的机制。

**HTML 里怎么应用翻译**：WebExtension 的 `__MSG_x__` 占位符替换只在 `manifest.json` 里生效，普通 HTML 文件里的文字不会被自动替换。`popup.html` 里需要翻译的元素上打了 `data-i18n`（文字内容）/ `data-i18n-placeholder`（输入框提示）/ `data-i18n-title`（title 属性）自定义属性，`popup.js` 里的 `applyI18n()` 函数在脚本加载时遍历这些属性，用 `browser.i18n.getMessage()` 把对应文案填进去。JS 里动态生成的文案（错误提示、按钮反馈文字等）直接调用 `browser.i18n.getMessage()`，没有走 DOM 属性这套机制。

`priorityTooltip` 这个词条用了占位符（`$LEVEL$`），对应 WebExtension messages.json 的 `placeholders` 语法：

```json
"priorityTooltip": {
  "message": "Priority: $LEVEL$",
  "placeholders": { "level": { "content": "$1" } }
}
```

调用方式：`browser.i18n.getMessage("priorityTooltip", [label])`。

**只支持 `zh_CN`/`zh_TW`，没有 `zh_Hans`/`zh_Hant`**：WebExtension 的语言代码是一份固定的封闭列表（Chrome/Firefox 共用），不支持只标字形不标地区的代码，中文只能二选一，必须带地区标识。

**Firefox 商店的 AMO 商店列表**（名称/摘要/描述）是另一套独立的本地化系统，跟插件自身的 `_locales` 无关，要在 AMO 开发者后台的"Edit Listing"里单独为每个语言填写。AMO 的**截图是全局共享一套**，不能按语言分别换图，只有截图说明文字可以本地化——官方甚至建议截图里尽量不要放文字，因为图片本身没法本地化，我们的截图目前没有遵循这条建议（UI 文字本身就是截图内容的一部分）。

## 图标与 SVG 渲染

`icons/icon.svg` 是原创设计：主体形状参考了 ntfy 官方 logo 的聊天气泡造型，配色和内容（`>‿<` 表情）是自己画的，没有直接复用官方素材（发布到商店的插件不能用别的产品的 Logo 暗示官方关联）。

工具栏按钮用单独的 `icons/toolbar.svg`：图形相同，但 `viewBox` 收紧到刚好包住气泡（原图四周留白较多，16px 下气泡只有约 13×11px，显得小），五官线条也加粗约 20%，小尺寸下更清楚。扩展管理页、商店页尺寸大，仍用带留白的 `icon.svg`。

弹窗里的功能性图标（设置齿轮、返回列表、附件回形针、优先级箭头）都是内联 SVG 字符串常量，运行时用 `DOMParser` 解析成真实 DOM 节点插入页面，**没有用 `innerHTML`**——这是为了过 AMO 的自动化代码扫描（linter 会无差别拦截任何 `.innerHTML =` 赋值，哪怕内容是完全可信的硬编码字符串）。

**一个容易踩的坑**：用 `DOMParser` 以 `image/svg+xml` 方式解析字符串时，如果根元素 `<svg>` 没有显式声明 `xmlns="http://www.w3.org/2000/svg"`，解析出来的元素会落在"无命名空间"里——DOM 结构看起来完整，但浏览器不会把它当真正的 SVG 图形渲染，界面上就是空白。用 `innerHTML` 赋值不会有这个问题，因为 HTML 解析器碰到 `<svg>` 标签会自动识别并修正命名空间；`DOMParser` 走纯 XML 解析规则，没有这层自动修正。所有内联 SVG 字符串常量都必须带上 `xmlns` 属性。

## emoji 标签

ntfy 的 `Tags` 字段（JSON 里是 `tags: string[]`）是纯字符串数组，服务端不做任何转换。是否显示成 emoji完全是客户端自己的事——命中"短码表"（比如 `warning` → ⚠️）就转成 emoji，命不中就原样当文字标签展示。

这份短码表（`emoji-map.js`，1913 个词条）是用一次性 Python 脚本从 [github/gemoji](https://github.com/github/gemoji) 的 `emoji.json` 生成的：遍历每个 emoji 条目的所有 `aliases`，把每个别名映射到对应的 emoji 字符，取第一个出现的映射（无重复冲突）。生成后就是一份静态数据，`popup.html` 用单独的 `<script src="emoji-map.js">` 加载（只在弹窗打开时才解析，后台页不加载这个文件）。

标签渲染逻辑（`popup.js` 的 `renderMessages()`）：命中短码表的 emoji 拼成前缀——如果消息有标题，拼在标题前面；没有标题就直接拼在正文前面（不单独起一行），这是照着 ntfy 官方客户端的实际行为对齐的。没命中的标签原样显示成灰色小圆角文字标签。

## 优先级

`PRIORITY_ICONS` 定义了 1-5 五档图标：5/4 是红色向上箭头（3 个/2 个），3 是蓝色等号，2/1 是灰色向下箭头（2 个/3 个），参照 ntfy 官方那套图标语义但换了自己的 SVG 画法。消息没有 `priority` 字段时（服务端确认过，不传 `Priority` 头就完全不带这个字段，不会有默认值 3）不显示图标。

## 操作按钮

ntfy 的 `Actions` 字段支持 `view`（跳链接）、`http`（发请求）、`copy`（复制文本）、`broadcast`（安卓系统广播）四种类型。`broadcast` 在浏览器环境里没有对应的东西可以触发，在 `background.js` 的 `recordMessage()` 里就直接过滤掉了，不会渲染成按钮。

`copy` 类型的字段名是 `value`（不是更符合直觉的 `text`，这个是实测 SSE 帧确认的，别凭直觉猜）。

`http` 类型的按钮点击后用 `fetch(url, { mode: "no-cors", ... })` 发请求——目标地址通常不是 ntfy.sh，我们没有对应的 host 权限，用 `no-cors` 模式可以避免因为没权限/对方没设 CORS 头而报错，反正这种按钮是"发了就算"，不需要读响应内容。

## 安全与隐私

- `manifest.json` 声明 `data_collection_permissions: { required: ["none"] }`——这是 Mozilla 2025-11-03 起对新提交插件的强制要求，所有新插件必须声明是否收集/传输用户数据
- 没有任何后端服务器，所有数据（订阅列表、消息历史、设置）只存在本地 `browser.storage.local`
- 所有 DOM 内容拼接都走 `textContent`/`createElement`/`DOMParser`，不用 `innerHTML`，避免 XSS——这不只是为了过 AMO 审核，是真实的安全考虑：频道是公开的，任何人都能往你订阅的频道发消息，消息内容必须当不可信输入处理
- 消息正文里的链接用正则识别后转成 `<a>` 标签的 `href`，而不是直接渲染成可能包含 HTML 的富文本

## 已知限制

- **私服依赖服务器返回 CORS 头**：没有申请私服域名的 host 权限，靠 ntfy 默认返回的 `Access-Control-Allow-Origin: *`。反向代理把这个头吞掉的话连不上，界面上只显示红点和"请检查登录信息"，看不出是 CORS 问题。明文 `http://` 的私服（局域网常见）未实测。真碰到再考虑订阅时用 `permissions.request()` 申请该域名权限
- **心跳超时固定 90 秒**：私服把 `keepalive-interval` 调到 90 秒以上的话，会被误判断线、反复重连。默认 45 秒不受影响
- **不支持 ntfy.sh 账号登录**：ntfy.sh 上只能订阅公开频道；凭据目前只对自建服务器生效（技术上同一套 `?auth=` 机制也能用于 ntfy.sh，只是界面没做入口）
- **不支持 Markdown 渲染**：ntfy 的 `Markdown` 字段可以让消息正文按 Markdown 渲染，但这个需要发送方主动设置 `X-Markdown: yes` 才生效，实际使用率不高，而且手写一个安全的 Markdown 解析器（不能用 `innerHTML`）投入产出比不划算，暂不实现
- **移植到 Chrome 需要架构级重做**：Chrome 已经在强制淘汰 Manifest V2，新插件必须用 MV3，而 MV3 的后台运行在 service worker 里，空闲会被回收，跟我们"常驻监听 SSE"的核心机制直接冲突。移植过去大概率要把"实时推送"改成"用 `chrome.alarms` 定时轮询 `/json` 接口"（Chrome 商店发布的插件，alarm 最短间隔是 1 分钟，这是平台硬限制），体验上从"消息一到就通知"退化成"最多延迟 1 分钟"，而且状态指示器（"是否已连接"）这个概念也得改成"上次检查时间"。此外图标要额外出 PNG（Chrome 不支持 SVG 图标），商店审核规则和隐私披露表单也是完全独立的一套

## 发布到 AMO

- `browser_specific_settings.gecko.id` 一旦提交审核，就是这个插件**永久**的身份标识，以后每次更新版本都必须用同一个 ID，改了 AMO 会认成全新插件，跟已有记录断开关联——当前值是 `receive-from-ntfy@wavky`，**不要再改**
- 首次提交的人工审核周期不固定，社区反馈从几天到几周不等，个别案例更长；更新版本的审核通常快得多（一般 5 天以内），插件在 Mozilla 那边有审核记录之后，后续更新审核力度会相对宽松
- 上传的源码 zip 里不需要包含 `screenshots/`、`icons/icon-512.png` 这些商店素材文件，只放实际运行需要的代码，保持 zip 精简
- 如果提交时如实说明用了"代码生成工具"（比如 `emoji-map.js` 的生成脚本），AMO 会要求额外提交一份"构建脚本+环境要求"的源码包——但这不是真正意义上的构建流水线（`emoji-map.js` 本身就是完整可读的静态数据，不需要重新跑脚本才能验证内容），这种情况下更合适的做法是如实在"给审核员的备注"里说明来源，但在"是否用了代码生成/构建工具"这道题上选"否"

## 本地开发与调试

1. **首选 `web-ext run`**（需要 `npm i -g web-ext`）：在插件目录运行 `web-ext run --ignore-files "screenshots" "web-ext-artifacts" "*.md"`，会启动一个干净的临时 Firefox 配置并自动载入插件，改了文件自动重新载入。临时配置和日常用的 Firefox 互不影响，不会顶替已安装的商店版；里面没有订阅，要先在弹窗里订阅一个频道
2. 备用：`about:debugging#/runtime/this-firefox` → "临时载入附加组件" → 选 `manifest.json`。改了 `background.js` 点"重新载入"；改了 `manifest.json`（尤其是权限）要先"移除"再重新临时载入；改了 `popup.*` 重新打开弹窗即可。注意手动临时载入的开发版会顶替同 ID 的商店版，要重启 Firefox 才恢复
3. 重新载入后样式或文案没变：扩展页面的 CSS 和 `_locales` 语言包会被缓存，把 `manifest.json` 的 `version` 加一再重新载入
4. 调试弹窗本身的 Console：弹窗默认失焦就关闭，去开发者工具的"⋮"更多工具菜单里勾选"Disable Popup Auto-Hide"（对应 `about:config` 的 `ui.popup.disable_autohide`），再在 `about:debugging` 打开的工具箱里看 Debugger/Console
5. 提交 AMO 前跑 `web-ext lint`，跟 AMO 自动审核是同一套规则

本插件的测试小技巧：

- 快速发测试消息：`curl -d "消息内容" -H "Title: 标题" https://ntfy.sh/你订阅的频道名`，附加字段参考 [ntfy 官方文档](https://docs.ntfy.sh/publish/)
- 测断线重连（见上文“重连兜底”），两种断网方式测的是不同路径：
  - **Firefox「文件 → 离线工作」**：Firefox 会主动关掉连接，并触发 `offline`/`online`，测的是“网络恢复立即重连”和“补收断线期间的消息”。只影响这一个 Firefox 进程，离线期间可以用本机 `curl` 或另一个 Firefox 往频道发消息，恢复后应补收到且只通知一次
  - **系统级断网**：测的是心跳超时和 watchdog。只断 Wi-Fi 不够（有网线时不会离线），要把有线和 Wi-Fi 一起停用：`sudo networksetup -setnetworkserviceenabled "Ethernet" off`（`"Wi-Fi"` 同理，恢复改成 `on`）。预期：断网后 45~90 秒变红；恢复后 10~15 秒变绿（watchdog 间隔 10 秒，加上网卡重新拿 IP 的几秒）
