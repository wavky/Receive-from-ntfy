// 备份与恢复页：导出订阅频道和设置为 JSON 文件，或从文件恢复。
// 独立标签页而不是放在弹窗里：Firefox 弹窗一打开文件选择框就会关闭，选好的文件收不到

applyI18n();

// 备份文件格式标识与版本。以后字段有不兼容变化时 BACKUP_VERSION 加一，
// 恢复时遇到比自己新的版本就拒绝，避免旧插件误读新格式
const BACKUP_APP_ID = "receive-from-ntfy";
const BACKUP_VERSION = 1;

// 只备份订阅和设置，不备份消息记录（消息本来就是临时的，ntfy.sh 也只缓存 12 小时）
const SETTINGS_DEFAULTS = {
  topics: [],
  systemNotifyEnabled: true,
  muteThreshold: DEFAULT_MUTE_THRESHOLD,
  historyLimit: DEFAULT_HISTORY_LIMIT,
  messageListHeight: DEFAULT_LIST_HEIGHT
};

const exportBtn = document.getElementById("export-btn");
const restoreBtn = document.getElementById("restore-btn");
const restoreFile = document.getElementById("restore-file");
const resultEl = document.getElementById("result");

function showResult(text, ok) {
  resultEl.textContent = text;
  resultEl.className = `result ${ok ? "ok" : "error"}`;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

exportBtn.addEventListener("click", async () => {
  const data = await browser.storage.local.get(SETTINGS_DEFAULTS);
  const backup = {
    app: BACKUP_APP_ID,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    data
  };

  const now = new Date();
  const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}`;
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `ntfy-ding-backup-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 下载开始后才能释放，立刻 revoke 可能导致下载失败
  setTimeout(() => URL.revokeObjectURL(url), 10000);
});

restoreBtn.addEventListener("click", () => {
  restoreFile.value = "";
  restoreFile.click();
});

restoreFile.addEventListener("change", async () => {
  const file = restoreFile.files[0];
  if (!file) return;

  let backup;
  try {
    backup = JSON.parse(await file.text());
  } catch (e) {
    showResult(browser.i18n.getMessage("restoreErrInvalid"), false);
    return;
  }
  if (!backup || backup.app !== BACKUP_APP_ID || typeof backup.data !== "object" || !backup.data) {
    showResult(browser.i18n.getMessage("restoreErrInvalid"), false);
    return;
  }
  if (typeof backup.version !== "number" || backup.version > BACKUP_VERSION) {
    showResult(browser.i18n.getMessage("restoreErrVersion"), false);
    return;
  }

  const { update, addedCount } = await buildRestoreUpdate(backup.data);
  await browser.storage.local.set(update);
  showResult(browser.i18n.getMessage("restoreSuccess", [String(addedCount)]), true);
});

// 逐项校验备份内容：文件可能被手动改过，不合法的值跳过，不让它污染存储
async function buildRestoreUpdate(data) {
  const update = {};

  // 频道：追加到当前订阅，已有的保留、不重复
  const { topics: current } = await browser.storage.local.get({ topics: [] });
  const merged = [...current];
  let addedCount = 0;
  if (Array.isArray(data.topics)) {
    for (const topic of data.topics) {
      if (typeof topic === "string" && TOPIC_RE.test(topic) && !merged.includes(topic)) {
        merged.push(topic);
        addedCount++;
      }
    }
  }
  if (addedCount > 0) update.topics = merged;

  if (typeof data.systemNotifyEnabled === "boolean") {
    update.systemNotifyEnabled = data.systemNotifyEnabled;
  }
  if (MUTE_THRESHOLD_VALUES.includes(data.muteThreshold)) {
    update.muteThreshold = data.muteThreshold;
  }
  if (data.historyLimit !== undefined) {
    const limit = clampHistoryLimit(data.historyLimit);
    update.historyLimit = limit;
    // 和设置页改条数时一样：现有消息超出新上限的部分截掉
    const { messages = [] } = await browser.storage.local.get({ messages: [] });
    if (messages.length > limit) update.messages = messages.slice(0, limit);
  }
  if (data.messageListHeight !== undefined) {
    update.messageListHeight = clampListHeight(data.messageListHeight);
  }

  return { update, addedCount };
}
