const { Events, EmbedBuilder } = require('discord.js');
const bossRoles = require('../config/bossRoles');
const { LIMITS } = require('../config/constants');
const { safeSendDM, sleep } = require('../utils/discordHelper');

module.exports = {
  name: Events.MessageCreate,
  async execute(message) {
    // 1. 排除機器人發話與私訊頻道
    if (message.author.bot || !message.guild) return;

    // 2. 從獨立設定檔建立 roleId -> bossInfo 對照表
    const bossRoleMap = new Map(
      bossRoles.map(b => [b.roleId, b])
    );

    // 3. 收集收件人 Map（以 userId 去重，避免一次標記多隻王時同一人收到重複私訊）
    // Map<userId, { user, matchedCategories: Set<string> }>
    const recipients = new Map();

    // A. 檢查 @突襲王類別 提及（僅限 config/bossRoles.js 內的身分組，自動忽略 @everyone / @here）
    if (message.mentions.roles.size > 0) {
      for (const [roleId, role] of message.mentions.roles) {
        const bossInfo = bossRoleMap.get(roleId);
        if (!bossInfo) continue;

        const categoryLabel = bossInfo.emoji
          ? `${bossInfo.emoji} ${bossInfo.name}`
          : bossInfo.name;

        for (const [memberId, member] of role.members) {
          if (member.user.bot || memberId === message.author.id) continue;

          if (!recipients.has(memberId)) {
            recipients.set(memberId, {
              user: member.user,
              matchedCategories: new Set()
            });
          }
          recipients.get(memberId).matchedCategories.add(categoryLabel);
        }
      }
    }

    // B. 檢查 @個人 提及（一併納入去重通知，防止單獨標記隊友時漏看）
    if (message.mentions.users.size > 0) {
      for (const [userId, user] of message.mentions.users) {
        if (user.bot || userId === message.author.id) continue;

        if (!recipients.has(userId)) {
          recipients.set(userId, {
            user,
            matchedCategories: new Set()
          });
        }
        recipients.get(userId).matchedCategories.add('👤 直接提及你');
      }
    }

    if (recipients.size === 0) return;

    // 4. 組合防漏跳私訊卡片
    const previewContent = message.content
      ? message.content.substring(0, 350)
      : '（此訊息包含附件或嵌入面板）';

    const senderName = message.member?.displayName || message.author.username;

    // 5. 依序發送私訊（含安全間隔與防阻擋保護）
    let sentCount = 0;
    for (const [, target] of recipients) {
      const categoriesText = Array.from(target.matchedCategories).join('、');

      const dmEmbed = new EmbedBuilder()
        .setColor(0xF39C12)
        .setTitle('🔔 突襲王開團 / 類別標記通知'.substring(0, LIMITS.TITLE_MAX))
        .setDescription(
          `**${senderName}** 在 <#${message.channel.id}> 標記了你訂閱的類別！\n\n` +
          `📌 **觸發類別**：${categoriesText}\n` +
          `💬 **訊息內容**：\n> ${previewContent}\n\n` +
          `👉 **[點此立即跳轉回該頻道訊息](${message.url})**`
        )
        .setTimestamp();

      await safeSendDM(target.user, { embeds: [dmEmbed] });

      sentCount++;
      if (recipients.size > 1 && sentCount < recipients.size) {
        await sleep(LIMITS.DM_BATCH_DELAY_MS);
      }
    }
  }
};
