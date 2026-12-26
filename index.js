const dns = require('dns');
const net = require('net');
const https = require('https');
dns.setDefaultResultOrder('ipv4first');
// 關閉 Node 20 的 IPv6 快速切換嘗試，避免環境下 Discord REST 請求掛起
if (typeof net.setDefaultAutoSelectFamily === 'function') {
  net.setDefaultAutoSelectFamily(false);
}

/**
 * ============================================================================
 * 🤖 Treehole-bot 專案架構與維護說明書（終極防護旗艦版）
 * ============================================================================
 *
 * 【一、 核心技術棧與運行環境】
 * - 執行環境：Node.js (18 以上) + Discord.js v14 + Express.js + Firebase Admin SDK
 * - 部署架構：GitHub + Railway（24 小時常駐在線）
 * - 網路防護：`index.js` 最頂端強制執行 IPv4 優先與關閉 AutoSelectFamily，
 *             並內建 Discord API 網路探測、REST 限流監聽與 120 秒連線看門狗。
 * - 環境變數：DISCORD_TOKEN, CLIENT_ID, GUILD_ID, FIREBASE_SERVICE_ACCOUNT, PORT
 *
 * ----------------------------------------------------------------------------
 * 【二、 專案目錄與模組職責】
 * - index.js                          : 總機入口（IPv4 優先、Firebase 單例初始化、Express 保活、
 *                                       全域錯誤攔截、連線看門狗、自動排程與動態載入模組）。
 * - config/bossRoles.js               : 【獨立設定檔】突襲王通知身分組清單（新增/修改王只需改這支）。
 * - config/constants.js               : 系統通用常數、已驗證身分組 ID (`1575876351154462750`) 與上限設定。
 * - events/ready.js                   : 機器人上線時清除舊全域指令、同步伺服器 Slash 指令並預熱成員快取。
 * - events/interactionCreate.js       : 終極互動路由器，統一派發指令、按鈕、下拉選單與 Modal 表單。
 * - events/messageCreate.js           : 處理「回覆字卡點名」、「貼上樣式自動開團」與全伺服器 `@` 自動私訊。
 * - events/guildMemberAdd.js          : 新人加入提醒（私訊優先，失敗時改於驗證頻道提示並引導開啟私訊）。
 * - events/guildMemberUpdate.js       : 成員取得已驗證身分組後，自動刪除驗證頻道的備援提醒訊息。
 * - commands/setupBossPanel.js        : `/發送通知面板`（管理員建立常駐的突襲王通知領取面板）。
 * - commands/createRaid.js            : `/開團`（彈出乾淨表單建立報團面板）。
 * - commands/remindVerify.js          : `/提醒驗證`（管理員自由輸入提示訊息，私訊所有未驗證成員）。
 * - commands/testDm.js                : `/測試私訊`（團員自查是否開啟本伺服器私訊，成功即自動移出關閉名單）。
 * - handlers/bossRoleHandler.js       : 處理突襲王通知身分組領取、自動補發「已驗證」身分組與退訂同步。
 * - handlers/raidHandler.js           : 處理報團面板渲染、備取審核打勾、回覆點名、樣式轉字卡與時間異動通知。
 * - handlers/verifyRemindHandler.js   : 篩選未持有「已驗證」身分組成員、群發私訊提醒並寫入 Firestore 紀錄。
 * - handlers/unverifiedCleanupHandler.js : 每日台灣時間 00:00 自動巡檢（第 6 天提醒＋管理員預警、第 7 天移出並附重返連結）。
 * - handlers/dmBlockedHandler.js      : 被動攔截私訊 50007 失敗紀錄，每週二 08:00 彙整通報管理員頻道。
 * - utils/discordHelper.js            : 跨頻道與私訊 DM Fallback 成員解析、安全私訊（含 50007 攔截）與節流工具。
 * - utils/firestoreHelper.js          : 寫入資料庫前遞迴過濾 null 與 undefined，並提供小寫鍵值去重。
 *
 * ----------------------------------------------------------------------------
 * 【三、 開發與擴充鐵律】
 * 1. Modal 3 秒生死線：呼叫 `interaction.showModal()` 前「絕對嚴禁」呼叫 `deferReply()`；
 *    表單送出後 (`isModalSubmit`) 必須在第一行立刻 `await interaction.deferReply({ ephemeral: true })`。
 * 2. 所有輸入框不設定灰色預設提示字 (Placeholder)，維持乾淨介面。
 * 3. Discord 伺服器設定 -> 身分組中，`Treehole-bot` 必須拖曳至「已驗證」與所有突襲王身分組上方，
 *    並開啟「踢出成員（Kick Members）」權限。
 * ============================================================================
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const admin = require('firebase-admin');
const {
  Client,
  Collection,
  GatewayIntentBits,
  Partials,
  Events
} = require('discord.js');
const { startUnverifiedCleanupScheduler } = require('./handlers/unverifiedCleanupHandler');
const { startDmBlockedReportScheduler } = require('./handlers/dmBlockedHandler');

// 1. 檢查必要環境變數
const requiredEnv = ['DISCORD_TOKEN', 'CLIENT_ID', 'GUILD_ID', 'FIREBASE_SERVICE_ACCOUNT'];
for (const key of requiredEnv) {
  if (!process.env[key]) {
    console.error(`❌ [啟動失敗] 缺少必要環境變數：${key}`);
    process.exit(1);
  }
}

// 2. 初始化 Firebase Admin SDK（單例模式）
try {
  if (!admin.apps.length) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
  }
  console.log('✅ [Firebase] Admin SDK 初始化成功！');
} catch (error) {
  console.error('❌ [Firebase] 初始化失敗，請檢查 FIREBASE_SERVICE_ACCOUNT 格式：', error.message);
  process.exit(1);
}

const db = admin.firestore();

// 3. 建立 Discord Client 實例
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ],
  partials: [Partials.Channel, Partials.Message]
});

client.db = db;
client.commands = new Collection();

// 4. 動態載入 commands/ 目錄下所有 Slash 指令
const commandsPath = path.join(__dirname, 'commands');
if (fs.existsSync(commandsPath)) {
  const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));
  for (const file of commandFiles) {
    const filePath = path.join(commandsPath, file);
    const command = require(filePath);
    if (command?.data && typeof command.execute === 'function') {
      client.commands.set(command.data.name, command);
      console.log(`🔍 [指令載入] 已載入指令：/${command.data.name}`);
    } else {
      console.warn(`⚠️ [指令略過] ${file} 缺少 data 或 execute 屬性`);
    }
  }
}

// 5. 動態載入 events/ 目錄下所有事件監聽器
const eventsPath = path.join(__dirname, 'events');
if (fs.existsSync(eventsPath)) {
  const eventFiles = fs.readdirSync(eventsPath).filter(file => file.endsWith('.js'));
  for (const file of eventFiles) {
    const filePath = path.join(eventsPath, file);
    const event = require(filePath);
    if (event?.name && typeof event.execute === 'function') {
      if (event.once) {
        client.once(event.name, (...args) => event.execute(...args, client));
      } else {
        client.on(event.name, (...args) => event.execute(...args, client));
      }
      console.log(`🔍 [事件載入] 已註冊事件：${event.name}`);
    }
  }
}

// 6. 啟動 Express 保活伺服器
const app = express();
const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
  res.status(200).send('🤖 Treehole-bot is alive and running!');
});

app.listen(PORT, () => {
  console.log(`🌐 [Express] 保活伺服器已啟動，監聽埠號：${PORT}`);
});

// 7. 全域不死鳥防護與 Discord 限流／連線狀態監聽
process.on('unhandledRejection', (reason) => {
  console.error('⚠️ [全域防護 - Unhandled Rejection]:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('⚠️ [全域防護 - Uncaught Exception]:', err);
});

client.rest.on('rateLimited', (info) => {
  console.warn(`⚠️ [Discord 限流警告] 路由 ${info.route} 觸發限流，需等待 ${info.retryAfter}ms`);
});

// 印出關鍵連線除錯訊息（過濾掉每 40 秒一次的心跳包）
client.on('debug', (info) => {
  if (!info.includes('Heartbeat')) {
    console.log(`🛠️ [Gateway 除錯] ${info}`);
  }
});

client.on('error', (err) => {
  console.error('❌ [Discord Client 錯誤]:', err.message);
});

client.on('shardError', (err) => {
  console.error('❌ [Discord WebSocket 分片錯誤]:', err.message);
});

// 8. 啟動前先探測對 Discord API 的網路狀態
https.get('https://discord.com/api/v10/gateway', (res) => {
  console.log(`📡 [網路探測] Discord API 回應狀態碼：HTTP ${res.statusCode}`);
  res.resume();
}).on('error', (err) => {
  console.error(`❌ [網路探測失敗] 無法連線至 Discord API：${err.message}`);
});

// 9. 連線至 Discord Gateway（看門狗 120 秒）
console.log('⏳ [系統] 正在連線至 Discord Gateway...');
const loginWatchdog = setTimeout(() => {
  if (!client.isReady()) {
    console.error('❌ [連線逾時] 超過 120 秒未完成 Discord Gateway 握手，正在自動重啟...');
    process.exit(1);
  }
}, 120000);

client.once(Events.ClientReady, () => {
  clearTimeout(loginWatchdog);
  // 啟動每日台灣時間凌晨 00:00 未驗證成員自動巡檢排程
  startUnverifiedCleanupScheduler(client);
  // 啟動每週二台灣時間 08:00 關閉私訊清單彙整排程
  startDmBlockedReportScheduler(client);
});

client.login(process.env.DISCORD_TOKEN).catch(err => {
  clearTimeout(loginWatchdog);
  console.error(`❌ [致命錯誤] Discord 登入失敗，請檢查 DISCORD_TOKEN： ${err.message}`);
  process.exit(1);
});
