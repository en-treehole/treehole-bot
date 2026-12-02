/**
 * config/constants.js
 * 系統通用常數與 Discord API 安全上限設定
 */

module.exports = {
  LIMITS: {
    SELECT_MENU_MAX: 25,
    TITLE_MAX: 100,
    MAX_RAID_SLOTS: 50,
    DM_BATCH_DELAY_MS: 350 // 群發私訊安全間隔（毫秒），避免觸發 Discord Rate Limit
  }
};
