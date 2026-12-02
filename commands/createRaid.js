const {
  SlashCommandBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder
} = require('discord.js');
const { LIMITS } = require('../config/constants');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('開團')
    .setDescription('建立自由報團面板（可自訂突襲王名稱、出團時間、突襲王人數與備註）'),

  async execute(interaction) {
    // ⚠️ 嚴禁在 showModal 前呼叫 deferReply！必須直接彈出表單
    const modal = new ModalBuilder()
      .setCustomId('raid_create_modal')
      .setTitle('⚔️ 建立新報團活動'.substring(0, LIMITS.TITLE_MAX));

    const titleInput = new TextInputBuilder()
      .setCustomId('raid_title')
      .setLabel('突襲王 / 副本名稱')
      .setStyle(TextInputStyle.Short)
      .setMaxLength(60)
      .setRequired(true);

    const timeInput = new TextInputBuilder()
      .setCustomId('raid_time')
      .setLabel('預計出團時間')
      .setStyle(TextInputStyle.Short)
      .setMaxLength(50)
      .setRequired(true);

    const capacityInput = new TextInputBuilder()
      .setCustomId('raid_capacity')
      .setLabel('突襲王人數')
      .setStyle(TextInputStyle.Short)
      .setMaxLength(2)
      .setRequired(true);

    const noteInput = new TextInputBuilder()
      .setCustomId('raid_note')
      .setLabel('備註 / 需求說明（選填）')
      .setStyle(TextInputStyle.Paragraph)
      .setMaxLength(300)
      .setRequired(false);

    modal.addComponents(
      new ActionRowBuilder().addComponents(titleInput),
      new ActionRowBuilder().addComponents(timeInput),
      new ActionRowBuilder().addComponents(capacityInput),
      new ActionRowBuilder().addComponents(noteInput)
    );

    await interaction.showModal(modal);
  }
};
