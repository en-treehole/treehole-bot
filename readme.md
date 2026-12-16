# 🤖 Treehole-bot｜大夥的樹洞 Discord 公會機器人

專為 **「大夥的樹洞」** 遊戲公會打造的自動化 Discord 機器人，整合 **緊湊單行報團系統**、**突襲王通知身分組領取**，以及 **新進成員驗證引導與每日自動整理機制**，協助管理團隊降低日常維運負擔並維持伺服器活躍品質。

---

## 📌 一、 核心功能總覽

1. **自動化報團系統**
   * **指令開團 (`/開團`)**：彈出無預設干擾字的乾淨表單，快速建立緊湊單行字卡（手機版一屏完整顯示）。
   * **樣式自動轉字卡**：在頻道貼上固定格式的開團文字（依編號決定人數上限），自動轉換為互動式報團字卡、寫入正取並**自動刪除原始樣式訊息**。
   * **回覆快速點名**：團長直接對著報團字卡按「回覆」輸入 `@成員 遊戲ID/職業/等級`（支援多行批次輸入），直接排入正取並發送專屬私訊通知。
   * **修改資訊與異動通知 (`✏️ 修改資訊`)**：點擊字卡按鈕即可修改內容；若「出團時間」有變更，系統會自動私訊通知所有正取成員。
   * **報名與備取審核**：支援團員一鍵報名、取消，以及團長透過打勾審核備取名單。

2. **突襲王通知與自動驗證 (`/發送通知面板`)**
   * 建立常駐的突襲王通知領取面板，成員勾選任一突襲王通知時，系統會**自動補發「已驗證」身分組 (`1575876351154462750`)**。

3. **全自動驗證引導與 7 天定期整理**
   * **加入即時提醒 (`第 0 天`)**：新成員加入時，優先發送歡迎與驗證提醒私訊；若對方關閉伺服器私訊，則自動改在驗證頻道 `<#1575875890519351546>` 標記提醒，待其領取身分組後自動刪除該則頻道訊息。
   * **一鍵手動催促 (`/提醒驗證`)**：管理員可隨時輸入補充提示（或留空直接送出），一鍵私訊全伺服器尚未取得「已驗證」身分組的成員。
   * **每日凌晨 `00:00` 自動巡檢 (`第 6 天預告 / 第 7 天移出`)**：
     * **第 6 天凌晨 00:00**：向仍未完成驗證的成員發送溫和提醒私訊，預告隔日凌晨將依規則移出。
     * **第 7 天凌晨 00:00**：執行前強制向 Discord API 即時複查身分組狀態（杜絕快取延遲誤踢）；確認仍未持有 `1575876351154462750` 後，先私訊附上重返邀請連結 (`https://discord.gg/ABUmsKcnPu`) 再友善移出成員名單。

---

## 🏗️ 二、 技術棧與託管架構

* **執行環境**：Node.js (v18 / v20+) + `discord.js` v14 + `express`
* **雲端資料庫**：Firebase Admin SDK（Cloud Firestore）
* **託管平台**：**Railway**（綁定 GitHub `main` 分支自動部署，透過 Discord Gateway WebSocket 心跳保持 24 小時常駐在線）
* **網路與穩定性防護**：
  * 程式最頂端強制執行 IPv4 優先（`dns.setDefaultResultOrder('ipv4first')`）並關閉 Node 20 `autoSelectFamily`，避免容器環境下 REST 請求掛起。
  * 內建全域防崩潰攔截（`unhandledRejection` / `uncaughtException`）、Discord API 網路狀態探測、REST 限流監聽與 120 秒連線看門狗。

---

## 📂 三、 專案目錄與模組分工（「哪一個分管哪一個」）

```text
treehole-bot/
├── index.js                              # 總機入口、網路防護、排程啟動與動態載入器
├── package.json                          # 專案套件相依清單與啟動腳本
├── config/                               # 【設定檔區】常數與身分組 ID 設定
│   ├── constants.js                      # 系統通用常數、已驗證身分組 ID、字數與節流上限
│   └── bossRoles.js                      # 突襲王通知身分組清單（新增/修改王只需改這支）
├── commands/                             # 【斜線指令區】定義 `/` 指令介面與觸發入口
│   ├── createRaid.js                     # `/開團`：彈出乾淨開團表單
│   ├── setupBossPanel.js                 # `/發送通知面板`：建立突襲王通知領取面板
│   └── remindVerify.js                   # `/提醒驗證`：管理員一鍵私訊提醒未驗證成員
├── events/                               # 【事件監聽區】被動監聽 Discord 伺服器動態
│   ├── ready.js                          # 機器人上線時同步伺服器指令並預熱成員快取
│   ├── interactionCreate.js              # 互動總路由器（分派指令、按鈕、選單、Modal 表單）
│   ├── messageCreate.js                  # 監聽頻道訊息（樣式開團、回覆字卡點名、全服 @ 私訊）
│   ├── guildMemberAdd.js                 # 監聽新人加入（立即發送歡迎驗證私訊或頻道備援提醒）
│   └── guildMemberUpdate.js              # 監聽身分組變更（取得已驗證後自動刪除頻道提醒）
├── handlers/                             # 【核心業務區】實際執行商業邏輯與資料庫讀寫
│   ├── raidHandler.js                    # 報團字卡渲染、報名/審核、回覆點名、修改時間通知
│   ├── bossRoleHandler.js                # 突襲王身分組領取/退訂、自動補發「已驗證」身分組
│   ├── verifyRemindHandler.js            # 篩選未驗證成員、批次安全私訊與寫入發送紀錄
│   └── unverifiedCleanupHandler.js       # 每日台灣時間 00:00 巡檢（第 6 天提醒、第 7 天移出）
└── utils/                                # 【共用工具區】底層輔助函式
    ├── discordHelper.js                  # 跨頻道與私訊成員解析、安全私訊發送、節流休眠
    └── firestoreHelper.js                # 寫入 Firestore 前遞迴過濾 null/undefined 與去重
```

### 各模組詳細職責對照表

| 檔案路徑 | 分管職責與功能說明 |
| :--- | :--- |
| **`index.js`** | **程式總機**：檢查環境變數、初始化 Firebase 單例、建立 Discord Client、動態載入 `commands/` 與 `events/`、啟動 Express 保活伺服器、掛載 120 秒連線看門狗與每日凌晨自動整理排程。 |
| **`config/constants.js`** | **系統常數中心**：集中管理 `ROLES.registered` (`1575876351154462750`)、Embed 標題長度限制、批次私訊間隔延遲 (`DM_BATCH_DELAY_MS`) 等通用參數。 |
| **`config/bossRoles.js`** | **突襲王清單設定**：獨立存放所有突襲王的名稱、圖示與對應身分組 ID。日後若要新增或調整突襲王通知，只需修改此檔案。 |
| **`commands/createRaid.js`** | **開團表單介面**：定義 `/開團` 斜線指令，收到指令後立即呼叫 `showModal()` 彈出開團設定表單。 |
| **`commands/setupBossPanel.js`** | **通知面板建立指令**：定義 `/發送通知面板` 指令（限管理員），在指定頻道產生常駐的突襲王身分組領取介面。 |
| **`commands/remindVerify.js`** | **驗證提醒指令**：定義 `/提醒驗證` 指令（限具備「管理身分組」權限使用），彈出單一「補充提示訊息（選填）」輸入視窗。 |
| **`events/ready.js`** | **上線初始化**：當 Discord Gateway 連線完成後，清除舊全域指令、註冊伺服器最新 Slash 指令並載入成員快取。 |
| **`events/interactionCreate.js`** | **互動總路由器**：所有按鈕點擊、下拉選單選擇、表單送出與斜線指令都會先經過這裡，再精準派發給 `raidHandler`、`bossRoleHandler` 或 `verifyRemindHandler`。 |
| **`events/messageCreate.js`** | **訊息自動化監聽**：負責偵測頻道內的「固定開團樣式文字」轉字卡、團長「回覆字卡」快速點名，以及全伺服器 `@` 提及自動私訊。 |
| **`events/guildMemberAdd.js`** | **新人報到引導**：成員加入後等待 2 秒，若無 `1575876351154462750` 則發送歡迎驗證私訊；若對方關閉私訊，改在 `<#1575875890519351546>` 標記提醒並記錄訊息 ID。 |
| **`events/guildMemberUpdate.js`** | **驗證完成自動清理**：偵測到成員剛獲得 `1575876351154462750` 時，自動刪除當初在驗證頻道發送的 `@` 備援提醒訊息，並移除未驗證追蹤紀錄。 |
| **`handlers/raidHandler.js`** | **報團系統核心**：處理字卡渲染、單行緊湊排版、正取/備取名額計算、備取打勾審核、回覆點名寫入與修改出團時間私訊通知。 |
| **`handlers/bossRoleHandler.js`** | **身分組發放核心**：處理成員領取/取消突襲王通知身分組，並在領取時自動檢查並補發「已驗證」身分組。 |
| **`handlers/verifyRemindHandler.js`** | **手動提醒執行核心**：執行 `/提醒驗證` 送出後的邏輯，篩選未驗證真人成員、排隊發送私訊並記錄未送達名單至 Firestore。 |
| **`handlers/unverifiedCleanupHandler.js`** | **每日凌晨巡檢核心**：鎖定台灣時間（UTC+8）`00:00` 執行，處理第 6 天預告私訊、第 7 天即時複查身分組、發送重返連結私訊並執行友善移出。 |
| **`utils/discordHelper.js`** | **Discord 安全操作工具**：提供 `safeSendDM()`（當成員關閉私訊時安全捕捉錯誤而不中斷批次任務）與 `sleep()` 節流延遲工具。 |
| **`utils/firestoreHelper.js`** | **資料庫清洗工具**：提供 `sanitizeData()`，確保寫入 Firestore 的物件不含 `undefined` 或非法值。 |

---

## 🗄️ 四、 Firebase Firestore 資料表結構

機器人會自動在 Firestore 建立並維護以下集合（Collections）：

* **`raids`**：儲存所有進行中與歷史報團的標題、團長、出團時間、正取名單、備取名單與字卡訊息 ID。
* **`system_config/unverified_cleanup`**：記錄自動整理功能的啟用基準時間 (`enabledAtMs`) 與每日巡檢執行紀錄 (`lastRunDate`)，確保功能上線前已存在的舊成員同樣享有完整 7 天寬限期。
* **`unverified_tracking`**：暫存目前尚未完成驗證的成員追蹤資料（加入時間、頻道備援訊息 ID、第 6 天提醒時間）；成員一旦驗證完成或滿 7 天移出後，該筆文件會自動刪除。
* **`unverified_kick_logs`**：留存每次第 7 天自動移出的完整稽核紀錄（包含成員 ID、名稱、檢查當下持有的所有身分組 ID `rolesAtCheck`、私訊是否送達與執行時間）。
* **`verify_remind_logs`**：留存管理員每次手動執行 `/提醒驗證` 的執行時間、總未驗證人數、私訊送達人數與關閉私訊名單。

---

## ⚙️ 五、 Discord 伺服器前置設定與環境變數

### 1. Discord Developer Portal 與伺服器權限檢查
* **Privileged Gateway Intents（Bot 頁面）**：必須開啟 **`SERVER MEMBERS INTENT`** 與 **`MESSAGE CONTENT INTENT`**。
* **身分組階層順序（重要）**：在「伺服器設定 $\rightarrow$ 身分組」中，必須將 **`Treehole-bot`** 拖曳至 **「已驗證」** 與 **所有突襲王身分組** 的**上方**，否則機器人無法發放身分組或移出未驗證成員。
* **機器人必要權限**：
  * `管理身分組 (Manage Roles)`：發放與移除突襲王及已驗證身分組。
  * `管理訊息 (Manage Messages)`：自動刪除固定樣式開團原文與驗證完成後的頻道備援提醒。
  * `踢出成員 (Kick Members)`：執行第 7 天未驗證帳號定期整理。
  * `發送訊息 / 嵌入連結 / 讀取訊息歷史`。

### 2. 雲端託管環境變數（Railway Variables）

| 變數名稱 | 說明 |
| :--- | :--- |
| `DISCORD_TOKEN` | Discord 機器人登入密鑰 |
| `CLIENT_ID` | Discord 應用程式 ID（用於註冊斜線指令） |
| `GUILD_ID` | 「大夥的樹洞」伺服器 ID |
| `FIREBASE_SERVICE_ACCOUNT` | Firebase 服務帳戶金鑰（完整單行 JSON 字串） |
| `PORT` | Express 保活伺服器監聽埠號（預設填 `3000`） |

### 3. Railway 方案維護提醒
* 新帳號預設為 30 天 / $5 美元試用額度；試用期滿若服務暫停，前往 Railway 後台的 **Account $\rightarrow$ Plans** 切換為 **$0 的 Free Plan** 並重新部署，即可繼續享有每月 $5 免費額度（輕量級機器人每月消耗約 $1～$2 美元）。

---

## 🛡️ 六、 開發與維護鐵律

1. **Modal 3 秒生死線**：呼叫 `interaction.showModal()` 前**絕對嚴禁**呼叫 `deferReply()`；表單送出後（`isModalSubmit`）必須在第一行立刻執行 `await interaction.deferReply({ ephemeral: true })`。
2. **無干擾輸入框設計**：所有 Modal 表單輸入框不設定灰色預設提示字（Placeholder），保持操作介面乾淨直覺。
3. **防誤踢即時複查原則**：任何涉及移出成員的自動化排程，在執行 `member.kick()` 前**必須**透過 `guild.members.fetch({ user: id, force: true })` 向 Discord API 取得最新即時身分組狀態，嚴禁僅憑記憶體快取執行移出。
4. **單一實例運行**：若保留 Render 作為冷備援，務必將 Render 的 `Auto-Deploy` 設為 `Off` 並將 `DISCORD_TOKEN` 改名封存，避免兩台主機同時登入搶線導致字卡與私訊重複發送。
