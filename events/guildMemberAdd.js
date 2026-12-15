const admin = require('firebase-admin');
const { Events, EmbedBuilder } = require('discord.js');
const { ROLES, LIMITS } = require('../config/constants');
const { sanitizeData } = require('../utils/firestoreHelper');
const { safeSendDM, sleep } = require('../utils/discordHelper');

// 固定驗證頻道 ID
const VERIFY_CHANNEL_ID = '1575875890519351546';

module.exports = {
  name: Events.GuildMemberAdd,
  once: false,

  async execute(member, client) {
    try {
      if (member.user.bot) return;
      if (member.guild.id !== process.env.GUILD_ID) return;

      const verifiedRoleId = ROLES.registered;
      if (!verifiedRoleId) return;

      // 稍微等待 2 秒，避免與其他自動給身分組動作重疊
      await sleep(2000);

      // 若已持有「已驗證」身分組則不需提醒
      if (member.roles.cache.has(verifiedRoleId)) return;

      const verifyChannelUrl = `https://discord.com/channels/${member.guild.id}/${VERIFY_CHANNEL_ID}`;

      // 1. 優先發送歡迎與驗證提醒私訊
      const welcomeEmbed = new EmbedBuilder()
        .setColor(0x58D68D)
        .setTitle('🌿 歡迎加入【大夥的樹洞】！'.substring(0, LIMITS.TITLE_MAX))
        .setDescription([
          `嗨 <@${member.id}>，歡迎來到樹洞！`,
          '',
          '為了維護大家的聊天與組隊環境，記得抽空到驗證頻道完成身分組領取。',
          '只要勾選一項想接收的通知，就可以取得「已驗證」身分組。',
          '',
          '提醒一下，如果加入滿一週仍未完成驗證，系統會依照伺服器規則協助移出帳號喔！',
          '',
          `👉 **[前往驗證頻道](${verifyChannelUrl})**`,
          '',
          '完成後就能和大家一起聊天、組隊打王囉！'
        ].join('\n'))
        .setFooter({ text: '大夥的樹洞｜系統自動通知' });

      const dmSent = await safeSendDM(member, { embeds: [welcomeEmbed] });
      let fallbackChannelId = '';
      let fallbackMessageId = '';

      // 2. 若對方關閉私訊導致失敗，改在驗證頻道標記提醒（驗證完成後會自動刪除）
      if (!dmSent) {
        const verifyChannel = member.guild.channels.cache.get(VERIFY_CHANNEL_ID)
          || await member.guild.channels.fetch(VERIFY_CHANNEL_ID).catch(() => null);

        if (verifyChannel && verifyChannel.isTextBased()) {
          const fallbackMsg = await verifyChannel.send({
            content: [
              `嗨 <@${member.id}>，歡迎加入樹洞！因為你的私人訊息目前為關閉狀態，系統在這裡提醒一下～`,
              '請抽空在上方面板勾選任一通知，即可取得「已驗證」身分組（加入滿一週未驗證系統會自動整理移出帳號，完成驗證後此則提醒會自動刪除）。'
            ].join('\n')
          }).catch(err => {
            console.warn(`⚠️ [新人加入備援提醒失敗] (${member.user.tag}): ${err.message}`);
            return null;
          });

          if (fallbackMsg) {
            fallbackChannelId = verifyChannel.id;
            fallbackMessageId = fallbackMsg.id;
          }
        }
      }

      // 3. 寫入追蹤資料（紀錄加入時間與頻道備援訊息 ID，供日後自動刪除與 7 天巡檢使用）
      await client.db.collection('unverified_tracking').doc(member.id).set(
        sanitizeData({
          userId: member.id,
          userTag: member.user.tag,
          joinedAtMs: member.joinedTimestamp || Date.now(),
          welcomeDmSent: dmSent,
          fallbackChannelId,
          fallbackMessageId,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        }),
        { merge: true }
      ).catch(err => {
        console.warn(`⚠️ [新人加入追蹤寫入警告] (${member.id}): ${err.message}`);
      });

      console.log(`👋 [新人加入提醒] 已通知 ${member.user.tag}（私訊：${dmSent ? '成功' : '改用頻道備援'}）`);
    } catch (error) {
      console.error('❌ [guildMemberAdd 錯誤]:', error);
    }
  }
};
