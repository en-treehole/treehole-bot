const admin = require('firebase-admin');
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  PermissionFlagsBits
} = require('discord.js');
const { LIMITS } = require('../config/constants');
const { sanitizeData } = require('../utils/firestoreHelper');
const { resolveGuildAndMember, safeSendDM, sleep } = require('../utils/discordHelper');

/**
 * 格式化單筆報名顯示文字
 */
function formatPlayerLine(player, prefix) {
  const infoText = player.roleInfo ? ` — **${player.roleInfo}**` : '';
  const noteText = player.note ? ` (${player.note})` : '';
  return `\`${prefix}\` <@${player.userId}>${infoText}${noteText}`;
}

/**
 * 渲染報團面板 Embed 與按鈕（確保 ActionRow 不超過 5 排）
 */
function buildRaidMessagePayload(raidId, raidData) {
  const isClosed = raidData.status === 'closed';
  const mainList = Array.isArray(raidData.mainList) ? raidData.mainList : [];
  const waitlist = Array.isArray(raidData.waitlist) ? raidData.waitlist : [];

  const mainText = mainList.length > 0
    ? mainList.map((p, idx) => formatPlayerLine(p, `${idx + 1}.`)).join('\n')
    : '（目前尚無成員報名）';

  const waitText = waitlist.length > 0
    ? waitlist.map((p, idx) => formatPlayerLine(p, `後${idx + 1}.`)).join('\n')
    : '（無候補）';

  const embed = new EmbedBuilder()
    .setColor(isClosed ? 0x95A5A6 : 0x3498DB)
    .setTitle(`${isClosed ? '🔒 [已結束] ' : '⚔️ '}${raidData.title}`.substring(0, LIMITS.TITLE_MAX))
    .addFields(
      { name: '👑 團長', value: `<@${raidData.leaderId}>`, inline: true },
      { name: '⏰ 出團時間', value: raidData.time, inline: true },
      { name: '👥 突襲王人數', value: `**${mainList.length} / ${raidData.capacity}** 人`, inline: true },
      { name: '📝 備註 / 需求', value: raidData.note || '無', inline: false },
      { name: `✅ 正取名單 (${mainList.length}/${raidData.capacity})`, value: mainText, inline: false },
      { name: `⏳ 候補名單 (${waitlist.length})`, value: waitText, inline: false }
    )
    .setFooter({ text: `團號：${raidId}` })
    .setTimestamp();

  if (isClosed) {
    return { embeds: [embed], components: [] };
  }

  const playerRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`raid_join:${raidId}`)
      .setLabel('⚔️ 報名正取')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`raid_waitlist:${raidId}`)
      .setLabel('⏳ 登記候補')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`raid_leave:${raidId}`)
      .setLabel('❌ 取消報名')
      .setStyle(ButtonStyle.Secondary)
  );

  const leaderRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`raid_rollcall:${raidId}:${raidData.leaderId}`)
      .setLabel('📋 團長點名')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`raid_notify:${raidId}:${raidData.leaderId}`)
      .setLabel('📢 通知團員集合')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`raid_close:${raidId}:${raidData.leaderId}`)
      .setLabel('🗑️ 結束開團')
      .setStyle(ButtonStyle.Danger)
  );

  return {
    embeds: [embed],
    components: [playerRow, leaderRow]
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
 * 處理按鈕互動
 * ⚠️ 注意：凡需彈出 Modal 的按鈕（報名、候補、通知團員集合），絕對不可事先 deferReply
 */
async function handleButton(interaction, client) {
  const parts = interaction.customId.split(':');
  const action = parts[0];
  const raidId = parts[1];
  const leaderId = parts[2];

  // 1. 玩家點擊「報名正取」或「登記候補」-> 直接彈出乾淨的報名資料表單（無灰色預設字）
  if (action === 'raid_join' || action === 'raid_waitlist') {
    const modeFlag = action === 'raid_waitlist' ? 'wait' : 'main';
    const modal = new ModalBuilder()
      .setCustomId(`raid_join_modal:${raidId}:${modeFlag}`)
      .setTitle((modeFlag === 'wait' ? '⏳ 填寫候補報名資料' : '⚔️ 填寫報團資料').substring(0, LIMITS.TITLE_MAX));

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

    await interaction.showModal(modal);
    return;
  }

  // 2. 團長點擊「📢 通知團員集合」-> 直接彈出集合頻道輸入表單（無灰色預設字）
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

  // 3. 團長點擊「📋 團長點名」-> 彈出伺服器成員複選選單（直接幫常駐人員報名）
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
        .setPlaceholder('選擇要直接加入報名的成員（可複選）')
        .setMinValues(1)
        .setMaxValues(10)
    );

    return interaction.reply({
      content: '📋 **團長點名**：請從下方選單選擇要直接加入名單的成員（可一次勾選多位）：',
      components: [userSelectRow],
      ephemeral: true
    });
  }

  // 以下按鈕不彈出 Modal，第一時間 deferReply
  await interaction.deferReply({ ephemeral: true });

  const raidRef = client.db.collection('raids').doc(raidId);
  const raidSnap = await raidRef.get();
  if (!raidSnap.exists) {
    return interaction.editReply({ content: '❌ 找不到此報團資料，可能已被刪除。' });
  }

  const raidData = raidSnap.data();

  // 4. 玩家點擊「❌ 取消報名」（含候補第一順位自動遞補邏輯）
  if (action === 'raid_leave') {
    if (raidData.status === 'closed') {
      return interaction.editReply({ content: '🔒 此團已經結束開團。' });
    }

    let promotedUserId = null;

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

      if (wasInMain && mainList.length < data.capacity && waitlist.length > 0) {
        const nextPlayer = waitlist.shift();
        mainList.push(nextPlayer);
        promotedUserId = nextPlayer.userId;
      }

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

    if (promotedUserId) {
      const { member: promotedMember } = await resolveGuildAndMember(client, promotedUserId);
      await safeSendDM(promotedMember, {
        content:
          `🎉 **候補遞補通知！**\n` +
          `報團活動 **「${updatedData.title}」**（時間：${updatedData.time}）有正取成員退出，您已自動遞補進入 **正取名單**！\n` +
          `👉 [點此查看報團面板](${interaction.message.url})`
      });
    }

    return interaction.editReply({ content: '✅ 已為您取消本次報團登記。' });
  }

  // 5. 團長點擊「🗑️ 結束開團」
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
 */
async function handleUserSelectMenu(interaction, client) {
  await interaction.deferUpdate();

  const raidId = interaction.customId.split(':')[1];
  const selectedUsers = Array.from(interaction.users.values());
  const raidRef = client.db.collection('raids').doc(raidId);

  const result = await client.db.runTransaction(async (tx) => {
    const snap = await tx.get(raidRef);
    if (!snap.exists) throw new Error('RAID_NOT_FOUND');

    const data = snap.data();
    if (data.status === 'closed') throw new Error('RAID_CLOSED');

    const mainList = Array.isArray(data.mainList) ? [...data.mainList] : [];
    const waitlist = Array.isArray(data.waitlist) ? [...data.waitlist] : [];

    const addedMain = [];
    const addedWait = [];
    const skipped = [];

    for (const user of selectedUsers) {
      if (user.bot) continue;

      const alreadyExists =
        mainList.some(p => p.userId === user.id) ||
        waitlist.some(p => p.userId === user.id);

      if (alreadyExists) {
        skipped.push(`<@${user.id}>`);
        continue;
      }

      const member = interaction.guild?.members.cache.get(user.id);
      const displayName = member?.displayName || user.username;

      const entry = {
        userId: user.id,
        roleInfo: displayName,
        note: '團長點名',
        joinedAt: Date.now()
      };

      if (mainList.length < data.capacity) {
        mainList.push(entry);
        addedMain.push(`<@${user.id}>`);
      } else {
        waitlist.push(entry);
        addedWait.push(`<@${user.id}>`);
      }
    }

    tx.update(raidRef, sanitizeData({ mainList, waitlist }));
    return {
      updatedData: { ...data, mainList, waitlist },
      addedMain,
      addedWait,
      skipped
    };
  }).catch(err => ({ error: err.message }));

  if (result.error === 'RAID_NOT_FOUND') {
    return interaction.editReply({ content: '❌ 找不到此報團資料。', components: [] });
  }
  if (result.error === 'RAID_CLOSED') {
    return interaction.editReply({ content: '🔒 此團已經結束開團，無法點名加入。', components: [] });
  }

  const { updatedData, addedMain, addedWait, skipped } = result;

  // 更新主頻道報團面板
  const channel = await client.channels.fetch(updatedData.channelId).catch(() => null);
  if (channel && updatedData.messageId) {
    const raidMsg = await channel.messages.fetch(updatedData.messageId).catch(() => null);
    if (raidMsg) {
      await raidMsg.edit(buildRaidMessagePayload(raidId, updatedData));
    }
  }

  const summaryLines = ['✅ **團長點名處理完成！**'];
  if (addedMain.length > 0) summaryLines.push(`• **已加入正取**：${addedMain.join('、')}`);
  if (addedWait.length > 0) summaryLines.push(`• **正取已滿，排入候補**：${addedWait.join('、')}`);
  if (skipped.length > 0) summaryLines.push(`• **已在名單中（略過）**：${skipped.join('、')}`);

  return interaction.editReply({
    content: summaryLines.join('\n'),
    components: []
  });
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

  // B. 玩家填寫報名資料送出 (raid_join_modal:<raidId>:<main|wait>)
  if (customId.startsWith('raid_join_modal:')) {
    const [, raidId, modeFlag] = customId.split(':');
    const forceWaitlist = modeFlag === 'wait';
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

      mainList = mainList.filter(p => p.userId !== interaction.user.id);
      waitlist = waitlist.filter(p => p.userId !== interaction.user.id);

      const entry = {
        userId: interaction.user.id,
        roleInfo,
        note: playerNote,
        joinedAt: Date.now()
      };

      let placement = 'main';
      if (!forceWaitlist && mainList.length < data.capacity) {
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
      return interaction.editReply({ content: '❌ 找不到此報團資料，可能已被刪除。' });
    }
    if (txResult.error === 'RAID_CLOSED') {
      return interaction.editReply({ content: '🔒 此團已經結束開團，無法再報名。' });
    }

    const { updatedData, placement } = txResult;

    // 更新主頻道報團面板
    const channel = await client.channels.fetch(updatedData.channelId).catch(() => null);
    if (channel && updatedData.messageId) {
      const raidMsg = await channel.messages.fetch(updatedData.messageId).catch(() => null);
      if (raidMsg) {
        await raidMsg.edit(buildRaidMessagePayload(raidId, updatedData));
      }
    }

    const statusMsg = placement === 'main'
      ? `✅ 報名成功！您已進入 **正取名單**（登記資料：**${roleInfo}**）。`
      : `⏳ 您已進入 **候補名單**（登記資料：**${roleInfo}**），若有正取釋出名額將自動遞補並私訊通知您！`;

    return interaction.editReply({ content: statusMsg });
  }

  // C. 團長輸入集合頻道並發送私訊通知 (raid_notify_modal:<raidId>)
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

module.exports = {
  handleButton,
  handleUserSelectMenu,
  handleModalSubmit
};
