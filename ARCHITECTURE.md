# 技术文档

面向维护者/贡献者的完整技术说明。用户向的介绍见 [README.md](README.md)（英文）/ [README.zh-Hans.md](README.zh-Hans.md)（简体）/ [README.zh-Hant.md](README.zh-Hant.md)（繁体）。

## 目录

- [整体架构](#整体架构)
- [后台连接：SSE](#后台连接sse)
- [消息处理管线](#消息处理管线)
- [存储结构](#存储结构)
- [弹窗界面](#弹窗界面)
- [消息看板](#消息看板)
- [未读与已读](#未读与已读)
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
board.html/js/css # 消息看板（独立标签页）：左栏频道列表 + 右栏消息流
ui-common.js      # 弹窗和看板共用的界面渲染：消息卡片、优先级图标、链接识别、操作按钮、状态灯提示
common.css        # 弹窗和看板共用的样式：状态灯、消息卡片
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

- **watchdog**：每次 `connect()` 发起连接时就启动计时器，连上（`onopen`）才清掉；到点还没连上（包括进了 error 没自愈，以及卡在建连既不 open 也不 error，比如路由器重启时 SYN 一直重传）就按失败算，关掉连接重新 `connect()`。固定间隔 10 秒（`RECONNECT_WATCHDOG_MS`），不递增：几秒内的短暂抖动 `EventSource` 自己就能恢复，轮到 watchdog 出手的多半是持续半分钟到十几分钟的真断网，网络恢复后多快连上只取决于这个间隔；断网时请求到不了服务器，重试几乎没有开销，没必要逐步放慢。系统级断网时 Firefox 不会触发 `online`，恢复只能靠它，最多 10 秒变绿
- **`online` 事件**：常驻后台页有 `window`，监听 `online`，系统报告网络恢复时立即重连，不干等 watchdog。已经失败、在等重试的连接才重连；本插件刚发起、还没结果的（`attempting`）不打断，它卡住的话由 watchdog 兜底。典型场景是路由器重启后 Firefox 比网络先起来，首连失败

- **心跳超时**：连接建立后网络被切断（拔网线、路由器断电），TCP 往往要好几分钟才判定超时，这期间 `EventSource` 不报错，状态一直是绿的，但实际已经收不到消息；Firefox 默认也不会因为网卡断开就触发 `offline`（实测停用有线和 Wi-Fi 后既不报错也不触发事件）。ntfy 默认每 45 秒发一个 `keepalive` 帧（ntfy.sh 实测；私服的 `keepalive-interval` 默认也是 45 秒，改大到 90 秒以上会被误判断线；具名事件，要用 `addEventListener("keepalive")` 才收得到，`onmessage` 收不到），超过 `HEARTBEAT_TIMEOUT_MS`（90 秒，即两个心跳周期）一帧都没收到，就认定连接已死，主动重连
- **补收断线期间的消息**：插件自己重连时会新建 `EventSource`，不像它的自动重连那样带 `Last-Event-ID`，断线期间的消息会丢。所以记下最后一次收到帧的服务器时间（帧里的 `time` 字段，用服务器时间避免本机时钟偏差），重连 URL 带上 `?since=<time - 1>`。实测 `since=<时间戳>` 是严格大于，同一秒的消息会漏，所以退 1 秒，多补出来的重复消息由去重逻辑挡掉。只在本次运行内、订阅列表没变时才补收：浏览器重启后不补（避免一次弹出大量旧通知），换了订阅也不补

以上都是**每个服务器各自一套**（`ServerConnection` 类），一台服务器断线不影响其它服务器的连接。每次 `connect()` 领一个递增序号（`generation`），旧 `EventSource` 的回调、旧心跳计时器发现序号不是最新就直接忽略，避免并发开出两条 SSE 连接导致重复收消息。`syncConnections()` 读存储是异步的，同样用序号（`syncGeneration`）丢弃过期的调用。

**按服务器合并连接**

同一服务器的频道用逗号拼接成一个 URL：`https://ntfy.sh/topic1,topic2/sse`，每个服务器只维护一条 SSE 连接（`connections`：服务器地址 → `ServerConnection`）。合并的副作用：只要有一个频道名不合法（ntfy 规定字母、数字、`_`、`-`，最长 64 个字符，超长直接 404），整条连接都会失败。所以 `TOPIC_RE` 和服务端规则保持一致，订阅时拦截；`syncConnections()` 也会跳过存储里不合法的频道（旧版本没校验长度），不让它拖垮同服务器的其他频道。`storage.onChanged` 监听到 `topics` 或 `serverAuth` 变化就调 `syncConnections()`：订阅里不再出现的服务器断开，新服务器连上，频道或凭据变了的服务器重连，没变的不动（不打断它正在进行的连接，补收位置也保留）。

弹窗标题栏的状态灯（`status`）是所有连接的汇总：全部服务器都失败才红；只有部分失败时也是红，但闪烁（`partial`，亮灭硬切换，2 秒一个来回，系统开了"减少动态效果"时不闪）——10px 的圆点上红橙和红分不清，所以不换颜色，只靠闪烁区分；没有失败、有一条在连就黄，全部连上才绿。出错的连接重试时（watchdog、心跳超时、网络恢复）状态保持 error，真连上才变，免得每次重试状态灯都红→黄→红跳一下。每台服务器各自的状态另存在 `serverStatus`：状态灯的悬停提示逐台列出（ntfy.sh 排第一，标"公共服务器"；私服按订阅先后，和"服务器登录"列表顺序一致）。这个提示是自绘的（`position: fixed` 的浮层，鼠标移入 0.3 秒后显示，状态变化时实时刷新），不用原生 `title`：实测订阅第一个频道后立刻指向状态灯，状态和弹窗高度都在变，Firefox 的原生提示等很久都不出来，设置页"服务器登录"区每台私服前的小圆点也用它。订阅列表里的频道不单独显示状态：同一服务器的频道共用一条连接，状态必然相同。

界面上：私服频道的标签用主题绿（ntfy.sh 的是蓝色），设置页订阅列表里服务器名以小字显示在频道名下方。"服务器登录"区只在订阅了私服时出现，平时收起（标题样式和其它分区一致，右侧箭头表示可展开，不做成链接样式，免得被当成跳转），点开才显示；登录方式里保留"不登录"，给 `auth-default-access` 开放匿名读的私服用；刚订阅一个还没设置登录的私服时自动展开；打开弹窗时有私服连接失败也默认展开（失败多半是登录信息不对，展开后能直接看到"连接失败，请检查登录信息"的提示），只在打开时判断一次，之后不随状态自动开合。

**自建服务器**

- **订阅标识**：`topics` 和消息记录的 `topic` 字段里，ntfy.sh 的频道只存频道名（和旧版本数据、旧备份兼容），其它服务器存完整地址 `https://host[:端口][/路径前缀]/频道名`。`shared.js` 的 `parseSubscription()` 按最后一个 `/` 拆成服务器和频道名，`makeSubscription()` 反过来拼，`normalizeServer()` 统一服务器写法（只认 http/https，去掉末尾斜杠，`http://ntfy.sh` 归到默认服务器）。订阅输入框直接粘贴频道链接即可，没写协议按 https。链接末尾的接口路径（`/json`、`/sse` 等，从文档或 curl 命令复制来的常见写法）先去掉；ntfy.sh（含 `www.ntfy.sh`）的链接取第一段作频道名，其它服务器取最后一段、前面的算路径前缀；没写协议且主机名不含点的（如误输入的 `foo/bar`）判为无效链接，局域网主机名要写全 `http://`
- **登录**：`EventSource` 没法加请求头，用 ntfy 的 `?auth=` 查询参数：值是完整 `Authorization` 头（`Basic base64(用户名:密码)` 或 `Bearer tk_…`）再做一次 base64url 编码、去掉补位 `=`（服务端用 RawURLEncoding 解码，普通 base64 里的 `+` `/` 会解不出来）。设置页每台私服平时只占一行摘要：状态点、域名（过长时末尾渐隐截断，完整地址见悬停提示）、右侧当前登录方式（用户名 / 访问令牌 / 不登录）。摘要本身就是修改入口（铅笔图标 + 悬停底色，不另放修改按钮），点开进入编辑：域名右侧下拉框选登录方式，下面是输入框和"登录/取消"按钮。打字不保存，点登录或回车才写入存储并触发重连——以前失焦即保存时，填完用户名切到密码框就会先拿空密码连一次。刚订阅、还没设置过登录的私服直接进入编辑状态。连接失败时摘要下方提示"请检查登录信息"（拿不到状态码，只能笼统提示）。登录方式明确选：不登录 / 用户名和密码 / 访问令牌，不靠输入内容猜格式。凭据以对象明文存在 `serverAuth`（`{type:"basic",username,password}` 或 `{type:"token",token}`，统一经 `shared.js` 的 `normalizeCredential()` 校验），只有本机能读；URL 里的 `auth` 参数会出现在服务器访问日志里，这是 ntfy 这个机制本身的代价
- **退订清理**：退订时这个频道收到过的消息一起删掉（和删订阅在同一次 `storage.local.set` 里）。旧版本退订时不删消息，后台启动时（`dropUnsubscribedMessages()`，在连上服务器之前，不会和新消息的写入互相覆盖）把不属于任何订阅的消息清一遍。某台服务器的最后一个频道被退订时，连同它的登录凭据一起删掉，不把明文密码留在存储和以后的备份里
- **不需要额外的 host 权限**：manifest 只声明了 `https://ntfy.sh/*`。私服的 SSE 请求是普通跨域请求，`EventSource` 不带自定义头，不触发预检；ntfy 默认对所有响应（包括 401/403）返回 `Access-Control-Allow-Origin: *`，所以不用 `permissions.request()` 动态申请权限（那个在弹窗里调用时 Firefox 会先把弹窗关掉，体验很差）。前提是反向代理不要吞掉这个头
- **认证失败**：401/403 时 `EventSource` 会直接放弃重连，进入 error，由 watchdog 每 10 秒重试；`EventSource` 拿不到状态码，界面上只能显示红点，没法区分"密码错"和"连不上"

**帧格式**

ntfy 的 SSE 帧分三种：`open`（连接建立）、`keepalive`（心跳）、`message`（实际消息），三种都通过 SSE 的 `data:` 字段传 JSON，但 `open`/`keepalive` 帧带有具名的 SSE `event:` 字段（比如 `event: open`），只有真正的消息帧是**未命名事件**（没有 `event:` 行），这正好被 `EventSource.onmessage`（只捕获默认/未命名事件）自动过滤掉了前两种，不需要额外判断——不过 `handleFrame()` 里仍然显式检查了 `data.event !== "message"` 作为双重保险。

**去重**

断线重连等情况下 SSE 有极小概率重复推送同一条消息（比如 `Last-Event-ID` 机制在网络抖动时的边界情况）。`background.js` 维护一个内存中的 `Set`（`seenMessageIds`，上限是历史条数上限的 2 倍、现在 1000 条，超出后 FIFO 淘汰；比历史上限多记，是因为用户删掉、清除的消息不在列表里了，补发时只能靠它挡），以消息 `id` 做去重，挡在 `showNotification`/`maybePlayDing`/`recordMessage` 三个副作用之前，保证同一条消息不会被重复处理。

**init 只触发一次**

早期版本里 `init()` 同时被 `onStartup`、`onInstalled` 监听器和顶层直接调用触发，三处都会执行——对于常驻后台页，脚本被加载这件事本身就等于扩展启动，三处触发会导致并发调用 `connect()`，产生两条并存的 SSE 连接（因为 `connect()` 内部先读 `topics` 是异步操作，两次调用有几率交错执行，导致后一次的 `es = new EventSource(...)` 覆盖前一次的引用但没有真正关闭前一条连接）。现在只保留顶层的 `init()` 调用。

## 消息处理管线

```
EventSource.onmessage
  → handleFrame(topic, raw)
    → JSON.parse + event 类型过滤
    → isDuplicate(id) 去重
    → recordMessage()      写入 storage.local.messages，按 historyLimit 裁剪，记入未读（unreadIds），更新角标；
                           频道已退订、或列表里已有同 id 的消息时不写，返回 false
    → 写入成功才：
        showNotification()   系统桌面通知，读 systemNotifyEnabled 开关
        maybePlayDing()      Web Audio 现场合成提示音，读 muteThreshold 阈值
```

先写入、写成了再通知和响铃：
- **退订残留**：退订后旧连接要等 `syncConnections()` 读完存储才关，这段空档里到达的消息如果照写，会落在退订清理之后，变成没有频道可选的孤儿消息。
- **补发的老消息**：`isDuplicate` 记的 id 有上限，挤出去之后重连时 `since=` 补发的同一条消息会再来一次；已经在列表里的不重复写，也不会把已读的重新算成未读、再弹一次通知。

通知和提示音因此要等写入队列轮到这条消息，多几毫秒，感觉不到。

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
| `unreadIds` | `string[]` | 未读消息的 id，最新的在前；工具栏角标显示它的条数。只由后台写，见"未读与已读"。旧版本存的是未读条数 `unreadCount`，后台启动时换算成最前面那几条消息的 id 后删掉 |
| `systemNotifyEnabled` | `boolean` | 系统通知开关，默认 `true` |
| `muteThreshold` | `string` | 提示音范围，优先级 ≤ N 的消息不响，默认 `"1"` |
| `historyLimit` | `number` | 消息历史保留条数（所有频道合计），默认 `20`，范围 1~500。上限原本是 100，为消息看板放宽：网页里能看得下更多历史，一个频道刷屏时其它频道的消息也不至于很快被挤掉 |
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
- "清除全部"要确认（筛选到某个频道时的"清除此频道"不用，和看板的规则一致）。Firefox 的工具栏弹窗里 `confirm()` 会被拦下来弹不出，所以就地确认：第一次点，按钮变成红色的"确认清除 N 条"，左边出现"取消"；再点一次才清，点取消或 5 秒不动就恢复原样；列表一变（来了新消息、换了筛选）待确认状态也作废，条数已经不对了
- 复制文本按钮先尝试 `navigator.clipboard.writeText()`，失败了再退回 `document.execCommand("copy")` 的 textarea 方案——弹窗这种非常规焦点场景下 `navigator.clipboard` 有时会因为"文档未获得焦点"失败

**拖动排序**：订阅顺序就是 `topics` 数组的顺序，弹窗的订阅列表、频道标签和看板左栏都按它排，三处都能拖：
- 设置页订阅列表只能从左侧手柄拖（频道名是链接、"取消订阅"是按钮，整行可拖容易误操作）；频道标签和看板左栏的频道项整个可拖，"全部频道"不参与。
- 用 pointer 事件自己实现（`ui-common.js` 的 `makeSortable`），不用 HTML5 拖放：后者的拖动影像和放下判定由浏览器决定，按钮、标签表现不一。按下后移动超过 4 像素才算拖动，不影响普通点击；拖动时复制一份浮起来跟着鼠标走（`.drag-ghost`，阴影加略微放大），原位置的元素变淡留作占位、随鼠标在列表里挪动。浮起的副本放在同一个容器里（`position: fixed` 不占位），依赖父级选择器的样式（`#topic-list li`、紧凑模式的标签宽度）照样生效。松手后紧跟着的那次 click 被吞掉，免得松手就切换了筛选或选中。鼠标移到哪一项上，被拖的就占它的位置（原来在它后面就放到它前面，反之放到后面）；早先按目标的左右半区判定，从下一行拖到上一行某个标签的右半边时会落到它后面一格，不符合直觉。换位后鼠标停在原目标上（行高不一时会这样）不再动，免得来回跳。
- 松手后按新顺序重写 `topics`（`saveTopicOrder` 读当前存储再排，拖动期间新订阅的频道不会丢），各处监听存储变化重绘。看板拖动中新消息到达也要重绘左栏（未读数），弹窗拖动中别处改了顺序（看板排序、恢复备份）也要重绘，都推迟到松手后，否则正在拖的元素会被换掉、列表里多出一行。
- 后台建连接时把同一服务器的频道按名字排序再比较，只改顺序不会触发重连。

## 消息看板

弹窗标题栏设置按钮左边的外跳图标，在标签页里打开 `board.html`，用整页显示消息，适合订阅了很多频道、或者想把消息一直挂在副屏上看的情况。订阅、登录等设置仍然只在弹窗里做，看板只负责看。

- **布局**：左栏频道列表（"全部频道" + 订阅的频道，按订阅顺序，可拖动调整，见"弹窗界面"一节的拖动排序；私服频道名下方小字标服务器，和弹窗一致），右栏是选中频道的消息流（选"全部频道"时卡片上显示频道名，选具体频道时不重复显示）。消息流顶部有搜索框，按标题、正文、标签过滤（不区分大小写；不搜频道名，频道在左栏选，搜频道名会把整个频道的消息都搜出来），切换频道时保留。普通点击单选；⌘ 点击（Windows/Linux 上 Ctrl 点击，两个键都认，Mac 上 Ctrl 点击是右键菜单）把频道加入或移出选择，可以同时看几个频道，标题栏显示"alerts · home"和"2 个频道"，清除按钮变成"清除所选频道"；左栏底部有一行提示告诉用户这个操作（弹窗不支持多选，只有看板有）。选择只存在页面内存里，刷新回到"全部频道"；选中的频道在弹窗里被退订时从选择里去掉
- **为什么不是分栏**：最早做过每个频道一栏的看板（kanban）布局，频道一多就要横向滚动、每栏又窄，空栏占掉大半屏幕。那种布局适合少数几列、卡片在列之间流转的场景（工单状态），不适合一堆互相独立的频道
- **连接失败提示**：频道所在的服务器连接失败（`serverStatus` 为 `error`）时，左栏这个频道右侧显示一个红点，悬停提示"连接失败"（私服是"连接失败，请检查登录信息"，和弹窗设置页一致）。同一服务器的频道共用一条连接，会一起变红。正常连接时不显示，免得满列表绿点；整体状态仍看标题栏的状态灯
- **数据流**：和弹窗一样读 `storage.local`、监听 `storage.onChanged` 实时刷新；只有读过了哪些消息要发 `markRead` 给后台（见"未读与已读"），其它都不跟后台互发消息。消息变化时整体重建列表，消息流的滚动位置保留；切换频道、改搜索词时回到顶部
- **不重复开标签页**：弹窗里点按钮时先用 `browser.extension.getViews({ type: "tab" })` 找已经打开的看板，找到就调用它的 `window.focusBoard()`，由看板页自己 `tabs.getCurrent()` + `tabs.update({active})` + `windows.update({focused})` 切到前台。这样不需要 `tabs` 权限（按 URL 查标签页要这个权限）。函数在看板页的上下文里执行，弹窗随即关闭也不影响它跑完
- **前台 / 后台判断**：用 `document.visibilityState`。切到别的标签页或窗口最小化时变成 `hidden`，这期间不会有任何消息被算作读过（看板在后台标签页时 `IntersectionObserver` 照样会报告"可见"，所以要单独判断）；切回来（`visibilitychange`）再把已经露在屏幕上的结算掉。窗口没有焦点但看板页仍然可见（比如挂在副屏上）也算在看
- **未读**：和弹窗、工具栏角标是同一份 `unreadIds`，规则见下面"未读与已读"一节。看板左栏每个频道和"全部频道"旁的红色数字是各自的未读条数，标签页标题（`(3) ntfy 叮`）显示总数。只有真正滚进消息流可视区域的才算读过：没选中的频道、搜索过滤掉的、还在下面没滚到的都不算
- **消息卡片**：和弹窗共用 `ui-common.js` 的 `renderMessageItem()`，功能一致（优先级、图标、emoji 标签、链接、附件、操作按钮、点击跳转、单条删除）。字号、间距在 `board.css` 里放大，删除按钮只在鼠标悬停时显示，免得满屏的 ×。只选了一个频道时不显示频道名，如果消息也没有优先级图标、自定义图标，顶部那行左边就什么都没有，只剩右边的时间，看上去像多了一个空行；只在这种情况下把标题（没有标题就是正文）挪进顶部那行，和时间排成一行（`.msg-top-inline`），时间对齐第一行文字。有优先级等图标时顶部那行照旧单独一行
- **清除**：按钮文字随范围变（清除此频道 / 清除所选频道 / 清除全部 / 清除搜索结果），搜索中只清搜到的那些（被过滤掉、没看到的不动）。确认规则和弹窗一致：一次只清一个频道的不确认，范围一眼就清楚，也最常用；跨频道的（清除全部、清除所选频道、清除搜索结果）都 `confirm()` 确认，写明条数。删除都交给后台执行，见"未读与已读"。按钮的几种文字长短不一，直接换文字会让按钮变宽变窄、左边的搜索框跟着跳，所以几种文字叠放在同一个网格格子里只显示当前那种，按钮宽度固定为最长的那种。删除都交给后台执行，见"未读与已读"
- **搜索框**：有关键词时右侧出现 × 按钮，点它清掉关键词、焦点留在搜索框；Esc 也能清。用 `type="text"` 而不是 `search`：Firefox 不给 search 输入框画清除按钮，各浏览器样式也不一致，统一自己画

## 未读与已读

未读按条记录在 `unreadIds`，工具栏角标显示条数。原则是消息**真正出现过**才算读过：

- **怎么算出现过**：弹窗和看板共用 `ui-common.js` 的 `createReadTracker()`，用 `IntersectionObserver` 观察消息列表的滚动容器，条目露出足够多（短的整条可见，长的至少露出 40px）就算读过。弹窗里被频道筛选掉的、设置页挡住的、列表下面没滚到的都不算；看板的规则见"消息看板"一节
- **高亮**：未读条目底色高亮（`.msg-item.fresh`，在 `common.css`），读过后再保留 4 秒淡出，方便看出刚才哪些是新的
- **`messages` 和 `unreadIds` 都只由后台写**：新消息写入、标记已读、删除/清除、退订后的清理、历史条数调小后的截断，都要读改写这两个字段。页面直接读改写的话会和新消息的写入互相覆盖（新消息丢失，或刚删的又冒回来），所以：
  - 读过：`runtime.sendMessage({ type: "markRead", ids })`
  - 删除和清除（单条删除、清除频道、清除全部、看板的清除所选/搜索结果）：`ui-common.js` 的 `deleteMessages()` 发 `{ type: "deleteMessages", ids | topics | all }`
  - 退订：弹窗只改 `topics`，后台监听到 `topics` 变化后删掉已退订频道的消息（`dropUnsubscribedMessages()`，启动时也清一遍旧版本留下的）
  - 历史条数：弹窗设置页、恢复备份只写 `historyLimit`，后台监听到变化后截掉超出的（`applyHistoryLimit()`）
  - 这些操作在后台都排在 `serial()` 这一条队列里依次执行，每次执行时重新读当前的消息列表；`unreadIds` 在后台内存里有一份权威副本。消息和未读总在同一次 `storage.local.set` 里写，页面收到的 `onChanged` 两者是一致的
  - 早先有一版"删消息后清理未读"是拿 `onChanged` 里的消息快照去对照，排队期间又写入的新消息会被误删出未读（实测连续来几条消息时就会发生），所以一律执行时再读
- **立即发送**：读过就立刻发 `markRead`，不攒批。弹窗随时会被关掉，页面卸载时再发的消息不一定送得到
- **吸顶遮挡**：看板消息流的标题栏是 `position: sticky`，条目滚到它后面时仍然完整处在滚动容器里，可见比例不变，`IntersectionObserver` 不会再通知，在回调里扣高度是扣不到的。所以用负的 `rootMargin` 把标题栏挡住的高度从观察区域顶部扣掉（`topInset`）。吸顶的参照是滚动容器的内容区，标题栏 `top` 是负的内边距，吸顶时正好贴着容器顶边，挡住的高度 = 自身高度 + `top` + 容器上内边距；窗口尺寸变化、消息流重建（切换频道时标题栏会多出或少掉一行服务器名）时重算，变了就重建观察器
- **已读条目也观察**：每个渲染出的条目都挂到观察器上，不只是当时未读的，之后它变成未读（比如别处的未读记录晚一步同步过来）也能知道露没露出来。只有读过几条（`unreadIds` 变了、`messages` 没变）时看板不重建消息流，只刷新左栏数字、标题和高亮，否则正在拖选的文字、按钮上"已复制"之类的提示会被清掉
- **早先的做法**：打开弹窗就把未读数整个清零，哪怕新消息在列表下面根本没露出来；加了看板后又出现过看板左栏还标着未读、工具栏角标却已被清零的情况。改成按条记录、真正出现过才算读过，两处的未读就是同一份

## 备份与恢复

设置页底部"备份与恢复…"在新标签页打开 `backup.html`。不放在弹窗里做，是因为 Firefox 弹窗一打开文件选择框就会关闭，`<input type="file">` 选好的文件收不到。

- **导出**：把 `topics`、`systemNotifyEnabled`、`muteThreshold`、`historyLimit`、`messageListHeight`、`serverAuth` 写成 JSON，用 Blob + `<a download>` 下载，文件名 `ntfy-ding-backup-YYYYMMDD-HHMM.json`。不需要 `downloads` 权限。**不含消息记录**：消息本来就是临时的，ntfy.sh 也只缓存 12 小时
- **格式**：`{ app: "receive-from-ntfy", version: 1, exportedAt, data: {...} }`。字段有不兼容变化时 `BACKUP_VERSION` 加一；恢复时遇到比自己新的版本直接拒绝，避免旧插件误读
- **恢复**：频道**追加**到当前订阅（已有的保留、不重复），设置被备份里的值覆盖。选追加而不是替换：恢复时不会误删现有订阅，在新设备上恢复时效果和替换一样。备份文件可能被手动改过，每项都单独校验（订阅标识走 `canonicalSubscription()`，数值走 `clamp*`，`muteThreshold` 必须在合法值里），不合法的跳过。`historyLimit` 变小时多出的消息由后台截掉（监听 `historyLimit` 变化），和设置页行为一致。`serverAuth` 按服务器合并：备份里有的覆盖当前的，备份里没有的服务器保留。写入 `topics` 会触发后台 `storage.onChanged` 自动重连

## 多语言（i18n）

`_locales/{en,zh_CN,zh_TW}/messages.json` 是标准 WebExtension i18n 格式。`manifest.json` 里 `default_locale` 设为 `en`，Firefox 会根据浏览器界面语言自动匹配最合适的语言包，没有精确匹配就退回 `default_locale`。

**注意**：改了 Firefox 的界面语言后，插件不会立刻跟着变——需要重新载入插件（开发模式）或重启 Firefox（正式安装），因为语言协商是在插件/扩展上下文加载那一刻确定的，不会热更新。Firefox 自己的菜单文字是用 Fluent 实时热切换的，跟 WebExtension 的 `browser.i18n` 是两套不同的机制。

**HTML 里怎么应用翻译**：WebExtension 的 `__MSG_x__` 占位符替换只在 `manifest.json` 里生效，普通 HTML 文件里的文字不会被自动替换。`popup.html`、`board.html` 里需要翻译的元素上打了 `data-i18n`（文字内容）/ `data-i18n-placeholder`（输入框提示）/ `data-i18n-title`（title 属性）自定义属性，`shared.js` 里的 `applyI18n()` 函数在脚本加载时遍历这些属性，用 `browser.i18n.getMessage()` 把对应文案填进去。JS 里动态生成的文案（错误提示、按钮反馈文字等）直接调用 `browser.i18n.getMessage()`，没有走 DOM 属性这套机制。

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

这份短码表（`emoji-map.js`，1913 个词条）是用一次性 Python 脚本从 [github/gemoji](https://github.com/github/gemoji) 的 `emoji.json` 生成的：遍历每个 emoji 条目的所有 `aliases`，把每个别名映射到对应的 emoji 字符，取第一个出现的映射（无重复冲突）。生成后就是一份静态数据，`popup.html` 和 `board.html` 用单独的 `<script src="emoji-map.js">` 加载（只在弹窗或看板打开时才解析，后台页不加载这个文件）。

标签渲染逻辑（`ui-common.js` 的 `renderMessageItem()`）：命中短码表的 emoji 拼成前缀——如果消息有标题，拼在标题前面；没有标题就直接拼在正文前面（不单独起一行），这是照着 ntfy 官方客户端的实际行为对齐的。没命中的标签原样显示成灰色小圆角文字标签。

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
