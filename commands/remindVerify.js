const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder
} = require('discord.js');
const { LIMITS } = require('../config/constants');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('提醒驗證')
    .setDescription('【管理員專用】私訊提醒尚未持有「已驗證」身分組的成員前往登記驗證')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles),

  async execute(interaction) {
    // ⚠️ 嚴禁在 showModal 前呼叫 deferReply！必須直接彈出表單
    const modal = new ModalBuilder()
      .setCustomId('verify_remind_modal')
      .setTitle('📣 發送未驗證成員提醒'.substring(0, LIMITS.TITLE_MAX));

    const locationInput = new TextInputBuilder()
      .setCustomId('verify_location')
      .setLabel('登記驗證的頻道 / 位置（選填）')
      .setStyle(TextInputStyle.Short)
      .setMaxLength(80)
      .setRequired(false);

    const customMsgInput = new TextInputBuilder()
      .setCustomId('verify_custom_msg')
      .setLabel('自由輸入其他提示訊息（選填）')
      .setStyle(TextInputStyle.Paragraph)
      .setMaxLength(500)
      .setRequired(false);

    modal.addComponents(
      new ActionRowBuilder().addComponents(locationInput),
      new ActionRowBuilder().addComponents(customMsgInput)
    );

    await interaction.showModal(modal);
  }
};
