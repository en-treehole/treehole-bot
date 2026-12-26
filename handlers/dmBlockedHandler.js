const admin = require('firebase-admin');
const { EmbedBuilder } = require('discord.js');
const { ROLES, LIMITS } = require('../config/constants');
const { sanitizeData } = require('../utils/firestoreHelper');

// 固定「已驗證」身分組 ID、關閉私訊每週彙整頻道 ID
const VERIFIED_ROLE_ID = '1575876351154462750';
const DM_BLOCKED_REPORT_CHANNEL_ID = '1586268452321103882';

// 每週彙整排程設定（台灣時間 UTC+8）：0=日、1=一、2=二、3=三、4=四、5=五、6=六
const WEEKLY_REPORT_DAY_OF_WEEK = 2; // 星期二
const WEEKLY_REPORT_HOUR = 8;        // 08:00（若要改為晚上 8 點，改為 20 即可）
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

const COLLECTION_NAME = 'dm_blocked_users';
const CONFIG_DOC_ID = 'dm_blocked_report';

/**
 * 檢查成員是否持有「已驗證」身分組
 */
function hasVerifiedRole(member) {
  if (!member || !member.roles) return false;
  if (member.roles.cache.has(VERIFIED_ROLE_ID)) return true;
  if (ROLES.registered && member.roles.cache.has(ROLES.registered)) return true;
  return false;
}

/**
 * 取得記憶體內的關閉私訊快取 Set（避免每次正常私訊都多耗一次 Firestore 刪除操作）
 */
function getBlockedCacheSet(client) {
  if (!client._dmBlockedIds) {
    client._dmBlockedIds = new Set();
  }
  return client._dmBlockedIds;
}

/**
 * 從 Firestore 載入目前關閉私訊的成員 ID 至記憶體快取
 */
async function loadBlockedCache(client) {
  if (!client?.db) return;
  try {
    const snap = await client.db.collection(COLLECTION_NAME).select().get();
    const cacheSet = getBlockedCacheSet(client);
    cacheSet.clear();
    snap.forEach(doc => cacheSet.add(doc.id));
    client._dmBlockedCacheLoaded = true;
    console.log(`📋 [私訊狀態快取] 已載入 ${cacheSet.size} 筆關閉私訊紀錄。`);
  } catch (err) {
    console.warn(`⚠️ [私訊狀態快取] 載入失敗：${err.message}`);
  }
}

/**
 * 紀錄一次私訊失敗（錯誤碼 50007）
 * 注意：不直接傳入 FieldValue 進 sanitizeData，避免影響 increment / serverTimestamp
 */
async function recordDmBlocked(client, target, source = '系統通知') {
  if (!client?.db || !target?.id) return;

  const userId = String(target.id);
  const userTag = String(target.user?.tag || target.tag || '未知帳號');
  const displayName = String(target.displayName || target.user?.globalName || target.globalName || userTag);
  const nowMs = Date.now();

  const docData = {
    userId,
    userTag,
    displayName,
    failCount: admin.firestore.FieldValue.increment(1),
    lastFailAtMs: nowMs,
    lastSource: String(source || '系統通知'),
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  };

  if (target.roles?.cache) {
    docData.isVerifiedAtFail = hasVerifiedRole(target);
  }

  try {
    await client.db.collection(COLLECTION_NAME).doc(userId).set(docData, { merge: true });
    getBlockedCacheSet(client).add(userId);
  } catch (err) {
    console.warn(`⚠️ [私訊紀錄] 寫入 dm_blocked_users 失敗 (${userId})：${err.message}`);
  }
}

/**
 * 私訊成功送達時，若對方先前在關閉私訊名單內則自動移除
 */
async function clearDmBlocked(client, userId, options = {}) {
  if (!client?.db || !userId) return;
  const uid = String(userId);
  const cacheSet = getBlockedCacheSet(client);

  if (!options.force) {
    if (!client._dmBlockedCacheLoaded) {
      await loadBlockedCache(client);
    }
    if (!cacheSet.has(uid)) return;
  }

  try {
    await client.db.collection(COLLECTION_NAME).doc(uid).delete();
    cacheSet.delete(uid);
  } catch (err) {
    console.warn(`⚠️ [私訊紀錄] 清除 dm_blocked_users 失敗 (${uid})：${err.message}`);
  }
}

/**
 * 取得目前台灣時間（UTC+8）資訊
 */
function getTaipeiTimeInfo(nowMs = Date.now()) {
  const taipeiDate = new Date(nowMs + TAIPEI_OFFSET_MS);
  const year = taipeiDate.getUTCFullYear();
  const month = String(taipeiDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(taipeiDate.getUTCDate()).padStart(2, '0');
  return {
    dateStr: `${year}-${month}-${day}`,
    dayOfWeek: taipeiDate.getUTCDay(),
    hour: taipeiDate.getUTCHours()
  };
}

/**
 * 計算距離下一次指定星期與時間（台灣時間）還有多少毫秒
 */
function getMsUntilNextWeeklySchedule(targetDay, targetHour, nowMs = Date.now()) {
  const taipeiNow = new Date(nowMs + TAIPEI_OFFSET_MS);
  const currentDay = taipeiNow.getUTCDay();
  const daysUntil = (targetDay - currentDay + 7) % 7;

  let candidateMs = Date.UTC(
    taipeiNow.getUTCFullYear(),
    taipeiNow.getUTCMonth(),
    taipeiNow.getUTCDate() + daysUntil,
    targetHour, 0, 5, 0
  ) - TAIPEI_OFFSET_MS;

  if (candidateMs <= nowMs) {
    candidateMs += 7 * 24 * 60 * 60 * 1000;
  }

  return Math.max(1000, candidateMs - nowMs);
}

/**
 * 執行每週「關閉機器人私訊清單」彙整並發送至指定管理員頻道
 */
async function runWeeklyDmBlockedReport(client) {
  const nowMs = Date.now();
  const { dateStr: todayStr } = getTaipeiTimeInfo(nowMs);
  const configRef = client.db.collection('system_config').doc(CONFIG_DOC_ID);
  const configSnap = await configRef.get().catch(() => null);

  if (configSnap?.exists && configSnap.data()?.lastReportDate === todayStr) {
    console.log(`ℹ️ [每週私訊彙整] 今日 (${todayStr}) 已發送過彙整，略過重複執行。`);
    return;
  }

  const guild = client.guilds.cache.get(process.env.GUILD_ID)
    || await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);

  if (!guild) {
    console.error('❌ [每週私訊彙整] 找不到目標伺服器，略過本次彙整。');
    return;
  }

  const reportChannel = guild.channels.cache.get(DM_BLOCKED_REPORT_CHANNEL_ID)
    || await guild.channels.fetch(DM_BLOCKED_REPORT_CHANNEL_ID).catch(() => null);

  if (!reportChannel || !reportChannel.isTextBased()) {
    console.warn(`⚠️ [每週私訊彙整] 找不到彙整頻道 (${DM_BLOCKED_REPORT_CHANNEL_ID}) 或無發訊權限。`);
    return;
  }

  // 拉取最新伺服器成員以核對是否仍留在伺服器及即時「已驗證」狀態
  let fullFetchOk = true;
  await guild.members.fetch({ force: true }).catch(err => {
    fullFetchOk = false;
    console.warn(`⚠️ [每週私訊彙整] 拉取成員清單警告：${err.message}`);
  });

  const colRef = client.db.collection(COLLECTION_NAME);
  const snap = await colRef.get();
  const cacheSet = getBlockedCacheSet(client);
  const reportItems = [];
  let cleanedCount = 0;

  for (const doc of snap.docs) {
    const data = doc.data() || {};
    const userId = doc.id;
    const member = guild.members.cache.get(userId);

    // 若全體名單拉取成功且已找不到人（已離開或被踢出），自動清掉過期紀錄
    if (!member && fullFetchOk) {
      await colRef.doc(userId).delete().catch(() => {});
      cacheSet.delete(userId);
      cleanedCount++;
      continue;
    }

    if (member?.user?.bot) {
      await colRef.doc(userId).delete().catch(() => {});
      cacheSet.delete(userId);
      cleanedCount++;
      continue;
    }

    const verified = member
      ? hasVerifiedRole(member)
      : (typeof data.isVerifiedAtFail === 'boolean' ? data.isVerifiedAtFail : null);

    reportItems.push({
      id: userId,
      tag: member?.user?.tag || data.userTag || '未知帳號',
      verified,
      failCount: Number(data.failCount) || 1,
      lastFailAtMs: Number(data.lastFailAtMs) || nowMs,
      lastSource: data.lastSource || '系統通知'
    });
  }

  // 未驗證優先排列，其次依失敗次數與最近失敗時間排序
  reportItems.sort((a, b) => {
    const vA = a.verified === false ? 0 : (a.verified === true ? 1 : 2);
    const vB = b.verified === false ? 0 : (b.verified === true ? 1 : 2);
    if (vA !== vB) return vA - vB;
    if (b.failCount !== a.failCount) return b.failCount - a.failCount;
    return b.lastFailAtMs - a.lastFailAtMs;
  });

  const hourLabel = String(WEEKLY_REPORT_HOUR).padStart(2, '0');
  let embed;

  if (reportItems.length === 0) {
    embed = new EmbedBuilder()
      .setColor(0x58D68D)
      .setTitle('🔕 【每週彙整】關閉機器人私訊清單'.substring(0, LIMITS.TITLE_MAX || 256))
      .setDescription('目前資料庫中**沒有**無法接收機器人私訊（錯誤碼 `50007`）的成員紀錄。')
      .setFooter({ text: `大夥的樹洞｜每週二 ${hourLabel}:00 自動彙整` })
      .setTimestamp();
  } else {
    const headerLines = [
      `目前在系統發送通知時，共有 **${reportItems.length}** 位成員無法接收機器人私訊（錯誤碼 \`50007\`）：`,
      ''
    ];

    const memberLines = reportItems.map(item => {
      const verifiedIcon = item.verified === true ? '✅' : (item.verified === false ? '❌' : '❓');
      const timeRel = `<t:${Math.floor(item.lastFailAtMs / 1000)}:R>`;
      return `• <@${item.id}> (\`${item.tag}\`)｜已驗證：${verifiedIcon}｜失敗 **${item.failCount}** 次｜最後觸發：${item.lastSource}（${timeRel}）`;
    });

    const footerTip = [
      '',
      '💡 *本清單不會自動踢出成員；可提醒誤關全域私訊的團員開啟「本伺服器」私人訊息，並透過 `/測試私訊` 自行驗證恢復。*'
    ];

    const fullBody = headerLines.join('\n') + memberLines.join('\n') + '\n' + footerTip.join('\n');
    let bodyText = fullBody;

    if (bodyText.length > 3950) {
      let truncated = headerLines.join('\n');
      let shown = 0;
      for (const line of memberLines) {
        if ((truncated + line + '\n').length > 3750) break;
        truncated += line + '\n';
        shown++;
      }
      bodyText = truncated + `...（名單過長已截斷，目前顯示 ${shown} / ${reportItems.length} 位）\n` + footerTip.join('\n');
    }

    embed = new EmbedBuilder()
      .setColor(0xE67E22)
      .setTitle('🔕 【每週彙整】關閉機器人私訊清單'.substring(0, LIMITS.TITLE_MAX || 256))
      .setDescription(bodyText)
      .setFooter({ text: `大夥的樹洞｜每週二 ${hourLabel}:00 自動彙整` })
      .setTimestamp();
  }

  await reportChannel.send({
    embeds: [embed],
    allowedMentions: { parse: [] }
  });

  await configRef.set(
    sanitizeData({
      lastReportDate: todayStr,
      lastReportAt: admin.firestore.FieldValue.serverTimestamp(),
      lastTotalCount: reportItems.length,
      lastCleanedCount: cleanedCount
    }),
    { merge: true }
  ).catch(() => {});

  console.log(`✅ [每週私訊彙整] ${todayStr} 發送完成｜紀錄人數：${reportItems.length}｜順手清理已離群紀錄：${cleanedCount}`);
}

/**
 * 啟動每週二 08:00（台灣時間）關閉私訊清單自動彙整排程
 */
function startDmBlockedReportScheduler(client) {
  const scheduleNextRun = () => {
    const waitMs = getMsUntilNextWeeklySchedule(WEEKLY_REPORT_DAY_OF_WEEK, WEEKLY_REPORT_HOUR);
    const waitHours = (waitMs / (1000 * 60 * 60)).toFixed(2);
    const hourLabel = String(WEEKLY_REPORT_HOUR).padStart(2, '0');
    console.log(`⏰ [每週私訊彙整] 已啟動每週二 ${hourLabel}:00（台灣時間）排程（距離下次執行約 ${waitHours} 小時）`);

    setTimeout(async () => {
      try {
        await runWeeklyDmBlockedReport(client);
      } catch (err) {
        console.error('❌ [每週私訊彙整] 執行過程發生未預期錯誤：', err);
      } finally {
        scheduleNextRun();
      }
    }, waitMs);
  };

  (async () => {
    await loadBlockedCache(client);

    try {
      const nowMs = Date.now();
      const { dateStr, dayOfWeek, hour } = getTaipeiTimeInfo(nowMs);
      const configSnap = await client.db.collection('system_config').doc(CONFIG_DOC_ID).get().catch(() => null);

      // 若剛好在週二目標小時內重啟且今日尚未發送，則補送一次
      if (
        dayOfWeek === WEEKLY_REPORT_DAY_OF_WEEK &&
        hour === WEEKLY_REPORT_HOUR &&
        configSnap?.data()?.lastReportDate !== dateStr
      ) {
        await runWeeklyDmBlockedReport(client);
      }
    } catch (err) {
      console.error('⚠️ [每週私訊彙整] 初始化檢查警告：', err.message);
    }

    scheduleNextRun();
  })();
}

module.exports = {
  recordDmBlocked,
  clearDmBlocked,
  runWeeklyDmBlockedReport,
  startDmBlockedReportScheduler
};
