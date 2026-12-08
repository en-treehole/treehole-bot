const dns = require('dns');
dns.setDefaultResultOrder('ipv4first');

/**
 * ============================================================================
 * 🤖 Treehole-bot 專案架構與維護說明書（終極防護旗艦版）
 * ============================================================================
 *
 * 【一、 核心技術棧與運行環境】
 * - 執行環境：Node.js (18 以上) + Discord.js v14 + Express.js + Firebase Admin SDK
 * - 部署架構：GitHub + Render (Web Service) + UptimeRobot (每 5 分鐘 Ping `/` 保活)
 * - 網路防護：`index.js` 最頂端強制執行 `dns.setDefaultResultOrder('ipv4first')`，
 *             防止 Render 環境的 IPv6 路由黑洞導致 Discord Gateway 連線掛起。
 * - 環境變數：DISCORD_TOKEN, CLIENT_ID, GUILD_ID, FIREBASE_SERVICE_ACCOUNT, PORT
 *
 * ----------------------------------------------------------------------------
 * 【二、 專案目錄與模組職責】
 * - index.js                      : 總機入口（IPv4 優先、Firebase 單例初始化、Express 保活、
 *                                   全域不死鳥錯誤攔截、動態載入指令與事件）。
 * - config/bossRoles.js           : 【獨立設定檔】突襲王通知身分組清單（新增/修改王只需改這支）。
 * - config/constants.js           : 系統通用常數、已驗證身分組 ID (`1575876351154462750`) 與上限設定。
 * - events/ready.js               : 機器人上線時清除舊全域指令、同步伺服器 Slash 指令並預熱成員快取。
 * - events/interactionCreate.js   : 終極互動路由器，統一派發指令、按鈕、下拉選單與 Modal 表單。
 * - events/messageCreate.js       : 處理「回覆字卡點名」、「貼上樣式自動開團」與全伺服器 `@` 自動私訊。
 * - commands/setupBossPanel.js    : `/發送通知面板`（管理員建立常駐的突襲王通知領取面板）。
 * - commands/createRaid.js        : `/開團`（彈出乾淨表單建立報團面板）。
 * - commands/remindVerify.js      : `/提醒驗證`（管理員自由輸入提示訊息，私訊所有未驗證成員）。
 * - handlers/bossRoleHandler.js   : 處理突襲王通知身分組領取、自動補發「已驗證」身分組與退訂同步。
 * - handlers/raidHandler.js       : 處理報團面板渲染、備取審核打勾、回覆點名、樣式轉字卡與時間異動通知。
 * - handlers/verifyRemindHandler.js : 篩選未持有「已驗證」身分組成員、群發私訊提醒並寫入 Firestore 紀錄。
 * - utils/discordHelper.js        : 跨頻道與私訊 DM Fallback 成員解析、安全私訊與休眠節流工具。
 * - utils/firestoreHelper.js      : 寫入資料庫前遞迴過濾 null 與 undefined，並提供小寫鍵值去重。
 *
 * ----------------------------------------------------------------------------
 * 【三、 四大核心業務流程】
 * 1. 突襲王通知訂閱與自動驗證
 *    - 成員在面板勾選任一突襲王類別時，系統即時發放對應身分組並同步補發「已驗證」身分組。
 *    - 取消全部突襲王通知時，會保留「已驗證」身分組，不影響一般頻道瀏覽權限。
 *
 * 2. 分類標記自動私訊引擎
 *    - 任何人在頻道標記 `@突襲王身分組` 或 `@個人` 時，自動以 userId 去重發送私訊與訊息跳轉連結。
 *
 * 3. 報團審核與快速開團系統
 *    - 玩家點擊「📝 登記報名」填寫資料後一律進入「備取名單」，由團長透過「⭕ 錄取正取」單人打勾錄取。
 *    - 支援團長直接「回覆 (Reply)」報團字卡並輸入 `@成員 遊戲ID/職業/等級` 直接排入正取。
 *    - 支援在頻道直接貼上固定開團樣式文字，自動轉成互動字卡、寫入正取並刪除原始文字。
 *    - 團長透過「✏️ 修改資訊」調整出團時間時，系統會自動私訊通知所有正取團員時間異動。
 *
 * 4. 未驗證成員私訊提醒 (`/提醒驗證`)
 *    - 管理員輸入驗證頻道位置與自訂提示訊息後，系統篩選所有未持有「已驗證」身分組的成員，
 *      逐一發送私訊提醒，並將發送結果登錄至 Firestore (`verify_remind_logs`)。
 *
 * ----------------------------------------------------------------------------
 * 【四、 開發與擴充鐵律】
 * 1. Modal 3 秒生死線：呼叫 `interaction.showModal()` 前「絕對嚴禁」呼叫 `deferReply()`；
 *    表單送出後 (`isModalSubmit`) 必須在第一行立刻 `await interaction.deferReply({ ephemeral: true })`。
 * 2. 所有輸入框不設定灰色預設提示字 (Placeholder)，維持乾淨介面。
 * 3. Discord 伺服器設定 -> 身分組中，`Treehole-bot` 必須拖曳至「已驗證」與所有突襲王身分組上方。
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
  Partials
} = require('discord.js');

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

// 6. 啟動 Express 保活伺服器（供 UptimeRobot 每 5 分鐘 Ping）
const app = express();
const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
  res.status(200).send('🤖 Treehole-bot is alive and running!');
});

app.listen(PORT, () => {
  console.log(`🌐 [Express] 保活伺服器已啟動，監聽埠號：${PORT}`);
});

// 7. 全域不死鳥防護（捕捉未處理異常，防止機器人閃退）
process.on('unhandledRejection', (reason) => {
  console.error('⚠️ [全域防護 - Unhandled Rejection]:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('⚠️ [全域防護 - Uncaught Exception]:', err);
});

// 8. 連線至 Discord Gateway
console.log('⏳ [系統] 正在連線至 Discord Gateway...');
client.login(process.env.DISCORD_TOKEN).catch(err => {
  console.error(`❌ [致命錯誤] Discord 登入失敗，請檢查 DISCORD_TOKEN： ${err.message}`);
  process.exit(1);
});
