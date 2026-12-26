//utils/discordHelper.js
const { recordDmBlocked, clearDmBlocked } = require('../handlers/dmBlockedHandler');

/**
 * [跨頻道與私訊防護 DM Fallback]
 * 無論互動發生在伺服器頻道或私訊，皆能安全取得目標伺服器與 GuildMember 物件
 */
async function resolveGuildAndMember(client, userId) {
  const guildId = process.env.GUILD_ID;
  const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) return { guild: null, member: null };

  const member = guild.members.cache.get(userId) || await guild.members.fetch(userId).catch(() => null);
  return { guild, member };
}

/**
 * 安全發送私訊（自動攔截對方關閉私訊的錯誤，防止崩潰；若為 50007 則記錄至 Firestore，成功送達則自動移除）
 */
async function safeSendDM(userOrMember, payload, options = {}) {
  if (!userOrMember || typeof userOrMember.send !== 'function') return false;
  if (userOrMember.user?.bot || userOrMember.bot) return false;

  const client = userOrMember.client;
  const source = options.source || '系統通知';
  const targetLabel = userOrMember.user?.tag || userOrMember.tag || userOrMember.id;

  try {
    await userOrMember.send(payload);
    if (client?.db) {
      await clearDmBlocked(client, userOrMember.id, { force: Boolean(options.forceClear) });
    }
    return true;
  } catch (err) {
    if (err?.code === 50007) {
      if (client?.db) {
        await recordDmBlocked(client, userOrMember, source);
      }
      console.warn(`🔕 [私訊失敗 50007] 無法私訊 ${targetLabel}（來源：${source}）`);
    } else {
      console.warn(`⚠️ [私訊異常] 無法私訊 ${targetLabel}：${err.message}`);
    }
    return false;
  }
}

/**
 * 安全休眠（用於群發私訊節流）
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = {
  resolveGuildAndMember,
  safeSendDM,
  sleep
};
