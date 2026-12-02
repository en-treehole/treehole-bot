const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { buildBossPanelPayload } = require('../handlers/bossRoleHandler');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('發送通知面板')
    .setDescription('【管理員專用】在目前頻道建立常駐的「突襲王開團通知身分組」自選面板')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });

    const panelPayload = buildBossPanelPayload();
    await interaction.channel.send(panelPayload);

    await interaction.editReply({
      content: '✅ 突襲王通知身分組面板已成功發送至本頻道！'
    });
  }
};
