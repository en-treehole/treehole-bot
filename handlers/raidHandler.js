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

const CHECKLIST_PAGE_SIZE = 8;

/**
 * 格式化單筆成員顯示文字
 */
function formatPlayerLine(player, icon, index) {
  const infoText = player.roleInfo ? ` — **${player.roleInfo}**` : '';
  const noteText = player.note ? ` (${player.note})` : '';
  return `${icon} \`${index}.\` <@${player.userId}>${infoText}${noteText}`;
}

/**
 * 渲染主頻道的報團面板 Embed 與按鈕（共 3 排 ActionRow，符合上限 5 排規範）
 */
function buildRaidMessagePayload(raidId, raidData) {
  const isClosed = raidData.status === 'closed';
  const mainList = Array.isArray(raidData.mainList) ? raidData.mainList : [];
  const waitlist = Array.isArray(raidData.waitlist) ? raidData.waitlist : [];

  const mainText = mainList.length > 0
    ? mainList.map((p, idx) => formatPlayerLine(p, '⭕', idx + 1)).join('\n')
    : '（尚未錄取正取成員，請由團長打 ⭕ 錄取或回覆字卡點名）';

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
    .setFooter({ text: `團號：${raidId} ｜ 團長可直接「回覆」此卡片並 @成員 遊戲ID/職業/等級 快速排入正取` })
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

  // 第 2 排：團長編組管理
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
 * 渲染團長專屬「單人逐一點選打勾（⬜ / ⭕）」控制台
 */
function buildPromoteChecklistPayload(raidId, raidData, page = 0, alertText = '') {
  const mainList = Array.isArray(raidData.mainList) ? raidData.mainList : [];
  const waitlist = Array.isArray(raidData.waitlist) ? raidData.waitlist : [];

  const allApplicants = [
    ...mainList.map(p => ({ ...p, isMain: true })),
    ...waitlist.map(p => ({ ...p, isMain: false }))
  ];

  const totalPages = Math.max(1, Math.ceil(allApplicants.length / CHECKLIST_PAGE_SIZE));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const startIdx = safePage * CHECKLIST_PAGE_SIZE;
  const pageItems = allApplicants.slice(startIdx, startIdx + CHECKLIST_PAGE_SIZE);

  const listPreview = pageItems.map((p, idx) => {
    const num = startIdx + idx + 1;
    const statusBadge = p.isMain ? '⭕ **[正取]**' : '⬜ **[備取]**';
    const noteStr = p.note ? ` (${p.note})` : '';
    return `\`${num}.\` ${statusBadge} <@${p.userId}> — **${p.roleInfo || '未填寫'}**${noteStr}`;
  }).join('\n');

  const headerLines = [
    alertText ? `> ${alertText}\n` : '',
    `⭕ **正取點選控制台**（目前正取：**${mainList.length} / ${raidData.capacity}** 人，第 ${safePage + 1}/${totalPages} 頁）`,
    '點擊下方個人按鈕即可**單獨切換「⭕ 錄取正取 / ⬜ 退回備取」**：\n',
    listPreview || '（目前尚無任何報名人員）'
  ].filter(Boolean).join('\n');

  const rows = [];

  for (let i = 0; i < pageItems.length; i += 2) {
    const row = new ActionRowBuilder();
    const chunk = pageItems.slice(i, i + 2);

    for (const person of chunk) {
      const prefix = person.isMain ? '⭕' : '⬜';
      const shortRole = (person.roleInfo || '未填寫').substring(0, 18);
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`raid_toggle:${raidId}:${person.userId}:${safePage}`)
          .setLabel(`${prefix} ${shortRole}`.substring(0, 80))
          .setStyle(person.isMain ? ButtonStyle.Success : ButtonStyle.Secondary)
      );
    }
    rows.push(row);
  }

  const controlRow = new ActionRowBuilder();
  if (totalPages > 1) {
    controlRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`raid_page:${raidId}:${safePage - 1}`)
        .setLabel('◀️ 上一頁')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(safePage === 0),
      new ButtonBuilder()
        .setCustomId(`raid_page:${raidId}:${safePage + 1}`)
        .setLabel('▶️ 下一頁')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(safePage >= totalPages - 1)
    );
  }

  controlRow.addComponents(
    new ButtonBuilder()
      .setCustomId(`raid_admit_dm:${raidId}`)
      .setLabel('📩 私訊通知正取錄取')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(mainList.length === 0)
  );

  rows.push(controlRow);

  return {
    content: headerLines,
    components: rows
  };
}

/**
 * 檢查是否為團長或管理員（支援 Interaction 與 Message 兩種來源）
 */
function hasLeaderPermission(actorUserId, actorMember, leaderId) {
  if (actorUserId === leaderId) return true;
  return Boolean(actorMember?.permissions?.has(PermissionFlagsBits.ManageMessages));
}

/**
 * 產生乾淨無灰字的成員資料填寫表單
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
 * 【新功能 1】團長「回覆 (Reply)」報團字卡並 @某某 遊戲名稱/職業/等級 -> 直接寫入正取名單
 * 回傳 true 代表此訊息屬於報團點名並已處理完成；回傳 false 代表一般回覆訊息
 */
async function processReplyRollCall(message, client) {
  const refMessageId = message.reference?.messageId;
  if (!refMessageId) return false;

  // 查詢被回覆的訊息是否為本系統建立的報團字卡
  const querySnap = await client.db
    .collection('raids')
    .where('messageId', '==', refMessageId)
    .limit(1)
    .get();

  if (querySnap.empty) return false;

  const raidDoc = querySnap.docs[0];
  const raidId = raidDoc.id;
  const raidData = raidDoc.data();

  // 若回覆者不是團長或管理員，不當作點名指令（交由一般 @ 通知流程處理）
  if (!hasLeaderPermission(message.author.id, message.member, raidData.leaderId)) {
    return false;
  }

  if (raidData.status === 'closed') {
    const warnMsg = await message.reply('🔒 此報團活動已結束，無法再點名加入。').catch(() => null);
    if (warnMsg) setTimeout(() => warnMsg.delete().catch(() => {}), 5000);
    return true;
  }

  // 逐行解析「@某某 遊戲名稱/職業/等級」
  const lines = message.content.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const entriesToApply = [];
  const mentionRegex = /<@!?(\d+)>/g;

  for (const line of lines) {
    const userIds = [];
    let match;
    mentionRegex.lastIndex = 0;
    while ((match = mentionRegex.exec(line)) !== null) {
      userIds.push(match[1]);
    }
    if (userIds.length === 0) continue;

    const cleanRoleInfo = line.replace(/<@!?\d+>/g, '').trim();

    for (const uid of userIds) {
      const targetUser = message.mentions.users.get(uid);
      if (!targetUser || targetUser.bot) continue;

      const targetMember = message.guild.members.cache.get(uid)
        || await message.guild.members.fetch(uid).catch(() => null);
      const fallbackName = targetMember?.displayName || targetUser.username;

      entriesToApply.push({
        userId: uid,
        roleInfo: cleanRoleInfo || fallbackName,
        note: '團長點名',
        joinedAt: Date.now()
      });
    }
  }

  if (entriesToApply.length === 0) return false;

  // 使用 Transaction 安全寫入正取名單
  const txResult = await client.db.runTransaction(async (tx) => {
    const snap = await tx.get(raidDoc.ref);
    const data = snap.data();
    let mainList = Array.isArray(data.mainList) ? [...data.mainList] : [];
    let waitlist = Array.isArray(data.waitlist) ? [...data.waitlist] : [];

    const admittedPlayers = [];
    const overflowPlayers = [];

    for (const entry of entriesToApply) {
      const existingMainIdx = mainList.findIndex(p => p.userId === entry.userId);
      waitlist = waitlist.filter(p => p.userId !== entry.userId);

      if (existingMainIdx !== -1) {
        // 已在正取：直接更新最新角色資料
        mainList[existingMainIdx] = entry;
        admittedPlayers.push(entry);
      } else if (mainList.length < data.capacity) {
        // 尚有正取名額：直接排入正取
        mainList.push(entry);
        admittedPlayers.push(entry);
      } else {
        // 正取已額滿：記錄超額人員以便提醒團長
        overflowPlayers.push(entry);
      }
    }

    tx.update(raidDoc.ref, sanitizeData({ mainList, waitlist }));
    return {
      updatedData: { ...data, mainList, waitlist },
      admittedPlayers,
      overflowPlayers
    };
  });

  // 更新主頻道報團字卡
  await updateRaidPanelMessage(client, raidId, txResult.updatedData);

  // 私訊通知剛被點名排入正取的成員
  const jumpUrl = `https://discord.com/channels/${message.guild.id}/${txResult.updatedData.channelId}/${txResult.updatedData.messageId}`;
  for (const p of txResult.admittedPlayers) {
    if (p.userId === message.author.id) continue; // 團長點自己無需發私訊
    const { member } = await resolveGuildAndMember(client, p.userId);
    await safeSendDM(member, {
      content:
        `⭕ **正取點名通知！**\n` +
        `團長 <@${txResult.updatedData.leaderId}> 已將您直接排入 **「${txResult.updatedData.title}」** 的 **正取名單**！\n` +
        `• **出團時間**：${txResult.updatedData.time}\n` +
        `• **登記資料**：${p.roleInfo}\n` +
        `👉 **[點此查看報團字卡](${jumpUrl})**`
    });
    if (txResult.admittedPlayers.length > 1) await sleep(LIMITS.DM_BATCH_DELAY_MS);
  }

  // 發送短暫確認訊息（5 秒後自動刪除，保持頻道版面乾淨）
  const feedbackParts = [];
  if (txResult.admittedPlayers.length > 0) {
    const names = txResult.admittedPlayers.map(p => `<@${p.userId}> (${p.roleInfo})`).join('、');
    feedbackParts.push(`⭕ 已將 ${names} 直接寫入 **正取名單**！`);
  }
  if (txResult.overflowPlayers.length > 0) {
    const names = txResult.overflowPlayers.map(p => `<@${p.userId}>`).join('、');
    feedbackParts.push(`⚠️ 正取人數已滿（${txResult.updatedData.capacity}人），${names} 未加入，請先移除人員後再點名。`);
  }

  const confirmMsg = await message.reply(feedbackParts.join('\n')).catch(() => null);
  if (confirmMsg) {
    setTimeout(() => confirmMsg.delete().catch(() => {}), 5000);
  }

  return true;
}

/**
 * 【新功能 2】讀取固定樣式文字 -> 自動建立報團字卡、寫入正取名單並刪除原始文字
 */
async function createRaidFromTemplate(message, client, templateData) {
  const { title, time, capacity, note, parsedSlots } = templateData;

  const mainList = [];
  const seenUserIds = new Set();

  for (const slot of parsedSlots) {
    for (const uid of slot.userIds) {
      if (seenUserIds.has(uid) || mainList.length >= capacity) continue;

      const targetUser = message.mentions.users.get(uid);
      if (!targetUser || targetUser.bot) continue;

      const targetMember = message.guild.members.cache.get(uid)
        || await message.guild.members.fetch(uid).catch(() => null);
      const fallbackName = targetMember?.displayName || targetUser.username;

      seenUserIds.add(uid);
      mainList.push({
        userId: uid,
        roleInfo: slot.cleanRoleInfo || fallbackName,
        note: '',
        joinedAt: Date.now()
      });
    }
  }

  const raidRef = client.db.collection('raids').doc();
  const raidData = {
    raidId: raidRef.id,
    channelId: message.channel.id,
    messageId: '',
    leaderId: message.author.id,
    title,
    time,
    capacity,
    note,
    status: 'open',
    mainList,
    waitlist: [],
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  };

  // 1. 發出報團字卡
  const payload = buildRaidMessagePayload(raidRef.id, raidData);
  const sentMsg = await message.channel.send(payload);

  // 2. 寫入 Firestore
  raidData.messageId = sentMsg.id;
  await raidRef.set(sanitizeData(raidData));

  // 3. 自動刪除團長貼上的原始純文字訊息（防無權限報錯）
  await message.delete().catch(err => {
    console.warn(`⚠️ [自動刪除樣式原文失敗 - 請確認機器人具備「管理訊息」權限]: ${err.message}`);
  });

  // 4. 私訊通知已被列入樣式正取名單的成員（排除發話團長本人）
  const jumpUrl = `https://discord.com/channels/${message.guild.id}/${message.channel.id}/${sentMsg.id}`;
  for (const p of mainList) {
    if (p.userId === message.author.id) continue;
    const { member } = await resolveGuildAndMember(client, p.userId);
    await safeSendDM(member, {
      content:
        `⭕ **開團正取名單通知！**\n` +
        `團長 <@${message.author.id}> 已建立 **「${title}」** 報團字卡，並將您列入 **正取名單**！\n` +
        `• **出團時間**：${time}\n` +
        `• **登記資料**：${p.roleInfo}\n` +
        `👉 **[點此查看報團字卡](${jumpUrl})**`
    });
    if (mainList.length > 1) await sleep(LIMITS.DM_BATCH_DELAY_MS);
  }
}

/**
 * 處理按鈕互動
 */
async function handleButton(interaction, client) {
  const parts = interaction.customId.split(':');
  const action = parts[0];
  const raidId = parts[1];

  // 1. 玩家點擊「📝 登記報名」-> 直接彈出乾淨表單填寫資料（送出後進入備取）
  if (action === 'raid_signup') {
    const modal = buildMemberInfoModal(`raid_signup_modal:${raidId}`, '📝 填寫報團資料（登記備取）');
    await interaction.showModal(modal);
    return;
  }

  // 2. 團長點擊「📢 通知團員集合」-> 直接彈出集合頻道輸入表單
  if (action === 'raid_notify') {
    const leaderId = parts[2];
    if (!hasLeaderPermission(interaction.user.id, interaction.member, leaderId)) {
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
    const leaderId = parts[2];
    if (!hasLeaderPermission(interaction.user.id, interaction.member, leaderId)) {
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

  // 4. 單人打勾切換按鈕 (`raid_toggle:<raidId>:<targetUserId>:<page>`)
  if (action === 'raid_toggle') {
    await interaction.deferUpdate();
    const targetUserId = parts[2];
    const currentPage = parseInt(parts[3], 10) || 0;
    const raidRef = client.db.collection('raids').doc(raidId);

    const txResult = await client.db.runTransaction(async (tx) => {
      const snap = await tx.get(raidRef);
      if (!snap.exists) throw new Error('RAID_NOT_FOUND');

      const data = snap.data();
      if (data.status === 'closed') throw new Error('RAID_CLOSED');

      let mainList = Array.isArray(data.mainList) ? [...data.mainList] : [];
      let waitlist = Array.isArray(data.waitlist) ? [...data.waitlist] : [];

      const inMainIdx = mainList.findIndex(p => p.userId === targetUserId);
      const inWaitIdx = waitlist.findIndex(p => p.userId === targetUserId);

      let alertText = '';

      if (inWaitIdx !== -1) {
        if (mainList.length >= data.capacity) {
          return {
            updatedData: data,
            alertText: `⚠️ 正取人數已達上限（**${data.capacity}** 人）！若要改錄取此人，請先點擊其他綠色「⭕」成員取消打勾。`,
            changed: false
          };
        }
        const [player] = waitlist.splice(inWaitIdx, 1);
        mainList.push(player);
        alertText = `⭕ 已單獨錄取 <@${targetUserId}>（**${player.roleInfo}**）為正取！`;
      } else if (inMainIdx !== -1) {
        const [player] = mainList.splice(inMainIdx, 1);
        waitlist.push(player);
        alertText = `⬜ 已將 <@${targetUserId}>（**${player.roleInfo}**）取消打勾並退回備取。`;
      } else {
        alertText = '⚠️ 該成員已不在報名名單中。';
        return { updatedData: data, alertText, changed: false };
      }

      tx.update(raidRef, sanitizeData({ mainList, waitlist }));
      return {
        updatedData: { ...data, mainList, waitlist },
        alertText,
        changed: true
      };
    }).catch(err => ({ error: err.message }));

    if (txResult.error === 'RAID_NOT_FOUND') {
      return interaction.editReply({ content: '❌ 找不到此報團資料。', components: [] });
    }
    if (txResult.error === 'RAID_CLOSED') {
      return interaction.editReply({ content: '🔒 此團已經結束開團。', components: [] });
    }

    if (txResult.changed) {
      await updateRaidPanelMessage(client, raidId, txResult.updatedData);
    }

    const nextConsole = buildPromoteChecklistPayload(
      raidId,
      txResult.updatedData,
      currentPage,
      txResult.alertText
    );
    return interaction.editReply(nextConsole);
  }

  // 5. 控制台分頁切換 (`raid_page:<raidId>:<targetPage>`)
  if (action === 'raid_page') {
    await interaction.deferUpdate();
    const targetPage = parseInt(parts[2], 10) || 0;
    const raidSnap = await client.db.collection('raids').doc(raidId).get();
    if (!raidSnap.exists) {
      return interaction.editReply({ content: '❌ 找不到此報團資料。', components: [] });
    }
    const nextConsole = buildPromoteChecklistPayload(raidId, raidSnap.data(), targetPage);
    return interaction.editReply(nextConsole);
  }

  await interaction.deferReply({ ephemeral: true });

  const raidRef = client.db.collection('raids').doc(raidId);
  const raidSnap = await raidRef.get();
  if (!raidSnap.exists) {
    return interaction.editReply({ content: '❌ 找不到此報團資料，可能已被刪除。' });
  }

  const raidData = raidSnap.data();

  // 6. 團長點擊「⭕ 錄取正取」
  if (action === 'raid_promote') {
    if (!hasLeaderPermission(interaction.user.id, interaction.member, raidData.leaderId)) {
      return interaction.editReply({ content: '❌ 僅限本團團長或管理員可錄取正取人員。' });
    }
    if (raidData.status === 'closed') {
      return interaction.editReply({ content: '🔒 此團已經結束開團。' });
    }

    const totalCount = (raidData.mainList?.length || 0) + (raidData.waitlist?.length || 0);
    if (totalCount === 0) {
      return interaction.editReply({ content: '⚠️ 目前尚無任何成員報名，無法進行錄取。' });
    }

    const consolePayload = buildPromoteChecklistPayload(raidId, raidData, 0);
    return interaction.editReply(consolePayload);
  }

  // 7. 團長點擊控制台內的「📩 私訊通知正取錄取」
  if (action === 'raid_admit_dm') {
    if (!hasLeaderPermission(interaction.user.id, interaction.member, raidData.leaderId)) {
      return interaction.editReply({ content: '❌ 僅限本團團長或管理員可發送錄取通知。' });
    }

    const mainList = Array.isArray(raidData.mainList) ? raidData.mainList : [];
    if (mainList.length === 0) {
      return interaction.editReply({ content: '⚠️ 目前尚未打勾錄取任何正取成員。' });
    }

    const guildId = interaction.guildId || process.env.GUILD_ID;
    const jumpUrl = `https://discord.com/channels/${guildId}/${raidData.channelId}/${raidData.messageId}`;

    let successCount = 0;
    for (const p of mainList) {
      const { member } = await resolveGuildAndMember(client, p.userId);
      const sent = await safeSendDM(member, {
        content:
          `⭕ **正取錄取通知！**\n` +
          `團長 <@${raidData.leaderId}> 已將您錄取為 **「${raidData.title}」** 的 **正取團員**！\n` +
          `• **出團時間**：${raidData.time}\n` +
          `• **登記資料**：${p.roleInfo || '無'}\n` +
          `👉 **[點此查看報團面板](${jumpUrl})**`
      });
      if (sent) successCount++;
      if (mainList.length > 1) await sleep(LIMITS.DM_BATCH_DELAY_MS);
    }

    return interaction.editReply({
      content: `📩 已發送正取錄取私訊！（成功送達 **${successCount} / ${mainList.length}** 位正取團員）`
    });
  }

  // 8. 玩家點擊「❌ 取消報名」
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

  // 9. 團長點擊「🗑️ 移除人員」
  if (action === 'raid_kick') {
    if (!hasLeaderPermission(interaction.user.id, interaction.member, raidData.leaderId)) {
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

  // 10. 團長點擊「🔒 結束開團」
  if (action === 'raid_close') {
    if (!hasLeaderPermission(interaction.user.id, interaction.member, raidData.leaderId)) {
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
 * 處理「🗑️ 移除人員」下拉選單送出 (StringSelectMenu)
 */
async function handleStringSelectMenu(interaction, client) {
  await interaction.deferUpdate();

  const [action, raidId] = interaction.customId.split(':');
  const selectedIds = new Set(interaction.values);
  const raidRef = client.db.collection('raids').doc(raidId);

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
        mainList[mainIdx] = entry;
        statusType = 'main_updated';
      } else {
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
      : `⏳ **登記完成！** 您已列入 **備取名單**（登記資料：**${roleInfo}**），待團長打 ⭕ 錄取！`;

    return interaction.editReply({ content: replyMsg });
  }

  // C. 團長按鈕點名資料送出 -> 有正取空位直接列入正取，滿員則排入備取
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
  handleModalSubmit,
  processReplyRollCall,
  createRaidFromTemplate
};
