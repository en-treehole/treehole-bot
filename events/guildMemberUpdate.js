const { Events } = require('discord.js');
const { ROLES } = require('../config/constants');

module.exports = {
  name: Events.GuildMemberUpdate,
  once: false,

  async execute(oldMember, newMember, client) {
    try {
      if (newMember.user.bot) return;
      if (newMember.guild.id !== process.env.GUILD_ID) return;

      const verifiedRoleId = ROLES.registered;
      if (!verifiedRoleId) return;

      // 偵測成員是否「剛剛取得」已驗證身分組
      const hadRoleBefore = oldMember.roles.cache.has(verifiedRoleId);
      const hasRoleNow = newMember.roles.cache.has(verifiedRoleId);

      if (!hadRoleBefore && hasRoleNow) {
        const trackingRef = client.db.collection('unverified_tracking').doc(newMember.id);
        const snap = await trackingRef.get().catch(() => null);

        if (snap && snap.exists) {
          const data = snap.data() || {};

          // 若當初有在驗證頻道發送過備援標記訊息，自動刪除保持頻道整潔
          if (data.fallbackChannelId && data.fallbackMessageId) {
            const channel = newMember.guild.channels.cache.get(data.fallbackChannelId)
              || await newMember.guild.channels.fetch(data.fallbackChannelId).catch(() => null);

            if (channel && channel.isTextBased()) {
              const msg = await channel.messages.fetch(data.fallbackMessageId).catch(() => null);
              if (msg) {
                await msg.delete().catch(() => {});
              }
            }
          }

          // 成員已完成驗證，清除未驗證追蹤紀錄
          await trackingRef.delete().catch(() => {});
          console.log(`✅ [驗證完成清理] ${newMember.user.tag} 已取得身分組，已自動清除追蹤與頻道提醒訊息。`);
        }
      }
    } catch (error) {
      console.error('❌ [guildMemberUpdate 錯誤]:', error);
    }
  }
};
