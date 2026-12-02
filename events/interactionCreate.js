const { Events } = require('discord.js');
const bossRoleHandler = require('../handlers/bossRoleHandler');
const raidHandler = require('../handlers/raidHandler');

module.exports = {
  name: Events.InteractionCreate,
  async execute(interaction, client) {
    try {
      // 1. Slash 指令路由
      if (interaction.isChatInputCommand()) {
        const command = client.commands.get(interaction.commandName);
        if (!command) return;
        await command.execute(interaction, client);
        return;
      }

      // 2. 按鈕互動路由
      if (interaction.isButton()) {
        const { customId } = interaction;

        if (customId === 'boss_btn_manage' || customId === 'boss_btn_clear') {
          await bossRoleHandler.handleButton(interaction, client);
          return;
        }

        if (
          customId.startsWith('raid_join:') ||
          customId.startsWith('raid_waitlist:') ||
          customId.startsWith('raid_leave:') ||
          customId.startsWith('raid_notify:') ||
          customId.startsWith('raid_close:')
        ) {
          await raidHandler.handleButton(interaction, client);
          return;
        }
      }

      // 3. 下拉選單路由 (StringSelectMenu)
      if (interaction.isStringSelectMenu()) {
        const { customId } = interaction;

        if (customId === 'boss_select_add' || customId === 'boss_select_sync') {
          await bossRoleHandler.handleSelectMenu(interaction, client);
          return;
        }
      }

      // 4. 表單送出路由 (ModalSubmit)
      if (interaction.isModalSubmit()) {
        const { customId } = interaction;

        if (customId === 'raid_create_modal') {
          await raidHandler.handleModalSubmit(interaction, client);
          return;
        }
      }
    } catch (error) {
      console.error('❌ [互動路由異常]', error);
      const errorPayload = {
        content: '⚠️ 系統處理您的操作時發生預期外狀況，請稍後再試一次。',
        ephemeral: true
      };

      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(errorPayload).catch(() => {});
      } else {
        await interaction.reply(errorPayload).catch(() => {});
      }
    }
  }
};
