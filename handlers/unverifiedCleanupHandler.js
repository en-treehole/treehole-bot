const admin = require('firebase-admin');
const { EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const { ROLES, LIMITS } = require('../config/constants');
const { sanitizeData } = require('../utils/firestoreHelper');
const { safeSendDM, sleep } = require('../utils/discordHelper');

// 固定「已驗證」身分組 ID、驗證頻道、管理員預警頻道與重新加入邀請連結
const VERIFIED_ROLE_ID = '1575876351154462750';
const VERIFY_CHANNEL_ID = '1575875890519351546';
const ADMIN_ALERT_CHANNEL_ID = '1582610362367344760';
const REJOIN_INVITE_URL = 'https://discord.gg/ABUmsKcnPu';

// 時間門檻設定（毫秒）
const DAY_6_THRESHOLD_MS = 5.5 * 24 * 60 * 60 * 1000; // 滿 5.5 天後於最近的凌晨 00:00 發出第 6 天提醒
const DAY_7_AFTER_REMIND_MS = 20 * 60 * 60 * 1000;   // 發出提醒後隔天凌晨 00:00（至少間隔 20 小時）執行移出
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

/**
 * 檢查成員是否持有「已驗證」身分組（雙重確認 1575876351154462750 與 constants 設定）
 */
function hasVerifiedRole(member) {
  if (!member || !member.roles) return false;
  if (member.roles.cache.has(VERIFIED_ROLE_ID)) return true;
  if (ROLES.registered && member.roles.cache.has(ROLES.registered)) return true;
  return false;
}

/**
 * 取得目前台灣時間（UTC+8）的日期字串（YYYY-MM-DD）與小時數（0~23）
 */
function getTaipeiTimeInfo(nowMs = Date.now()) {
  const taipeiDate = new Date(nowMs + TAIPEI_OFFSET_MS);
  const year = taipeiDate.getUTCFullYear();
  const month = String(taipeiDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(taipeiDate.getUTCDate()).padStart(2, '0');
  const hour = taipeiDate.getUTCHours();

  return {
    dateStr: `${year}-${month}-${day}`,
    hour
  };
}

/**
 * 計算距離下一次台灣時間凌晨 00:00:05 還有多少毫秒
 */
function getMsUntilNextTaipeiMidnight(nowMs = Date.now()) {
  const taipeiNow = new Date(nowMs + TAIPEI_OFFSET_MS);
  const nextMidnightTaipeiUtc = Date.UTC(
    taipeiNow.getUTCFullYear(),
    taipeiNow.getUTCMonth(),
    taipeiNow.getUTCDate() + 1,
    0, 0, 5, 0
  );
  return Math.max(1000, nextMidnightTaipeiUtc - TAIPEI_OFFSET_MS - nowMs);
}

/**
 * 發送「🚨 即將踢出預警」名單至管理員頻道 (1582610362367344760)
 */
async function sendAdminWarningReport(guild, warnedList) {
  if (!warnedList || warnedList.length === 0) return;

  const alertChannel = guild.channels.cache.get(ADMIN_ALERT_CHANNEL_ID)
    || await guild.channels.fetch(ADMIN_ALERT_CHANNEL_ID).catch(() => null);

  if (!alertChannel || !alertChannel.isTextBased()) {
    console.warn(`⚠️ [自動整理排程] 找不到管理員預警頻道 (${ADMIN_ALERT_CHANNEL_ID}) 或無發訊權限。`);
    return;
  }

  const memberLines = warnedList.map(item => {
    const joinedRel = item.joinedAtMs ? `<t:${Math.floor(item.joinedAtMs / 1000)}:R>` : '未知';
    const dmStatus = item.dmSent ? '✅ 已送達' : '🔕 關閉私訊（未收到通知）';
    return `• <@${item.id}> (\`${item.tag}\`)｜加入：${joinedRel}｜私訊：${dmStatus}`;
  });

  const headerLines = [
    `以下共 **${warnedList.length}** 位成員加入樹洞已滿 6 天，且尚未取得「已驗證」身分組。`,
    '系統已於今日凌晨 `00:00` 發送第 6 天預警通知；若 **明天凌晨 00:00 前** 仍未完成驗證，系統將自動移出名單：',
    ''
  ];

  // 防護 Embed 描述字數上限（4096 字元），若名單過長自動截斷並標註總數
  let bodyText = headerLines.join('\n') + memberLines.join('\n');
  if (bodyText.length > 3950) {
    bodyText = bodyText.substring(0, 3900) + `\n...（名單過長已截斷，共計 **${warnedList.length}** 位預警人員）`;
  }

  const alertEmbed = new EmbedBuilder()
    .setColor(0xE74C3C)
    .setTitle('🚨 即將踢出預警'.substring(0, LIMITS.TITLE_MAX))
    .setDescription(bodyText)
    .setFooter({ text: '大夥的樹洞｜每日 00:00 自動整理預警' })
    .setTimestamp();

  await alertChannel.send({ embeds: [alertEmbed] }).catch(err => {
    console.error(`❌ [自動整理排程] 發送管理員預警通報失敗：${err.message}`);
  });
}

/**
 * 執行每日凌晨 00:00 未驗證成員巡檢（第 6 天提醒＋管理員預警通報、第 7 天友善請離）
 */
async function runDailyUnverifiedCheck(client) {
  const nowMs = Date.now();
  const { dateStr: todayStr } = getTaipeiTimeInfo(nowMs);

  const guild = client.guilds.cache.get(process.env.GUILD_ID)
    || await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);

  if (!guild) {
    console.error('❌ [自動整理排程] 找不到目標伺服器，略過本次巡檢。');
    return;
  }

  // 1. 讀取或初始化系統基準時間（確保功能上線前已存在的舊成員從啟用當天起算 7 天寬限期）
  const configRef = client.db.collection('system_config').doc('unverified_cleanup');
  const configSnap = await configRef.get();
  let enabledAtMs = nowMs;

  if (!configSnap.exists) {
    await configRef.set(sanitizeData({
      enabledAtMs: nowMs,
      enabledAt: admin.firestore.FieldValue.serverTimestamp(),
      lastRunDate: ''
    }));
  } else {
    const cfg = configSnap.data() || {};
    enabledAtMs = cfg.enabledAtMs || nowMs;
    if (cfg.lastRunDate === todayStr) {
      console.log(`ℹ️ [自動整理排程] 今日 (${todayStr}) 已執行過巡檢，略過重複執行。`);
      return;
    }
  }

  console.log(`🕛 [自動整理排程] 開始執行 ${todayStr} 00:00 未驗證成員巡檢（檢查身分組：${VERIFIED_ROLE_ID}）...`);

  // 2. 強制向 Discord API 拉取最新全體成員清單與 Firestore 追蹤紀錄
  await guild.members.fetch({ force: true }).catch(err => {
    console.warn(`⚠️ [自動整理排程] 拉取成員清單警告：${err.message}`);
  });

  const trackingCol = client.db.collection('unverified_tracking');
  const trackingSnap = await trackingCol.get();
  const trackingMap = new Map();
  trackingSnap.forEach(doc => trackingMap.set(doc.id, doc.data()));

  const verifyChannelUrl = `https://discord.com/channels/${guild.id}/${VERIFY_CHANNEL_ID}`;
  const warnedMembers = [];
  let removedCount = 0;

  // 3. 逐一檢查伺服器成員
  for (const cachedMember of guild.members.cache.values()) {
    if (cachedMember.user.bot) continue;

    // 先檢查快取是否已持有「已驗證」身分組 (1575876351154462750)
    if (hasVerifiedRole(cachedMember)) {
      if (trackingMap.has(cachedMember.id)) {
        await trackingCol.doc(cachedMember.id).delete().catch(() => {});
      }
      continue;
    }

    // 保護服主與具備管理權限的成員，避免誤判
    if (
      cachedMember.id === guild.ownerId ||
      cachedMember.permissions.has(PermissionFlagsBits.Administrator) ||
      cachedMember.permissions.has(PermissionFlagsBits.ManageRoles) ||
      cachedMember.permissions.has(PermissionFlagsBits.KickMembers)
    ) {
      continue;
    }

    const joinedMs = cachedMember.joinedTimestamp || enabledAtMs;
    const effectiveStartMs = Math.max(joinedMs, enabledAtMs);
    const elapsedMs = nowMs - effectiveStartMs;
    const record = trackingMap.get(cachedMember.id);

    // 情況 A：昨天凌晨已發過第 6 天提醒，且已間隔至少 20 小時 → 第 7 天執行移出
    if (record?.day6RemindedAtMs && (nowMs - record.day6RemindedAtMs) >= DAY_7_AFTER_REMIND_MS) {
      // ⚠️ 關鍵防護：執行踢出前，強制向 Discord API 即時重抓該成員最新資料，杜絕快取延遲誤踢
      const freshMember = await guild.members.fetch({ user: cachedMember.id, force: true }).catch(() => null);
      if (!freshMember) {
        await trackingCol.doc(cachedMember.id).delete().catch(() => {});
        continue;
      }

      if (hasVerifiedRole(freshMember)) {
        console.log(`✅ [自動整理排程] 即時複查確認 ${freshMember.user.tag} 已持有已驗證身分組 (${VERIFIED_ROLE_ID})，取消移出並清除追蹤。`);
        await trackingCol.doc(freshMember.id).delete().catch(() => {});
        continue;
      }

      const rolesAtCheck = Array.from(freshMember.roles.cache.keys());

      const removalEmbed = new EmbedBuilder()
        .setColor(0x5DADE2)
        .setTitle('🍃 【大夥的樹洞】身分驗證通知'.substring(0, LIMITS.TITLE_MAX))
        .setDescription([
          '因為加入樹洞已經滿一週，但尚未完成身分組驗證，這次系統就先依照伺服器規則，將你移出成員名單囉。',
          '',
          '這只是定期整理未完成驗證的帳號，並沒有其他意思。',
          '',
          '如果之後還想回來找大家聊天、打王，或是一起參與活動，都歡迎隨時重新加入。',
          '樹洞的邀請連結幫你留在這裡：',
          '',
          `👉 **[重新加入大夥的樹洞](${REJOIN_INVITE_URL})**`,
          '',
          '有空再回來玩吧！'
        ].join('\n'))
        .setFooter({ text: '大夥的樹洞｜系統自動通知' });

      // 必須在踢出前先發送私訊，否則失去共同伺服器後將無法傳送
      const dmSent = await safeSendDM(freshMember, { embeds: [removalEmbed] });
      await sleep(500);

      let kicked = false;
      let kickError = '';
      if (freshMember.kickable) {
        try {
          await freshMember.kick('加入樹洞滿一週未完成身分組驗證（系統自動定期整理）');
          kicked = true;
          removedCount++;
        } catch (err) {
          kickError = err.message;
          console.error(`❌ [自動整理排程] 無法移出成員 ${freshMember.user.tag} (${freshMember.id})：${err.message}`);
        }
      } else {
        kickError = '機器人權限不足或身分組順序低於該成員';
        console.warn(`⚠️ [自動整理排程] 無法移出 ${freshMember.user.tag}：${kickError}`);
      }

      // 寫入移出歷史紀錄（包含當時所持有的所有身分組 ID 供查核）
      await client.db.collection('unverified_kick_logs').add(
        sanitizeData({
          userId: freshMember.id,
          userTag: freshMember.user.tag,
          displayName: freshMember.displayName,
          verifiedRoleChecked: VERIFIED_ROLE_ID,
          rolesAtCheck,
          joinedAtMs: joinedMs,
          effectiveStartMs,
          day6RemindedAtMs: record.day6RemindedAtMs,
          dmSent,
          kicked,
          kickError,
          executedDate: todayStr,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        })
      ).catch(() => {});

      if (kicked) {
        await trackingCol.doc(freshMember.id).delete().catch(() => {});
      }

      await sleep(LIMITS.DM_BATCH_DELAY_MS);
      continue;
    }

    // 情況 B：尚未發過第 6 天提醒，且停留時間已達第 6 天門檻 → 發送第 6 天驗證提醒並加入預警清單
    if (!record?.day6RemindedAtMs && elapsedMs >= DAY_6_THRESHOLD_MS) {
      const freshMember = await guild.members.fetch({ user: cachedMember.id, force: true }).catch(() => null);
      if (!freshMember) continue;

      if (hasVerifiedRole(freshMember)) {
        await trackingCol.doc(freshMember.id).delete().catch(() => {});
        continue;
      }

      const reminderEmbed = new EmbedBuilder()
        .setColor(0xF5B041)
        .setTitle('🔔 【大夥的樹洞】身分組驗證提醒'.substring(0, LIMITS.TITLE_MAX))
        .setDescription([
          '嗨～提醒一下，加入樹洞已經快滿一週囉！',
          '',
          '目前還沒看到你領取身分組，如果還打算留在樹洞，記得抽空到驗證頻道完成一下。',
          '只要勾選一項想接收的通知，就可以取得「已驗證」身分組。',
          '',
          '如果明天凌晨 00:00 前還沒完成，系統就會依照伺服器規則，協助移除尚未驗證的帳號。',
          '',
          `👉 **[前往驗證頻道](${verifyChannelUrl})**`,
          '',
          '完成後就能繼續留在樹洞，和大家聊天、組隊囉！'
        ].join('\n'))
        .setFooter({ text: '大夥的樹洞｜系統自動通知' });

      const dmSent = await safeSendDM(freshMember, { embeds: [reminderEmbed] });

      warnedMembers.push({
        id: freshMember.id,
        tag: freshMember.user.tag,
        joinedAtMs: joinedMs,
        dmSent
      });

      await trackingCol.doc(freshMember.id).set(
        sanitizeData({
          userId: freshMember.id,
          userTag: freshMember.user.tag,
          joinedAtMs: joinedMs,
          effectiveStartMs,
          day6RemindedAtMs: nowMs,
          day6RemindedDate: todayStr,
          day6DmSent: dmSent,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        }),
        { merge: true }
      ).catch(err => {
        console.error(`⚠️ [自動整理排程] 寫入追蹤紀錄失敗 (${freshMember.id})：${err.message}`);
      });

      await sleep(LIMITS.DM_BATCH_DELAY_MS);
    }
  }

  // 4. 若今日有發出第 6 天預警，同步發送「🚨 即將踢出預警」通報至管理員頻道
  if (warnedMembers.length > 0) {
    await sendAdminWarningReport(guild, warnedMembers);
  }

  // 5. 記錄今日已完成巡檢
  await configRef.set(
    sanitizeData({
      enabledAtMs,
      lastRunDate: todayStr,
      lastRunAt: admin.firestore.FieldValue.serverTimestamp(),
      lastRemindedCount: warnedMembers.length,
      lastRemovedCount: removedCount
    }),
    { merge: true }
  ).catch(() => {});

  console.log(`✅ [自動整理排程] ${todayStr} 00:00 巡檢完成｜發送第 6 天預警：${warnedMembers.length} 人｜第 7 天移出：${removedCount} 人`);
}

/**
 * 啟動每日台灣時間凌晨 00:00 自動巡檢排程器
 */
function startUnverifiedCleanupScheduler(client) {
  const scheduleNextRun = () => {
    const waitMs = getMsUntilNextTaipeiMidnight();
    const waitHours = (waitMs / (1000 * 60 * 60)).toFixed(2);
    console.log(`⏰ [自動整理排程] 已啟動未驗證成員每日 00:00（台灣時間）巡檢排程（距離下次執行約 ${waitHours} 小時）`);

    setTimeout(async () => {
      try {
        await runDailyUnverifiedCheck(client);
      } catch (err) {
        console.error('❌ [自動整理排程] 執行過程發生未預期錯誤：', err);
      } finally {
        scheduleNextRun();
      }
    }, waitMs);
  };

  // 啟動時先確保基準設定存在；若剛好在凌晨 00:00~00:59 重啟且今日尚未執行，則立即補執行一次
  (async () => {
    try {
      const nowMs = Date.now();
      const { dateStr, hour } = getTaipeiTimeInfo(nowMs);
      const configRef = client.db.collection('system_config').doc('unverified_cleanup');
      const snap = await configRef.get();

      if (!snap.exists) {
        await configRef.set(sanitizeData({
          enabledAtMs: nowMs,
          enabledAt: admin.firestore.FieldValue.serverTimestamp(),
          lastRunDate: ''
        }));
      } else if (hour === 0 && snap.data()?.lastRunDate !== dateStr) {
        await runDailyUnverifiedCheck(client);
      }
    } catch (err) {
      console.error('⚠️ [自動整理排程] 初始化檢查警告：', err.message);
    }
    scheduleNextRun();
  })();
}

module.exports = {
  startUnverifiedCleanupScheduler,
  runDailyUnverifiedCheck
};
