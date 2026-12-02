const admin = require('firebase-admin');
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  StringSelectMenuBuilder,
  UserSelectMenuBuilder,
  PermissionFlagsBits
} = require('discord.js');
const { LIMITS } = require('../config/constants');
const { sanitizeData } = require('../utils/firestoreHelper');
const { resolveGuildAndMember, safeSendDM, sleep } = require('../utils/discordHelper');

/**
 * 格式化單筆成員顯示文字
 */
function formatPlayerLine(player, icon, index) {
  const infoText = player.roleInfo ? ` — **${player.roleInfo}**` : '';
  const noteText = player.note ? ` (${player.note})` : '';
  return `${icon} \`${index}.\` <@${player.userId}>${infoText}${noteText}`;
}

/**
 * 渲染報團面板 Embed 與按鈕（共 3 排 ActionRow，符合上限 5 排規範）
 */
function buildRaidMessagePayload(raidId, raidData) {
  const isClosed = raidData.status === 'closed';
  const mainList = Array.isArray(raidData.mainList) ? raidData.mainList : [];
  const waitlist = Array.isArray(raidData.waitlist) ? raidData.waitlist : [];

  const mainText = mainList.length > 0
    ? mainList.map((p, idx) => formatPlayerLine(p, '⭕', idx + 1)).join('\n')
    : '（尚未錄取正取成員，請由團長打 ⭕ 錄取）';

  const waitText = waitlist.length > 0
    ? waitlist.map((p, idx) => formatPlayerLine(p, '⏳', idx + 1)).join('\n')
    : '（目前無備取人員）';

  const embed = new EmbedBuilder()
    .setColor(isClosed ? 0x95A5A6 : 0x3498DB)
    .setTitle(`${isClosed ? '🔒 [已結束] ' : '⚔️ '}${raidData.title}`.substring(0, LIMITS.TITLE_MAX))
    .addFields(
      { name: '👑 團長', value: `<@${raidData.leaderId}>`, inline: true },
      { name: '⏰ 出團時間', value: raidData.time, inline: true },
      { name: '👥 突襲王人數', value: `**${mainList.length} / ${raidData.capacity}** 人`, inline: true },
      { name: '📝 備註 / 需求', value: raidData.note || '無', inline: false },
      { name: `✅ 正取名單 (${mainList.length}/${raidData.capacity})`, value: mainText, inline: false },
      { name: `⏳ 備取名單 (${waitlist.length})`, value: waitText, inline: false }
    )
    .setFooter({ text: `團號：${raidId}` })
    .setTimestamp();

  if (isClosed) {
    return { embeds: [embed], components: [] };
  }

  // 第 1 排：團員自助按鈕（全員報名皆進備取）
  const playerRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`raid_signup:${raidId}`)
      .setLabel('📝 登記報名')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`raid_leave:${raidId}`)
      .setLabel('❌ 取消報名')
      .setStyle(ButtonStyle.Secondary)
  );

  // 第 2 排：團長編組管理（打O錄取、點名填資料、移除人員）
  const rosterManageRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`raid_promote:${raidId}:${raidData.leaderId}`)
      .setLabel('⭕ 錄取正取')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`raid_rollcall:${raidId}:${raidData.leaderId}`)
      .setLabel('📋 團長點名')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`raid_kick:${raidId}:${raidData.leaderId}`)
      .setLabel('🗑️ 移除人員')
      .setStyle(ButtonStyle.Secondary)
  );

  // 第 3 排：團長通知與結團
  const leaderActionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`raid_notify:${raidId}:${raidData.leaderId}`)
      .setLabel('📢 通知團員集合')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`raid_close:${raidId}:${raidData.leaderId}`)
      .setLabel('🔒 結束開團')
      .setStyle(ButtonStyle.Danger)
  );

  return {
    embeds: [embed],
    components: [playerRow, rosterManageRow, leaderActionRow]
  };
}

/**
 * 檢查是否為團長或管理員
 */
function hasLeaderPermission(interaction, leaderId) {
  if (interaction.user.id === leaderId) return true;
  return Boolean(interaction.member?.permissions?.has(PermissionFlagsBits.ManageMessages));
}

/**
 * 產生乾淨無灰字的成員資料填寫表單（供玩家報名與團長點名共用）
 */
function buildMemberInfoModal(customId, modalTitle) {
  const modal = new ModalBuilder()
    .setCustomId(customId)
    .setTitle(modalTitle.substring(0, LIMITS.TITLE_MAX));

  const roleInput = new TextInputBuilder()
    .setCustomId('player_role_info')
    .setLabel('角色名稱 / 職業')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(40)
    .setRequired(true);

  const noteInput = new TextInputBuilder()
    .setCustomId('player_note')
    .setLabel('等級 / 備註（選填）')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(40)
    .setRequired(false);

  modal.addComponents(
    new ActionRowBuilder().addComponents(roleInput),
    new ActionRowBuilder().addComponents(noteInput)
  );

  return modal;
}

/**
 * 處理按鈕互動
 * ⚠️ 注意：凡需彈出 Modal 的按鈕（登記報名、通知團員集合），絕對不可事先 deferReply
 */
async function handleButton(interaction, client) {
  const parts = interaction.customId.split(':');
  const action = parts[0];
  const raidId = parts[1];
  const leaderId = parts[2];

  // 1. 玩家點擊「📝 登記報名」-> 直接彈出乾淨表單填寫資料（送出後進入備取）
  if (action === 'raid_signup') {
    const modal = buildMemberInfoModal(`raid_signup_modal:${raidId}`, '📝 填寫報團資料（登記備取）');
    await interaction.showModal(modal);
    return;
  }

  // 2. 團長點擊「📢 通知團員集合」-> 直接彈出集合頻道輸入表單
  if (action === 'raid_notify') {
    if (!hasLeaderPermission(interaction, leaderId)) {
      return interaction.reply({
        content: '❌ 僅限本團團長或管理員可發送集合通知。',
        ephemeral: true
      });
    }

    const modal = new ModalBuilder()
      .setCustomId(`raid_notify_modal:${raidId}`)
      .setTitle('📢 通知團員集合'.substring(0, LIMITS.TITLE_MAX));

    const channelInput = new TextInputBuilder()
      .setCustomId('gather_channel')
      .setLabel('請輸入集合頻道 / 地點')
      .setStyle(TextInputStyle.Short)
      .setMaxLength(80)
      .setRequired(true);

    modal.addComponents(
      new ActionRowBuilder().addComponents(channelInput)
    );

    await interaction.showModal(modal);
    return;
  }

  // 3. 團長點擊「📋 團長點名」-> 選擇 1 位成員後接續彈出資料表單
  if (action === 'raid_rollcall') {
    if (!hasLeaderPermission(interaction, leaderId)) {
      return interaction.reply({
        content: '❌ 僅限本團團長或管理員可使用點名功能。',
        ephemeral: true
      });
    }

    const userSelectRow = new ActionRowBuilder().addComponents(
      new UserSelectMenuBuilder()
        .setCustomId(`raid_rollcall_select:${raidId}`)
        .setPlaceholder('請選擇要點名加入的成員（選定後將填寫職業等級）')
        .setMinValues(1)
        .setMaxValues(1)
    );

    return interaction.reply({
      content: '📋 **步驟 1/2**：請選擇要點名加入的成員（選擇後將開啟視窗填寫職業與等級）：',
      components: [userSelectRow],
      ephemeral: true
    });
  }

  // 以下按鈕不直接彈出 Modal，第一時間 deferReply
  await interaction.deferReply({ ephemeral: true });

  const raidRef = client.db.collection('raids').doc(raidId);
  const raidSnap = await raidRef.get();
  if (!raidSnap.exists) {
    return interaction.editReply({ content: '❌ 找不到此報團資料，可能已被刪除。' });
  }

  const raidData = raidSnap.data();

  // 4. 玩家點擊「❌ 取消報名」（手動審核制下，取消不自動遞補，由團長決定替補人選）
  if (action === 'raid_leave') {
    if (raidData.status === 'closed') {
      return interaction.editReply({ content: '🔒 此團已經結束開團。' });
    }

    const updatedData = await client.db.runTransaction(async (tx) => {
      const snap = await tx.get(raidRef);
      const data = snap.data();
      let mainList = Array.isArray(data.mainList) ? [...data.mainList] : [];
      let waitlist = Array.isArray(data.waitlist) ? [...data.waitlist] : [];

      const wasInMain = mainList.some(p => p.userId === interaction.user.id);
      const wasInWait = waitlist.some(p => p.userId === interaction.user.id);

      if (!wasInMain && !wasInWait) {
        throw new Error('NOT_IN_RAID');
      }

      mainList = mainList.filter(p => p.userId !== interaction.user.id);
      waitlist = waitlist.filter(p => p.userId !== interaction.user.id);

      tx.update(raidRef, sanitizeData({ mainList, waitlist }));
      return { ...data, mainList, waitlist };
    }).catch(err => {
      if (err.message === 'NOT_IN_RAID') return null;
      throw err;
    });

    if (!updatedData) {
      return interaction.editReply({ content: '⚠️ 您原本就不在這份報名名單中。' });
    }

    await interaction.message.edit(buildRaidMessagePayload(raidId, updatedData));
    return interaction.editReply({ content: '✅ 已為您取消本次報團登記。' });
  }

  // 5. 團長點擊「⭕ 錄取正取」-> 顯示備取名單供團長打 ⭕ 錄取
  if (action === 'raid_promote') {
    if (!hasLeaderPermission(interaction, raidData.leaderId)) {
      return interaction.editReply({ content: '❌ 僅限本團團長或管理員可錄取正取人員。' });
    }
    if (raidData.status === 'closed') {
      return interaction.editReply({ content: '🔒 此團已經結束開團。' });
    }

    const mainList = Array.isArray(raidData.mainList) ? raidData.mainList : [];
    const waitlist = Array.isArray(raidData.waitlist) ? raidData.waitlist : [];
    const remainingSlots = raidData.capacity - mainList.length;

    if (waitlist.length === 0) {
      return interaction.editReply({ content: '⚠️ 目前備取名單中沒有人員可錄取。' });
    }

    if (remainingSlots <= 0) {
      return interaction.editReply({
        content: `⚠️ 正取名單已額滿（**${mainList.length}/${raidData.capacity}** 人）！若需換人，請先點擊 **「🗑️ 移除人員」** 清出空位。`
      });
    }

    const candidates = waitlist.slice(0, LIMITS.SELECT_MENU_MAX);
    const options = candidates.map((p, idx) => {
      const labelText = `${idx + 1}. ${p.roleInfo || p.userId}`.substring(0, LIMITS.TITLE_MAX);
      const descText = p.note ? `等級/備註：${p.note}` : '備取登記成員';
      return {
        label: labelText,
        value: p.userId,
        description: descText.substring(0, LIMITS.TITLE_MAX)
      };
    });

    const maxPick = Math.min(options.length, remainingSlots);
    const promoteMenu = new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`raid_promote_select:${raidId}`)
        .setPlaceholder(`請勾選要錄取為正取的成員（剩餘 ${remainingSlots} 個正取名額）`)
        .setMinValues(1)
        .setMaxValues(maxPick)
        .addOptions(options)
    );

    return interaction.editReply({
      content: `⭕ **錄取正取（目前正取 ${mainList.length}/${raidData.capacity} 人，尚餘 ${remainingSlots} 名額）**：\n請從下方備取名單勾選要錄取的成員：`,
      components: [promoteMenu]
    });
  }

  // 6. 團長點擊「🗑️ 移除人員」-> 列出正取與備取所有成員供團長刪除
  if (action === 'raid_kick') {
    if (!hasLeaderPermission(interaction, raidData.leaderId)) {
      return interaction.editReply({ content: '❌ 僅限本團團長或管理員可移除人員。' });
    }
    if (raidData.status === 'closed') {
      return interaction.editReply({ content: '🔒 此團已經結束開團。' });
    }

    const mainList = Array.isArray(raidData.mainList) ? raidData.mainList : [];
    const waitlist = Array.isArray(raidData.waitlist) ? raidData.waitlist : [];

    const combined = [
      ...mainList.map(p => ({ ...p, group: '正取' })),
      ...waitlist.map(p => ({ ...p, group: '備取' }))
    ].slice(0, LIMITS.SELECT_MENU_MAX);

    if (combined.length === 0) {
      return interaction.editReply({ content: '⚠️ 目前名單中沒有任何成員可移除。' });
    }

    const options = combined.map(p => ({
      label: `[${p.group}] ${p.roleInfo || p.userId}`.substring(0, LIMITS.TITLE_MAX),
      value: p.userId,
      description: (p.note ? `等級/備註：${p.note}` : `點擊將此成員從${p.group}名單移除`).substring(0, LIMITS.TITLE_MAX)
    }));

    const kickMenu = new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`raid_kick_select:${raidId}`)
        .setPlaceholder('請勾選要從名單移除的成員（可複選）')
        .setMinValues(1)
        .setMaxValues(options.length)
        .addOptions(options)
    );

    return interaction.editReply({
      content: '🗑️ **移除人員**：請勾選無法出團、需要從名單刪除的成員：',
      components: [kickMenu]
    });
  }

  // 7. 團長點擊「🔒 結束開團」
  if (action === 'raid_close') {
    if (!hasLeaderPermission(interaction, raidData.leaderId)) {
      return interaction.editReply({ content: '❌ 僅限本團團長或管理員可結束開團。' });
    }

    await raidRef.update(sanitizeData({
      status: 'closed',
      closedAt: admin.firestore.FieldValue.serverTimestamp()
    }));

    const closedData = { ...raidData, status: 'closed' };
    await interaction.message.edit(buildRaidMessagePayload(raidId, closedData));

    return interaction.editReply({ content: '🔒 此報團活動已正式結束並鎖定名單。' });
  }
}

/**
 * 處理「團長點名」成員選單送出 (UserSelectMenu)
 * ⚠️ 嚴禁 defer，直接彈出資料填寫 Modal
 */
async function handleUserSelectMenu(interaction) {
  const raidId = interaction.customId.split(':')[1];
  const targetUser = interaction.users.first();

  if (!targetUser || targetUser.bot) {
    return interaction.reply({
      content: '❌ 無法點名機器人帳號，請重新選擇一般成員。',
      ephemeral: true
    });
  }

  const targetMember = interaction.guild?.members.cache.get(targetUser.id);
  const targetName = (targetMember?.displayName || targetUser.username).substring(0, 20);

  const modal = buildMemberInfoModal(
    `raid_rollcall_modal:${raidId}:${targetUser.id}`,
    `📋 點名資料：${targetName}`
  );

  await interaction.showModal(modal);
}

/**
 * 處理「⭕ 錄取正取」與「🗑️ 移除人員」下拉選單送出 (StringSelectMenu)
 */
async function handleStringSelectMenu(interaction, client) {
  await interaction.deferUpdate();

  const [action, raidId] = interaction.customId.split(':');
  const selectedIds = new Set(interaction.values);
  const raidRef = client.db.collection('raids').doc(raidId);

  // A. 團長打 ⭕ 錄取正取
  if (action === 'raid_promote_select') {
    const result = await client.db.runTransaction(async (tx) => {
      const snap = await tx.get(raidRef);
      if (!snap.exists) throw new Error('RAID_NOT_FOUND');

      const data = snap.data();
      if (data.status === 'closed') throw new Error('RAID_CLOSED');

      const mainList = Array.isArray(data.mainList) ? [...data.mainList] : [];
      const remainingWaitlist = [];
      const promotedPlayers = [];

      for (const player of (data.waitlist || [])) {
        if (selectedIds.has(player.userId) && mainList.length < data.capacity) {
          mainList.push(player);
          promotedPlayers.push(player);
        } else {
          remainingWaitlist.push(player);
        }
      }

      tx.update(raidRef, sanitizeData({ mainList, waitlist: remainingWaitlist }));
      return {
        updatedData: { ...data, mainList, waitlist: remainingWaitlist },
        promotedPlayers
      };
    }).catch(err => ({ error: err.message }));

    if (result.error) {
      return interaction.editReply({ content: '❌ 操作失敗，報團可能已關閉或不存在。', components: [] });
    }

    const { updatedData, promotedPlayers } = result;
    await updateRaidPanelMessage(client, raidId, updatedData);

    // 私訊通知被團長錄取為正取的成員
    const guildId = interaction.guildId || process.env.GUILD_ID;
    const jumpUrl = `https://discord.com/channels/${guildId}/${updatedData.channelId}/${updatedData.messageId}`;

    for (const p of promotedPlayers) {
      const { member } = await resolveGuildAndMember(client, p.userId);
      await safeSendDM(member, {
        content:
          `⭕ **正取錄取通知！**\n` +
          `團長 <@${updatedData.leaderId}> 已將您錄取為 **「${updatedData.title}」** 的 **正取團員**！\n` +
          `• **出團時間**：${updatedData.time}\n` +
          `• **登記資料**：${p.roleInfo || '無'}\n` +
          `👉 **[點此查看報團面板](${jumpUrl})**`
      });
      if (promotedPlayers.length > 1) await sleep(LIMITS.DM_BATCH_DELAY_MS);
    }

    const mentions = promotedPlayers.map(p => `<@${p.userId}>`).join('、');
    return interaction.editReply({
      content: promotedPlayers.length > 0
        ? `⭕ **已錄取正取**：${mentions}（已同步私訊通知錄取結果）`
        : '⚠️ 沒有成員被移入正取（可能正取人數已達上限）。',
      components: []
    });
  }

  // B. 團長移除人員
  if (action === 'raid_kick_select') {
    const result = await client.db.runTransaction(async (tx) => {
      const snap = await tx.get(raidRef);
      if (!snap.exists) throw new Error('RAID_NOT_FOUND');

      const data = snap.data();
      const mainList = (data.mainList || []).filter(p => !selectedIds.has(p.userId));
      const waitlist = (data.waitlist || []).filter(p => !selectedIds.has(p.userId));

      tx.update(raidRef, sanitizeData({ mainList, waitlist }));
      return { updatedData: { ...data, mainList, waitlist } };
    }).catch(err => ({ error: err.message }));

    if (result.error) {
      return interaction.editReply({ content: '❌ 找不到此報團資料。', components: [] });
    }

    await updateRaidPanelMessage(client, raidId, result.updatedData);

    const removedMentions = Array.from(selectedIds).map(id => `<@${id}>`).join('、');
    return interaction.editReply({
      content: `🗑️ 已將 ${removedMentions} 從本次報團名單中移除。`,
      components: []
    });
  }
}

/**
 * 處理所有報團相關表單送出（ModalSubmit 第一時間必須 deferReply）
 */
async function handleModalSubmit(interaction, client) {
  await interaction.deferReply({ ephemeral: true });
  const { customId } = interaction;

  // A. 建立新報團表單 (/開團)
  if (customId === 'raid_create_modal') {
    const title = interaction.fields.getTextInputValue('raid_title').trim();
    const time = interaction.fields.getTextInputValue('raid_time').trim();
    const rawCap = parseInt(interaction.fields.getTextInputValue('raid_capacity').trim(), 10);
    const note = interaction.fields.getTextInputValue('raid_note')?.trim() || '無';

    if (isNaN(rawCap) || rawCap < 1 || rawCap > LIMITS.MAX_RAID_SLOTS) {
      return interaction.editReply({
        content: `❌ 突襲王人數必須為 **1 ～ ${LIMITS.MAX_RAID_SLOTS}** 之間的純數字，請重新開團。`
      });
    }

    const raidRef = client.db.collection('raids').doc();
    const raidData = {
      raidId: raidRef.id,
      channelId: interaction.channel.id,
      messageId: '',
      leaderId: interaction.user.id,
      title,
      time,
      capacity: rawCap,
      note,
      status: 'open',
      mainList: [],
      waitlist: [],
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    };

    const payload = buildRaidMessagePayload(raidRef.id, raidData);
    const sentMsg = await interaction.channel.send(payload);

    raidData.messageId = sentMsg.id;
    await raidRef.set(sanitizeData(raidData));

    return interaction.editReply({
      content: `✅ 報團面板 **「${title}」** 已建立完成！`
    });
  }

  // B. 玩家填寫報名資料送出 -> 一律進入「備取名單」（若已在正取則原地更新資料）
  if (customId.startsWith('raid_signup_modal:')) {
    const raidId = customId.split(':')[1];
    const roleInfo = interaction.fields.getTextInputValue('player_role_info').trim();
    const playerNote = interaction.fields.getTextInputValue('player_note')?.trim() || '';

    const raidRef = client.db.collection('raids').doc(raidId);

    const txResult = await client.db.runTransaction(async (tx) => {
      const snap = await tx.get(raidRef);
      if (!snap.exists) throw new Error('RAID_NOT_FOUND');

      const data = snap.data();
      if (data.status === 'closed') throw new Error('RAID_CLOSED');

      const mainList = Array.isArray(data.mainList) ? [...data.mainList] : [];
      let waitlist = Array.isArray(data.waitlist) ? [...data.waitlist] : [];

      const entry = {
        userId: interaction.user.id,
        roleInfo,
        note: playerNote,
        joinedAt: Date.now()
      };

      const mainIdx = mainList.findIndex(p => p.userId === interaction.user.id);
      let statusType = 'waitlist';

      if (mainIdx !== -1) {
        // 已是正取成員，原地更新職業等級資料
        mainList[mainIdx] = entry;
        statusType = 'main_updated';
      } else {
        // 進入或更新備取名單
        waitlist = waitlist.filter(p => p.userId !== interaction.user.id);
        waitlist.push(entry);
        statusType = 'waitlist';
      }

      tx.update(raidRef, sanitizeData({ mainList, waitlist }));
      return {
        updatedData: { ...data, mainList, waitlist },
        statusType
      };
    }).catch(err => ({ error: err.message }));

    if (txResult.error === 'RAID_NOT_FOUND') {
      return interaction.editReply({ content: '❌ 找不到此報團資料，可能已被刪除。' });
    }
    if (txResult.error === 'RAID_CLOSED') {
      return interaction.editReply({ content: '🔒 此團已經結束開團，無法再報名。' });
    }

    await updateRaidPanelMessage(client, raidId, txResult.updatedData);

    const replyMsg = txResult.statusType === 'main_updated'
      ? `✅ 已為您更新正取登記資料（**${roleInfo}**）。`
      : `⏳ **登記完成！** 您已列入 **備取名單**（登記資料：**${roleInfo}**），待團長打 ⭕ 錄取後將私訊通知您！`;

    return interaction.editReply({ content: replyMsg });
  }

  // C. 團長點名資料送出 -> 有正取空位直接列入正取，滿員則排入備取
  if (customId.startsWith('raid_rollcall_modal:')) {
    const [, raidId, targetUserId] = customId.split(':');
    const roleInfo = interaction.fields.getTextInputValue('player_role_info').trim();
    const playerNote = interaction.fields.getTextInputValue('player_note')?.trim() || '';

    const raidRef = client.db.collection('raids').doc(raidId);

    const txResult = await client.db.runTransaction(async (tx) => {
      const snap = await tx.get(raidRef);
      if (!snap.exists) throw new Error('RAID_NOT_FOUND');

      const data = snap.data();
      if (data.status === 'closed') throw new Error('RAID_CLOSED');

      let mainList = Array.isArray(data.mainList) ? [...data.mainList] : [];
      let waitlist = Array.isArray(data.waitlist) ? [...data.waitlist] : [];

      const wasInMain = mainList.some(p => p.userId === targetUserId);
      mainList = mainList.filter(p => p.userId !== targetUserId);
      waitlist = waitlist.filter(p => p.userId !== targetUserId);

      const entry = {
        userId: targetUserId,
        roleInfo,
        note: playerNote ? `${playerNote}・點名` : '團長點名',
        joinedAt: Date.now()
      };

      let placement = 'main';
      if (wasInMain || mainList.length < data.capacity) {
        mainList.push(entry);
        placement = 'main';
      } else {
        waitlist.push(entry);
        placement = 'waitlist';
      }

      tx.update(raidRef, sanitizeData({ mainList, waitlist }));
      return {
        updatedData: { ...data, mainList, waitlist },
        placement
      };
    }).catch(err => ({ error: err.message }));

    if (txResult.error === 'RAID_NOT_FOUND') {
      return interaction.editReply({ content: '❌ 找不到此報團資料。' });
    }
    if (txResult.error === 'RAID_CLOSED') {
      return interaction.editReply({ content: '🔒 此團已經結束開團。' });
    }

    await updateRaidPanelMessage(client, raidId, txResult.updatedData);

    const placementText = txResult.placement === 'main' ? '✅ 正取名單' : '⏳ 備取名單（正取已滿）';
    return interaction.editReply({
      content: `📋 **團長點名完成！** 已將 <@${targetUserId}>（**${roleInfo}**）加入 **${placementText}**。`
    });
  }

  // D. 團長輸入集合頻道並私訊通知所有正取團員
  if (customId.startsWith('raid_notify_modal:')) {
    const raidId = customId.split(':')[1];
    const gatherChannel = interaction.fields.getTextInputValue('gather_channel').trim();

    const raidRef = client.db.collection('raids').doc(raidId);
    const raidSnap = await raidRef.get();
    if (!raidSnap.exists) {
      return interaction.editReply({ content: '❌ 找不到此報團資料。' });
    }

    const raidData = raidSnap.data();
    const mainList = Array.isArray(raidData.mainList) ? raidData.mainList : [];
    if (mainList.length === 0) {
      return interaction.editReply({ content: '⚠️ 目前正取名單尚無成員，無需發送集合通知。' });
    }

    const guildId = interaction.guildId || process.env.GUILD_ID;
    const jumpUrl = `https://discord.com/channels/${guildId}/${raidData.channelId}/${raidData.messageId}`;

    let successCount = 0;
    for (const player of mainList) {
      const { member: target } = await resolveGuildAndMember(client, player.userId);
      const sent = await safeSendDM(target, {
        content:
          `📢 **出團集合通知！**\n` +
          `團長 <@${raidData.leaderId}> 正在呼叫 **「${raidData.title}」** 的正取團員準備集合！\n` +
          `• **集合頻道 / 地點**：**${gatherChannel}**\n` +
          `• **預計時間**：${raidData.time}\n` +
          `• **您的登記資料**：${player.roleInfo || '無'}\n` +
          `👉 **[點此跳轉回報團面板](${jumpUrl})**`
      });
      if (sent) successCount++;
      await sleep(LIMITS.DM_BATCH_DELAY_MS);
    }

    return interaction.editReply({
      content:
        `📢 **已通知團員集合！**\n` +
        `• **集合頻道**：${gatherChannel}\n` +
        `• **私訊送達**：**${successCount} / ${mainList.length}** 位正取成員`
    });
  }
}

/**
 * 輔助函式：重新渲染主頻道的報團面板訊息
 */
async function updateRaidPanelMessage(client, raidId, updatedData) {
  const channel = await client.channels.fetch(updatedData.channelId).catch(() => null);
  if (channel && updatedData.messageId) {
    const raidMsg = await channel.messages.fetch(updatedData.messageId).catch(() => null);
    if (raidMsg) {
      await raidMsg.edit(buildRaidMessagePayload(raidId, updatedData));
    }
  }
}

module.exports = {
  handleButton,
  handleUserSelectMenu,
  handleStringSelectMenu,
  handleModalSubmit
};
