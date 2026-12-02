// 【強制要求】最頂端強制 IPv4 優先，防止 Render IPv6 網路黑洞導致 Discord 連線掛起
const dns = require('dns');
dns.setDefaultResultOrder('ipv4first');

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const admin = require('firebase-admin');
const { Client, Collection, GatewayIntentBits, Partials } = require('discord.js');

// 1. 檢查必要環境變數
const REQUIRED_ENVS = ['DISCORD_TOKEN', 'CLIENT_ID', 'GUILD_ID', 'FIREBASE_SERVICE_ACCOUNT'];
for (const envKey of REQUIRED_ENVS) {
  if (!process.env[envKey]) {
    console.error(`❌ [致命錯誤] 缺少必要環境變數：${envKey}，程式終止啟動。`);
    process.exit(1);
  }
}

// 2. 初始化 Firebase Admin SDK（防止熱重載重複初始化）
try {
  if (!admin.apps.length) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
    console.log('✅ [Firebase] Admin SDK 初始化成功！');
  }
} catch (error) {
  console.error('❌ [致命錯誤] FIREBASE_SERVICE_ACCOUNT 解析或初始化失敗：', error.message);
  process.exit(1);
}

// 3. 建立 Express 保活伺服器（供 UptimeRobot 每 5 分鐘 Ping）
const app = express();
const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
  res.status(200).send('🤖 Treehole-bot is alive and running!');
});

app.listen(PORT, () => {
  console.log(`🌐 [Express] 保活伺服器已啟動，監聽埠號：${PORT}`);
});

// 4. 建立 Discord Client 實例
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages
  ],
  partials: [
    Partials.Channel,
    Partials.Message,
    Partials.User
  ]
});

client.commands = new Collection();
client.db = admin.firestore();

// 5. 動態載入 Slash 指令模組 (commands/)
const commandsPath = path.join(__dirname, 'commands');
if (fs.existsSync(commandsPath)) {
  const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));
  for (const file of commandFiles) {
    const filePath = path.join(commandsPath, file);
    const command = require(filePath);
    if ('data' in command && 'execute' in command) {
      client.commands.set(command.data.name, command);
      console.log(`🔍 [指令載入] 已載入指令：/${command.data.name}`);
    } else {
      console.warn(`⚠️ [警告] 指令檔案 ${file} 缺少 data 或 execute 屬性，已略過。`);
    }
  }
}

// 6. 動態載入事件監聽模組 (events/)
const eventsPath = path.join(__dirname, 'events');
if (fs.existsSync(eventsPath)) {
  const eventFiles = fs.readdirSync(eventsPath).filter(file => file.endsWith('.js'));
  for (const file of eventFiles) {
    const filePath = path.join(eventsPath, file);
    const event = require(filePath);
    if (event.once) {
      client.once(event.name, (...args) => event.execute(...args, client));
    } else {
      client.on(event.name, (...args) => event.execute(...args, client));
    }
    console.log(`🔍 [事件載入] 已註冊事件：${event.name}`);
  }
}

// 7. [全域不死鳥防護] 攔截未處理的 Promise 拒絕與未捕獲例外，防止機器人崩潰
process.on('unhandledRejection', (reason) => {
  console.error('🛡️ [不死鳥防護 - Unhandled Rejection]:', reason);
});

process.on('uncaughtException', (error) => {
  console.error('🛡️ [不死鳥防護 - Uncaught Exception]:', error);
});

// 8. 啟動 Discord 連線
console.log('⏳ [系統] 正在連線至 Discord Gateway...');
client.login(process.env.DISCORD_TOKEN).catch(err => {
  console.error('❌ [致命錯誤] Discord 登入失敗，請檢查 DISCORD_TOKEN：', err.message);
  process.exit(1);
});
