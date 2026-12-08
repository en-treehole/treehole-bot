const admin = require('firebase-admin');
const { EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const { ROLES, LIMITS } = require('../config/constants');
const { sanitizeData } = require('../utils/firestoreHelper');
const { resolveGuildAndMember, safeSendDM, sleep } = require('../utils/discordHelper');

// 預設驗證頻道 ID
const DEFAULT_VERIFY_CHANNEL_ID = '1575875890519351546';

/**
 * 處理「📣 發送未驗證成員提醒」表單送出
 * 1. 篩選未持有「已驗證」身分組的成員並逐一私訊提醒前往指定驗證頻道
 * 2. 將本次提醒執行紀錄寫入 Firestore (`verify_remind_logs`)
 */
async function handleModalSubmit(interaction, client) {
  await interaction.deferReply({ ephemeral: true });

  // 1. 雙重權限驗證
  const { guild, member: actorMember } = await resolveGuildAndMember(client, interaction.user.id);
  if (!guild) {
    return interaction.editReply({ content: '❌ 找不到目標伺服器資料，請檢查 `GUILD_ID` 設定。' });
  }

  if (!actorMember || !actorMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
    return interaction.editReply({ content: '❌ 權限不足：僅限具備「管理身分組」權限的管理員可使用此功能。' });
  }

  const verifiedRoleId = ROLES.registered;
  if (!verifiedRoleId) {
    return interaction.editReply({ content: '❌ 系統尚未設定 `ROLES.registered`（已驗證身分組 ID）。' });
  }

  const rawLocation = interaction.fields.getTextInputValue('verify_location')?.trim() || '';
  const customMessage = interaction.fields.getTextInputValue('verify_custom_msg')?.trim() || '';

  // 解析目標頻道 ID 與顯示文字（未填寫時預設導向 1575875890519351546）
  let targetChannelId = DEFAULT_VERIFY_CHANNEL_ID;
  let locationDisplay = `<#${DEFAULT_VERIFY_CHANNEL_ID}>`;

  if (rawLocation) {
    const pureIdMatch = rawLocation.match(/^(?:<#)?(\d{17,20})>?$/);
    if (pureIdMatch) {
      targetChannelId = pureIdMatch[1];
      locationDisplay = `<#${targetChannelId}>`;
    } else {
      locationDisplay = `**${rawLocation}**`;
    }
  }

  // 2. 拉取最新伺服器成員清單，篩選「非機器人」且「未持有已驗證身分組」的成員
  await guild.members.fetch().catch(err => {
    console.warn(`⚠️ [提醒驗證 - 成員清單拉取警告]: ${err.message}`);
  });

  const unverifiedMembers = Array.from(
    guild.members.cache.filter(m => !m.user.bot && !m.roles.cache.has(verifiedRoleId)).values()
  );

  if (unverifiedMembers.length === 0) {
    return interaction.editReply({
      content: '🎉 **太棒了！** 目前伺服器內所有成員皆已持有「已驗證」身分組，無需發送提醒。'
    });
  }

  await interaction.editReply({
    content: `⏳ 偵測到 **${unverifiedMembers.length}** 位尚未驗證的成員，正在安全排隊發送私訊提醒中...`
  });

  // 3. 組合私訊通知卡片（直接附上驗證頻道跳轉連結）
  const verifyChannelUrl = `https://discord.com/channels/${guild.id}/${targetChannelId}`;
  const descLines = [
    `您好！系統偵測到您在 **${guild.name}** 尚未完成身分登記與驗證，目前還沒有取得「已驗證」身分組。`,
    `📍 **前往驗證頻道**：${locationDisplay}（點擊頻道名稱或下方連結即可前往登記）`
  ];

  if (customMessage) {
    descLines.push(`\n📢 **管理員補充提示**：\n> ${customMessage.replace(/\n/g, '\n> ')}`);
  }

  descLines.push(`\n👉 **[點此立即前往驗證頻道](${verifyChannelUrl})**`);

  const dmEmbed = new EmbedBuilder()
    .setColor(0xE67E22)
    .setTitle(`🔔 【${guild.name}】身分登記驗證提醒`.substring(0, LIMITS.TITLE_MAX))
    .setDescription(descLines.join('\n'))
    .setFooter({ text: `發送管理員：${actorMember.displayName}` })
    .setTimestamp();

  // 4. 逐一發送私訊（含 350ms 節流防護）
  let successCount = 0;
  const blockedUserIds = [];

  for (let i = 0; i < unverifiedMembers.length; i++) {
    const targetMember = unverifiedMembers[i];
    const sent = await safeSendDM(targetMember, { embeds: [dmEmbed] });

    if (sent) {
      successCount++;
    } else {
      blockedUserIds.push(targetMember.id);
    }

    if ((i + 1) % 20 === 0 && i + 1 < unverifiedMembers.length) {
      await interaction.editReply({
        content: `⏳ 發送進度：**${i + 1} / ${unverifiedMembers.length}** 位（已成功送達 ${successCount} 位）...`
      }).catch(() => {});
    }

    if (i + 1 < unverifiedMembers.length) {
      await sleep(LIMITS.DM_BATCH_DELAY_MS);
    }
  }

  // 5. 將本次發送結果寫入 Firestore 登錄存檔
  await client.db.collection('verify_remind_logs').add(
    sanitizeData({
      executorId: interaction.user.id,
      executorTag: interaction.user.tag,
      verifiedRoleId,
      targetChannelId,
      verifyLocation: rawLocation || `<#${DEFAULT_VERIFY_CHANNEL_ID}>`,
      customMessage: customMessage || '',
      totalUnverified: unverifiedMembers.length,
      successCount,
      blockedCount: blockedUserIds.length,
      blockedUserIds,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    })
  ).catch(err => {
    console.error(`⚠️ [提醒驗證 - 寫入 Firestore 紀錄失敗]: ${err.message}`);
  });

  // 6. 回報最終執行結果與未送達名單
  const reportLines = [
    `✅ **未驗證成員提醒發送完畢！（已登錄至資料庫）**`,
    `• **引導驗證頻道**：${locationDisplay}`,
    `• **未驗證總人數**：**${unverifiedMembers.length}** 人`,
    `• **私訊成功送達**：**${successCount}** 人`,
    `• **關閉私訊未送達**：**${blockedUserIds.length}** 人`
  ];

  if (blockedUserIds.length > 0) {
    const blockedMentions = blockedUserIds.map(id => `<@${id}>`);
    const previewList = blockedMentions.slice(0, 30).join('、');
    const moreText = blockedMentions.length > 30 ? ` ...等共 ${blockedMentions.length} 人` : '';
    reportLines.push(`\n🔕 **以下成員已關閉伺服器私訊（未收到通知）**：\n${previewList}${moreText}`);
  }

  return interaction.editReply({
    content: reportLines.join('\n')
  });
}

module.exports = {
  handleModalSubmit
};
