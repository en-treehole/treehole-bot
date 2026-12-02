/**
 * config/bossRoles.js
 * 【突襲王開團通知身分組 - 獨立管理設定檔】
 *
 * 新增方式：直接複製任一區塊貼上，修改 name（顯示名稱）與 roleId（Discord 身分組 ID）即可。
 * 欄位說明：
 * - name        : 下拉選單與通知訊息顯示的王名稱（必填）
 * - roleId      : 對應的 Discord 身分組 ID（必填）
 * - emoji       : 選單左側顯示的圖示（選填，可留空或填寫 Unicode 表情）
 * - description : 選單內的簡短說明（選填）
 */

module.exports = [
  {
    name: '普通拉圖斯',
    roleId: '1575874428334637257',
    emoji: '⏰',
    description: '接收普通拉圖斯開團與缺人通知'
  },
  {
    name: '殘暴炎魔',
    roleId: '1577517770139242648',
    emoji: '🔥',
    description: '接收殘暴炎魔開團與缺人通知'
  },
  {
    name: '困難拉圖斯',
    roleId: '1575874474547347620',
    emoji: '💥',
    description: '接收困難拉圖斯開團與缺人通知'
  },
  {
    name: '闇黑龍王',
    roleId: '1575874518457520148',
    emoji: '🐉',
    description: '接收闇黑龍王開團與缺人通知'
  },
  {
    name: '艾畢奈亞',
    roleId: '1575874558320312360',
    emoji: '🧚',
    description: '接收艾畢奈亞開團與缺人通知'
  },
  {
    name: '克雷塞爾',
    roleId: '1575874600947159170',
    emoji: '🌳',
    description: '接收克雷塞爾開團與缺人通知'
  },
  {
    name: '阿卡依農',
    roleId: '1575874623671898182',
    emoji: '⏳',
    description: '接收阿卡依農開團與缺人通知'
  }
];
 
