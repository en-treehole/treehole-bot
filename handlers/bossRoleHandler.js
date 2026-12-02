const admin = require('firebase-admin');
const {
  EmbedBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle
} = require('discord.js');
const bossRoles = require('../config/bossRoles');
const { ROLES, LIMITS } = require('../config/constants');
const { sanitizeData } = require('../utils/firestoreHelper');
const { resolveGuildAndMember } = require('../utils/discordHelper');

/**
 * 產生突襲王通知多選下拉選單
 * @param {string} customId - 選單識別碼
 * @param {string} placeholder - 預設提示文字
 * @param {Set<string>} activeRoleIds - 玩家目前已擁有的突襲王身分組 ID 集合
 * @param {boolean} allowEmpty - 是否允許全部取消勾選（minValues = 0）
 */
function buildBossSelectRow(customId, placeholder, activeRoleIds = new Set(), allowEmpty = false) {
  const validBosses = bossRoles.slice(0, LIMITS.SELECT_MENU_MAX);

  const options = validBosses.map(boss => {
    const opt = {
      label: boss.name.substring(0, LIMITS.TITLE_MAX),
      value: boss.roleId,
      default: activeRoleIds.has(boss.roleId)
    };
    if (boss.emoji) opt.emoji = boss.emoji;
    if (boss.description) opt.description = boss.description.substring(0, LIMITS.TITLE_MAX);
    return opt;
  });

  const menu = new StringSelectMenuBuilder()
    .setCustomId(customId)
    .setPlaceholder(placeholder.substring(0, LIMITS.TITLE_MAX))
    .setMinValues(allowEmpty ? 0 : 1)
    .setMaxValues(options.length)
    .addOptions(options);

  return new ActionRowBuilder().addComponents(menu);
}

/**
 * 建立常駐於頻道的「突襲王通知身分組領取面板」
 */
function buildBossPanelPayload() {
  const bossListText = bossRoles
    .slice(0, LIMITS.SELECT_MENU_MAX)
    .map(b => `• ${b.emoji ? `${b.emoji} ` : ''}**${b.name}**（<@&${b.roleId}>）`)
    .join('\n');

  const embed = new EmbedBuilder()
    .setColor(0xE67E22)
    .setTitle('🔔 突襲王開團通知設定中心'.substring(0, LIMITS.TITLE_MAX))
    .setDescription(
      '歡迎加入！請從下方選單勾選您想接收通知的突襲王類別（完成選擇後將自動發放 <@&' + ROLES.registered + '> 身分組）：\n\n' +
      `${bossListText}\n\n` +
      '💡 **運作方式**：\n' +
      '1️⃣ **完成登錄並領取通知**：在下方選單勾選想打的王（可複選），系統會立即為您加上對應身分組與 **已登錄** 身分。\n' +
      '2️⃣ **防止漏跳訊息**：當有人在頻道 `@` 標記該突襲王類別時，機器人會**自動私訊通知您**並附上訊息跳轉連結！\n' +
      '3️⃣ **隨時調整/退訂**：點擊下方「⚙️ 管理 / 取消已選通知」可隨時增減項目。'
    )
    .setFooter({ text: 'Treehole-bot 突襲王通知系統' });

  const selectRow = buildBossSelectRow(
    'boss_select_add',
    '👇 點此勾選想接收開團通知的突襲王（可複選）',
    new Set(),
    false
  );

  const buttonRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('boss_btn_manage')
      .setLabel('⚙️ 管理 / 取消已選通知')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('boss_btn_clear')
      .setLabel('🔕 取消全部突襲王通知')
      .setStyle(ButtonStyle.Danger)
  );

  return {
    embeds: [embed],
    components: [selectRow, buttonRow]
  };
}

/**
 * 取得成員目前擁有的突襲王身分組清單
 */
function getMemberActiveBosses(member) {
  if (!member) return [];
  return bossRoles.filter(b => member.roles.cache.has(b.roleId));
}

/**
 * 處理下拉選單互動
 */
async function handleSelectMenu(interaction, client) {
  await interaction.deferReply({ ephemeral: true });

  const { member } = await resolveGuildAndMember(client, interaction.user.id);
  if (!member) {
    return interaction.editReply({ content: '❌ 找不到您的伺服器成員資料，請確認您仍在伺服器內。' });
  }

  const allBossRoleIds = bossRoles.map(b => b.roleId);
  const selectedIds = new Set(interaction.values);

  // 模式 A：從公開主面板直接勾選「新增」突襲王通知（同步補發「已登錄」身分組）
  if (interaction.customId === 'boss_select_add') {
    const validSelectedBossIds = Array.from(selectedIds).filter(id => allBossRoleIds.includes(id));
    const rolesToAdd = [...validSelectedBossIds];

    const needsRegistered = Boolean(ROLES.registered && !member.roles.cache.has(ROLES.registered));
    if (validSelectedBossIds.length > 0 && needsRegistered) {
      rolesToAdd.push(ROLES.registered);
    }

    if (rolesToAdd.length > 0) {
      await member.roles.add(rolesToAdd).catch(err => {
        console.error(`❌ [新增突襲王/已登錄身分組失敗] ${member.user.tag}: ${err.message}`);
      });
    }

    // 合併既有突襲王身分組與本次新增的突襲王身分組
    const updatedActiveIds = new Set([
      ...getMemberActiveBosses(member).map(b => b.roleId),
      ...validSelectedBossIds
    ]);
    const updatedNames = bossRoles
      .filter(b => updatedActiveIds.has(b.roleId))
      .map(b => `${b.emoji ? `${b.emoji} ` : ''}**${b.name}**`);

    // 同步記錄至 Firestore
    await client.db.collection('user_notifications').doc(interaction.user.id).set(
      sanitizeData({
        userId: interaction.user.id,
        userTag: interaction.user.tag,
        registered: true,
        bossRoleIds: Array.from(updatedActiveIds),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      }),
      { merge: true }
    );

    const syncRow = buildBossSelectRow(
      'boss_select_sync',
      '如需取消特定通知，可直接在此取消勾選',
      updatedActiveIds,
      true
    );

    const registeredNotice = needsRegistered
      ? `\n🎫 並已自動為您發放 <@&${ROLES.registered}> 身分組！\n`
      : '\n';

    return interaction.editReply({
      content:
        `✅ **突襲王通知身分組已領取！**${registeredNotice}` +
        `您目前訂閱的通知類別共有 **${updatedNames.length}** 項：\n` +
        `${updatedNames.join('、') || '無'}\n\n` +
        `👇 若想取消其中幾項，可直接在下方選單調整勾選狀態：`,
      components: [syncRow]
    });
  }

  // 模式 B：從個人管理選單進行「完整同步」（勾選的保留/新增，取消勾選的移除）
  if (interaction.customId === 'boss_select_sync') {
    const rolesToAdd = allBossRoleIds.filter(id => selectedIds.has(id) && !member.roles.cache.has(id));
    const rolesToRemove = allBossRoleIds.filter(id => !selectedIds.has(id) && member.roles.cache.has(id));

    // 若有選擇至少 1 項突襲王且尚未擁有「已登錄」，一併補發
    if (selectedIds.size > 0 && ROLES.registered && !member.roles.cache.has(ROLES.registered)) {
      rolesToAdd.push(ROLES.registered);
    }

    if (rolesToAdd.length > 0) {
      await member.roles.add(rolesToAdd).catch(err => {
        console.error(`❌ [同步新增身分組失敗] ${member.user.tag}: ${err.message}`);
      });
    }

    if (rolesToRemove.length > 0) {
      await member.roles.remove(rolesToRemove).catch(err => {
        console.error(`⚠️ [同步移除身分組失敗] ${member.user.tag}: ${err.message}`);
      });
    }

    const activeNames = bossRoles
      .filter(b => selectedIds.has(b.roleId))
      .map(b => `${b.emoji ? `${b.emoji} ` : ''}**${b.name}**`);

    await client.db.collection('user_notifications').doc(interaction.user.id).set(
      sanitizeData({
        userId: interaction.user.id,
        userTag: interaction.user.tag,
        registered: true,
        bossRoleIds: Array.from(selectedIds),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      }),
      { merge: true }
    );

    return interaction.editReply({
      content:
        activeNames.length > 0
          ? `✅ **您的突襲王通知清單已更新！**\n目前訂閱中（共 ${activeNames.length} 項）：${activeNames.join('、')}`
          : '🔕 **已為您清空所有突襲王開團通知身分組**（您的「已登錄」身分組仍會保留）。',
      components: []
    });
  }
}

/**
 * 處理按鈕互動
 */
async function handleButton(interaction, client) {
  await interaction.deferReply({ ephemeral: true });

  const { member } = await resolveGuildAndMember(client, interaction.user.id);
  if (!member) {
    return interaction.editReply({ content: '❌ 找不到您的伺服器成員資料。' });
  }

  // 1. 「⚙️ 管理 / 取消已選通知」
  if (interaction.customId === 'boss_btn_manage') {
    const activeBosses = getMemberActiveBosses(member);
    const activeIds = new Set(activeBosses.map(b => b.roleId));
    const activeText = activeBosses.length > 0
      ? activeBosses.map(b => `${b.emoji ? `${b.emoji} ` : ''}**${b.name}**`).join('、')
      : '（目前尚未訂閱任何突襲王通知）';

    const syncRow = buildBossSelectRow(
      'boss_select_sync',
      '勾選要保留的突襲王，取消勾選即退訂',
      activeIds,
      true
    );

    return interaction.editReply({
      content:
        `📋 **您目前的突襲王通知設定**：\n${activeText}\n\n` +
        `👇 請在下方選單調整勾選狀態（可全部取消勾選）：`,
      components: [syncRow]
    });
  }

  // 2. 「🔕 取消全部突襲王通知」（僅移除突襲王通知，保留「已登錄」身分組）
  if (interaction.customId === 'boss_btn_clear') {
    const allBossRoleIds = bossRoles.map(b => b.roleId);
    const ownedBossRoleIds = allBossRoleIds.filter(id => member.roles.cache.has(id));

    if (ownedBossRoleIds.length === 0) {
      return interaction.editReply({ content: 'ℹ️ 您目前本來就沒有訂閱任何突襲王通知身分組。' });
    }

    await member.roles.remove(ownedBossRoleIds).catch(err => {
      console.error(`⚠️ [清空突襲王身分組失敗] ${member.user.tag}: ${err.message}`);
    });

    await client.db.collection('user_notifications').doc(interaction.user.id).set(
      sanitizeData({
        userId: interaction.user.id,
        userTag: interaction.user.tag,
        bossRoleIds: [],
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      }),
      { merge: true }
    );

    return interaction.editReply({
      content: `🔕 已為您取消全部 **${ownedBossRoleIds.length}** 項突襲王開團通知身分組（您的「已登錄」身分組仍會保留）。`
    });
  }
}

module.exports = {
  buildBossPanelPayload,
  handleSelectMenu,
  handleButton
};
