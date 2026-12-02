const { Events, EmbedBuilder } = require('discord.js');
const bossRoles = require('../config/bossRoles');
const { LIMITS } = require('../config/constants');
const { safeSendDM, sleep } = require('../utils/discordHelper');
const raidHandler = require('../handlers/raidHandler');

/**
 * 解析固定報團樣式文字
 * 範例：
 * 12/2(三) 20:00 龍王 連7
 * 1.夜使者/178 @某某人
 * 2.神射手/180 @某某人
 * 3.
 * 4.
 * 5.
 * 6.
 */
function parseRaidTemplate(content) {
  const lines = content
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  if (lines.length < 2) return null;

  const headerLine = lines[0];
  const slotRegex = /^(\d+)\s*[.、)\]:：]\s*(.*)$/;
  const mentionRegex = /<@!?(\d+)>/g;

  const parsedSlots = [];
  const extraNotes = [];
  let maxSlotNumber = 0;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const match = line.match(slotRegex);

    if (match) {
      const slotNum = parseInt(match[1], 10);
      const rawBody = match[2].trim();
      if (slotNum > maxSlotNumber) maxSlotNumber = slotNum;

      const userIds = [];
      let m;
      mentionRegex.lastIndex = 0;
      while ((m = mentionRegex.exec(rawBody)) !== null) {
        userIds.push(m[1]);
      }

      const cleanRoleInfo = rawBody.replace(/<@!?\d+>/g, '').trim();
      parsedSlots.push({ slotNum, userIds, cleanRoleInfo });
    } else {
      extraNotes.push(line);
    }
  }

  // 驗證條件：至少包含 2 個編號列，且至少有 1 個 @成員 標記（避免誤判一般條列聊天訊息）
  const totalMentioned = parsedSlots.reduce((sum, s) => sum + s.userIds.length, 0);
  if (parsedSlots.length < 2 || totalMentioned === 0 || maxSlotNumber < 1) {
    return null;
  }

  // 嘗試從第一行拆出「出團時間」與「突襲王/副本名稱」
  const timeTitleMatch = headerLine.match(
    /^((?:\d{1,2}\/\d{1,2}(?:\s*[（(][一二三四五六日天][)）])?|今[晚天]|明[晚天]|週[一二三四五六日天]|禮拜[一二三四五六日天])\s*\d{1,2}[:：]\d{2})\s+(.+)$/
  );

  const time = timeTitleMatch ? timeTitleMatch[1].trim() : '詳見標題';
  const title = timeTitleMatch ? timeTitleMatch[2].trim() : headerLine;

  // 寫法 B：以最大編號作為人數上限（上限 50 人）
  const capacity = Math.min(Math.max(maxSlotNumber, totalMentioned), LIMITS.MAX_RAID_SLOTS);
  const note = extraNotes.length > 0 ? extraNotes.join(' / ') : '無';

  return {
    title,
    time,
    capacity,
    note,
    parsedSlots
  };
}

module.exports = {
  name: Events.MessageCreate,
  async execute(message, client) {
    // 1. 排除機器人發話與私訊頻道
    if (message.author.bot || !message.guild) return;

    // =========================================================================
    // 【通道一】團長回覆報團字卡進行快速點名（@某某 遊戲名稱/職業/等級 -> 直接入正取）
    // =========================================================================
    if (message.reference?.messageId && message.mentions.users.size > 0) {
      const handled = await raidHandler.processReplyRollCall(message, client);
      if (handled) return; // 已處理點名並發送專屬正取私訊，直接結束避免重複通知
    }

    // =========================================================================
    // 【通道二】貼上固定樣式 -> 自動轉成報團字卡並刪除原始文字訊息
    // =========================================================================
    const templateData = parseRaidTemplate(message.content);
    if (templateData) {
      await raidHandler.createRaidFromTemplate(message, client, templateData);
      return; // 已轉成字卡並私訊正取成員，直接結束避免重複通知
    }

    // =========================================================================
    // 【通道三】全伺服器 @突襲王類別 與 @個人 自動去重私訊引擎
    // =========================================================================
    const bossRoleMap = new Map(bossRoles.map(b => [b.roleId, b]));
    const recipients = new Map();

    // A. 檢查 @突襲王類別 提及（僅限 config/bossRoles.js 內的身分組）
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

    // B. 檢查 @個人 提及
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

    const previewContent = message.content
      ? message.content.substring(0, 350)
      : '（此訊息包含附件或嵌入面板）';

    const senderName = message.member?.displayName || message.author.username;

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
