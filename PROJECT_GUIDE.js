/**
 * ============================================================================
 * 🤖 Treehole-bot 專案架構與維護說明書（終極防護旗艦版）
 * ============================================================================
 *
 * 【一、 核心技術棧與運行環境】
 * - 執行環境：Node.js (>=18) + Discord.js v14 + Express.js + Firebase Admin SDK
 * - 部署架構：GitHub + Render (Web Service) + UptimeRobot (每 5 分鐘 Ping `/` 保活)
 * - 網路防護：`index.js` 最頂端強制執行 `dns.setDefaultResultOrder('ipv4first')`，
 *             防止 Render 環境的 IPv6 路由黑洞導致 Discord Gateway 連線掛起。
 * - 環境變數：DISCORD_TOKEN, CLIENT_ID, GUILD_ID, FIREBASE_SERVICE_ACCOUNT, PORT
 *
 * ----------------------------------------------------------------------------
 * 【二、 專案目錄與模組職責】
 * - index.js                    : 總機入口（IPv4 優先、Firebase 單例初始化、Express 保活、
 *                                 全域不死鳥錯誤攔截、動態載入指令與事件）。
 * - config/bossRoles.js         : 【獨立設定檔】突襲王通知身分組清單（新增/修改王只需改這支）。
 * - config/constants.js         : 系統安全上限常數（選單上限 25、標題上限 100、私訊節流 350ms）。
 * - events/ready.js             : 機器人上線時自動同步 Slash 指令至伺服器，並預熱全體成員快取。
 * - events/interactionCreate.js : 終極互動路由器，統一派發指令、按鈕、下拉選單與 Modal 表單。
 * - events/messageCreate.js     : 全伺服器 `@突襲王類別` 與 `@個人` 自動去重私訊引擎。
 * - commands/setupBossPanel.js  : `/發送通知面板`（管理員建立常駐的突襲王通知領取面板）。
 * - commands/createRaid.js      : `/開團`（彈出自由填寫表單建立報團面板）。
 * - handlers/bossRoleHandler.js : 處理突襲王通知身分組的領取、勾選同步、一鍵清空與 Firestore 紀錄。
 * - handlers/raidHandler.js     : 處理報團面板渲染、Transaction 防超收、取消自動遞補與一鍵集合通知。
 * - utils/discordHelper.js      : 跨頻道與私訊 DM Fallback 成員解析、安全私訊與休眠節流工具。
 * - utils/firestoreHelper.js    : 寫入資料庫前遞迴過濾 null 與 undefined，並提供小寫鍵值去重。
 *
 * ----------------------------------------------------------------------------
 * 【三、 三大核心業務流程】
 * 1. 突襲王開團通知訂閱（進群自選身分組）
 *    - 管理員執行 `/發送通知面板` 發出常駐面板。
 *    - 成員透過下拉選單 (`boss_select_add`) 複選想打的王，機器人即時發放對應身分組並寫入
 *      Firestore (`user_notifications`)，採「疊加模式」不誤刪原有通知。
 *    - 點擊「⚙️ 管理 / 取消已選通知」(`boss_btn_manage`) 會彈出已預設打勾目前身分組的選單
 *      (`boss_select_sync`)，取消勾選即移除該身分組；點擊「🔕 取消全部」則一鍵清空。
 *
 * 2. 分類標記自動私訊引擎（防漏跳訊息）
 *    - `messageCreate.js` 監聽全伺服器訊息，比對 `config/bossRoles.js` 內的 `roleId`。
 *    - 當有人在任何頻道標記 `@突襲王身分組` 或 `@個人` 時，系統會以 `userId` 建立 `Map`
 *      自動去重（避免同一人同時被標記個人與多隻王時收到重複私訊），並排除發話者本人。
 *    - 私訊內附觸發類別、訊息預覽與「原訊息跳轉連結」，群發時每封間隔 350ms 防觸發風控。
 *    - 自動忽略 `@everyone`、`@here` 與未列入 `bossRoles.js` 的其他身分組。
 *
 * 3. 自由開團與候補自動遞補系統
 *    - 任何成員輸入 `/開團` -> 直接彈出 Modal 填寫王名、時間、正取人數 (1~50)、備註。
 *    - 報名 (`raid_join`) 與候補 (`raid_waitlist`) 皆透過 Firestore `runTransaction` 執行，
 *      徹底防止多人同秒搶團造成正取人數超收。
 *    - 正取成員點擊「❌ 取消報名」(`raid_leave`) 時，若候補名單有人，系統自動將「候補第 1 順位」
 *      拉進正取名單、即時更新面板，並發送私訊通知該成員已遞補成功。
 *    - 團長或管理員可點擊「📢 一鍵私訊通知本團」群發集合提醒，或點擊「🗑️ 結團」鎖定面板。
 *
 * ----------------------------------------------------------------------------
 * 【四、 開發與擴充鐵律（修改程式碼時務必遵守）】
 * 1. Modal 3 秒生死線：呼叫 `interaction.showModal()` 前「絕對嚴禁」呼叫 `deferReply()`；
 *    但表單送出後 (`isModalSubmit`) 必須在第一行立刻 `await interaction.deferReply({ ephemeral: true })`。
 * 2. Discord UI 硬性上限：下拉選單選項嚴格限制最多 25 項；單則訊息 ActionRow 最多 5 排；
 *    標題與自訂字串皆須做 `.substring(0, 100)` 截斷保護。
 * 3. API 權限與私訊防呆：所有 `.send()` 必須透過 `safeSendDM()` 包覆 `.catch()`，防止玩家
 *    關閉陌生人私訊導致崩潰；所有 `roles.add()` / `roles.remove()` 皆須加上 `.catch()`。
 * 4. 模組化隔離：`index.js` 僅負責連線與註冊，嚴禁在底部寫入任何指令或按鈕業務邏輯。
 *
 * ----------------------------------------------------------------------------
 * 【五、 日常維護：如何新增或修改突襲王身分組？】
 * 只需打開 `config/bossRoles.js`，在陣列中新增一組物件並重新啟動機器人即可（無需改其他檔案）：
 *   {
 *     name: '新突襲王名稱',
 *     roleId: '對應的Discord身分組ID',
 *     emoji: '🔥',
 *     description: '接收新突襲王開團與缺人通知'
 *   }
 *
 * ----------------------------------------------------------------------------
 * 【六、 Discord Developer Portal 與伺服器上線檢查表】
 * 1. Bot 特權意圖 (Privileged Gateway Intents) 必開兩項：
 *    - [V] SERVER MEMBERS INTENT（預載成員快取，確保離線成員也能被 @身分組 私訊抓到）
 *    - [V] MESSAGE CONTENT INTENT（全伺服器讀取訊息內容以偵測 @ 標記）
 * 2. 伺服器身分組位階 (Role Hierarchy)：
 *    - 進入 Discord 伺服器設定 -> 身分組，務必將 `Treehole-bot` 身分組拖曳至
 *      所有「突襲王通知身分組」的【最上方】，否則機器人將因位階不足無法發放身分組。
 * ============================================================================
 */
