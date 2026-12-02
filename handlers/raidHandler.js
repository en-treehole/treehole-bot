const admin = require('firebase-admin');
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits
} = require('discord.js');
const { LIMITS } = require('../config/constants');
const { sanitizeData } = require('../utils/firestoreHelper');
const { resolveGuildAndMember, safeSendDM, sleep } = require('../utils/discordHelper');

/**
 * 渲染報團面板 Embed 與按鈕（確保 ActionRow 不超過 5 排）
 */
function buildRaidMessagePayload(raidId, raidData) {
  const isClosed = raidData.status === 'closed';
  const mainList = Array.isArray(raidData.mainList) ? raidData.mainList : [];
  const waitlist = Array.isArray(raidData.waitlist) ? raidData.waitlist : [];

  const mainText = mainList.length > 0
    ? mainList.map((p, idx) => `\`${idx + 1}.\` <@${p.userId}> (${p.displayName})`).join('\n')
    : '（目前尚無成員報名）';

  const waitText = waitlist.length > 0
    ? waitlist.map((p, idx) => `\`後${idx + 1}.\` <@${p.userId}> (${p.displayName})`).join('\n')
    : '（無候補）';

  const embed = new EmbedBuilder()
    .setColor(isClosed ? 0x95A5A6 : 0x3498DB)
    .setTitle(`${isClosed ? '🔒 [已結團] ' : '⚔️ '}${raidData.title}`.substring(0, LIMITS.TITLE_MAX))
    .addFields(
      { name: '👑 團長', value: `<@${raidData.leaderId}>`, inline: true },
      { name: '⏰ 出團時間', value: raidData.time, inline: true },
      { name: '👥 正取人數', value: `**${mainList.length} / ${raidData.capacity}** 人`, inline: true },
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
      .setCustomId(`raid_notify:${raidId}`)
      .setLabel('📢 一鍵私訊通知本團')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`raid_close:${raidId}`)
      .setLabel('🗑️ 結團 / 關閉')
      .setStyle(ButtonStyle.Danger)
  );

  return {
    embeds: [embed],
    components: [playerRow, leaderRow]
  };
}

/**
 * 處理開團表單送出（ModalSubmit 第一時間必須 deferReply）
 */
async function handleModalSubmit(interaction, client) {
  await interaction.deferReply({ ephemeral: true });

  const title = interaction.fields.getTextInputValue('raid_title').trim();
  const time = interaction.fields.getTextInputValue('raid_time').trim();
  const rawCap = parseInt(interaction.fields.getTextInputValue('raid_capacity').trim(), 10);
  const note = interaction.fields.getTextInputValue('raid_note')?.trim() || '無';

  if (isNaN(rawCap) || rawCap < 1 || rawCap > LIMITS.MAX_RAID_SLOTS) {
    return interaction.editReply({
      content: `❌ 正取人數上限必須為 **1 ～ ${LIMITS.MAX_RAID_SLOTS}** 之間的純數字，請重新開團。`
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

  await interaction.editReply({
    content: `✅ 報團面板 **「${title}」** 已建立完成！`
  });
}

/**
 * 處理報團面板按鈕
 */
async function handleButton(interaction, client) {
  const [action, raidId] = interaction.customId.split(':');
  await interaction.deferReply({ ephemeral: true });

  const raidRef = client.db.collection('raids').doc(raidId);
  const raidSnap = await raidRef.get();
  if (!raidSnap.exists) {
    return interaction.editReply({ content: '❌ 找不到此報團資料，可能已被刪除。' });
  }

  const raidData = raidSnap.data();

  // 1. 玩家點擊「報名正取」或「登記候補」（使用 Firestore Transaction 防止併發超收）
  if (action === 'raid_join' || action === 'raid_waitlist') {
    if (raidData.status === 'closed') {
      return interaction.editReply({ content: '🔒 此團已經結團關閉，無法再報名。' });
    }

    const forceWaitlist = action === 'raid_waitlist';
    const { member } = await resolveGuildAndMember(client, interaction.user.id);
    const displayName = member?.displayName || interaction.user.username;

    const { updatedData, placement } = await client.db.runTransaction(async (tx) => {
      const snap = await tx.get(raidRef);
      const data = snap.data();

      let mainList = Array.isArray(data.mainList) ? [...data.mainList] : [];
      let waitlist = Array.isArray(data.waitlist) ? [...data.waitlist] : [];

      mainList = mainList.filter(p => p.userId !== interaction.user.id);
      waitlist = waitlist.filter(p => p.userId !== interaction.user.id);

      const entry = {
        userId: interaction.user.id,
        displayName,
        joinedAt: Date.now()
      };

      let resultPlacement = 'main';
      if (!forceWaitlist && mainList.length < data.capacity) {
        mainList.push(entry);
        resultPlacement = 'main';
      } else {
        waitlist.push(entry);
        resultPlacement = 'waitlist';
      }

      tx.update(raidRef, sanitizeData({ mainList, waitlist }));
      return {
        updatedData: { ...data, mainList, waitlist },
        placement: resultPlacement
      };
    });

    await interaction.message.edit(buildRaidMessagePayload(raidId, updatedData));

    const statusMsg = placement === 'main'
      ? '✅ 報名成功！您已進入 **正取名單**。'
      : '⏳ 您已進入 **候補名單**，若有正取釋出名額將自動遞補並私訊通知您！';

    return interaction.editReply({ content: statusMsg });
  }

  // 2. 玩家點擊「取消報名」（含候補第一順位自動遞補邏輯）
  if (action === 'raid_leave') {
    if (raidData.status === 'closed') {
      return interaction.editReply({ content: '🔒 此團已結團關閉。' });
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

  // 3. 團長權限驗證
  const { member: actorMember } = await resolveGuildAndMember(client, interaction.user.id);
  const isLeader = interaction.user.id === raidData.leaderId;
  const isAdmin = actorMember?.permissions.has(PermissionFlagsBits.ManageMessages);

  if (!isLeader && !isAdmin) {
    return interaction.editReply({ content: '❌ 僅限本團團長或管理員可執行此操作。' });
  }

  // 4. 團長點擊「📢 一鍵私訊通知本團」
  if (action === 'raid_notify') {
    const mainList = Array.isArray(raidData.mainList) ? raidData.mainList : [];
    if (mainList.length === 0) {
      return interaction.editReply({ content: '⚠️ 目前正取名單尚無成員，無需發送通知。' });
    }

    let successCount = 0;
    for (const player of mainList) {
      const { member: target } = await resolveGuildAndMember(client, player.userId);
      const sent = await safeSendDM(target, {
        content:
          `📢 **出團集合提醒！**\n` +
          `團長 <@${raidData.leaderId}> 正在呼叫 **「${raidData.title}」** 的正取成員準備集合！\n` +
          `• **預計時間**：${raidData.time}\n` +
          `👉 **[點此跳轉回報團面板](${interaction.message.url})**`
      });
      if (sent) successCount++;
      await sleep(LIMITS.DM_BATCH_DELAY_MS);
    }

    return interaction.editReply({
      content: `📢 已發送集合私訊通知！（成功送達 **${successCount} / ${mainList.length}** 位正取成員）`
    });
  }

  // 5. 團長點擊「🗑️ 結團 / 關閉」
  if (action === 'raid_close') {
    await raidRef.update(sanitizeData({
      status: 'closed',
      closedAt: admin.firestore.FieldValue.serverTimestamp()
    }));

    const closedData = { ...raidData, status: 'closed' };
    await interaction.message.edit(buildRaidMessagePayload(raidId, closedData));

    return interaction.editReply({ content: '🔒 此報團面板已正式結團並鎖定名單。' });
  }
}

module.exports = {
  handleModalSubmit,
  handleButton
};
