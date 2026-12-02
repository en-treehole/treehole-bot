const { Events } = require('discord.js');

module.exports = {
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    console.log(`✅ [上線成功] ${client.user.tag} 已正式啟動！`);

    try {
      // 1. 無縫同步 Slash 指令至目標伺服器（即時生效，並清除舊的過期指令）
      const guild = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
      const commandsPayload = client.commands.map(cmd => cmd.data.toJSON());

      if (guild) {
        await guild.commands.set(commandsPayload);
        console.log(`✅ [指令同步] 已成功同步 ${commandsPayload.length} 個指令至伺服器：${guild.name}`);

        // 2. 預先快取伺服器所有成員，確保 @突襲王類別 群發私訊時能抓到離線成員
        await guild.members.fetch().catch(err => {
          console.warn(`⚠️ [快取警告] 成員清單預載未完全成功：${err.message}`);
        });
        console.log(`✅ [成員快取] 已快取伺服器成員共 ${guild.members.cache.size} 人`);
      } else {
        await client.application.commands.set(commandsPayload);
        console.log(`✅ [指令同步] 已同步 ${commandsPayload.length} 個全域指令`);
      }
    } catch (error) {
      console.error('❌ [啟動初始化錯誤] 指令同步或成員快取失敗：', error);
    }
  }
};
