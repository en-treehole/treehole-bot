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
 * 安全發送私訊（自動攔截對方關閉私訊的錯誤，防止崩潰）
 */
async function safeSendDM(userOrMember, payload) {
  if (!userOrMember) return false;
  try {
    await userOrMember.send(payload);
    return true;
  } catch {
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
