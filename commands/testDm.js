const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { safeSendDM } = require('../utils/discordHelper');
const { LIMITS } = require('../config/constants');

const VERIFY_CHANNEL_ID = '1575875890519351546';

module.exports = {
  data: new SlashCommandBuilder()
    .setName('測試私訊')
    .setDescription('測試你是否已開啟「大夥的樹洞」的機器人私訊通知'),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });

    const target = (interaction.member && typeof interaction.member.send === 'function')
      ? interaction.member
      : interaction.user;

    const testEmbed = new EmbedBuilder()
      .setColor(0x58D68D)
      .setTitle('✅ 【大夥的樹洞】私訊功能正常！'.substring(0, LIMITS.TITLE_MAX || 256))
      .setDescription([
        '這是一則測試訊息，代表你可以正常收到機器人發出的組隊點名、時間異動與重要公告通知囉！',
        '',
        `如果平時不想收到特定突襲王的通知，只要前往 <#${VERIFY_CHANNEL_ID}> 取消勾選該項目即可，**不用關閉本伺服器的私人訊息**。`
      ].join('\n'))
      .setFooter({ text: '大夥的樹洞｜系統自動通知' });

    const sent = await safeSendDM(
      target,
      { embeds: [testEmbed] },
      { source: '測試私訊', forceClear: true }
    );

    if (sent) {
      return interaction.editReply({
        content: '✅ **測試成功！** 你目前已正常開啟本伺服器的私人訊息，系統也已確認（或自動移除先前的關閉私訊紀錄）。'
      });
    }

    return interaction.editReply({
      content: [
        '🔕 **目前無法傳送私人訊息給你（可能已關閉本伺服器私訊或封鎖了機器人）**',
        '',
        '請只針對**「大夥的樹洞」**開啟私人訊息（不用對整個 Discord 開放）：',
        '• **電腦版**：對左側「大夥的樹洞」圖示按右鍵 $\\rightarrow$ **隱私設定** $\\rightarrow$ 開啟私人訊息選項',
        '• **手機版**：點選伺服器名稱「大夥的樹洞」 $\\rightarrow$ 進入設定／隱私選項 $\\rightarrow$ 開啟私人訊息選項',
        '',
        `開啟完成後再輸入一次 \`/測試私訊\` 即可確認恢復！（若只是不想收特定突襲王通知，到 <#${VERIFY_CHANNEL_ID}> 取消勾選即可，不用關私訊喔）`
      ].join('\n')
    });
  }
};
