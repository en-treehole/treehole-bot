/**
 * config/constants.js
 * 系統通用常數、基礎身分組與 Discord API 安全上限設定
 */

module.exports = {
  ROLES: {
    // 成員選擇任一突襲王通知類別後，自動發放的「已登錄」身分組 ID
    registered: '1575876351154462750'
  },

  LIMITS: {
    SELECT_MENU_MAX: 25,
    TITLE_MAX: 100,
    MAX_RAID_SLOTS: 50,
    DM_BATCH_DELAY_MS: 350 // 群發私訊安全間隔（毫秒），避免觸發 Discord Rate Limit
  }
};
