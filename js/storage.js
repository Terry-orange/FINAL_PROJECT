/* ==========================================================================
   AI簡帳 — 資料儲存、本地時間與預設分類模組 (js/storage.js)
   ========================================================================== */

const STORAGE_KEY = 'smart-ledger:v2';
const AI_CONFIG_KEY = 'smart-ledger:ai-config';
const MENU_DB_KEY = 'smart-ledger:menu-db';

const DEFAULT_CATEGORIES = [
  { id: 'food', type: 'expense', name: '餐飲', icon: '🍱', defaultNecessary: true },
  { id: 'shopping', type: 'expense', name: '購物', icon: '🛍️', defaultNecessary: false },
  { id: 'transport', type: 'expense', name: '交通', icon: '🚌', defaultNecessary: true },
  { id: 'housing', type: 'expense', name: '居住', icon: '🏠', defaultNecessary: true },
  { id: 'medical', type: 'expense', name: '醫療', icon: '💊', defaultNecessary: true },
  { id: 'entertainment', type: 'expense', name: '娛樂', icon: '🎮', defaultNecessary: false },
  { id: 'other_expense', type: 'expense', name: '其他支出', icon: '📦', defaultNecessary: true },
  { id: 'salary', type: 'income', name: '薪資', icon: '💼' },
  { id: 'bonus', type: 'income', name: '獎金', icon: '🎁' },
  { id: 'investment', type: 'income', name: '投資收益', icon: '📈' },
  { id: 'refund', type: 'income', name: '退款／回饋', icon: '♻️' },
  { id: 'other_income', type: 'income', name: '其他收入', icon: '💰' }
];

const DEFAULT_METHODS = [
  { id: 'cash', type: 'expense', name: '現金', icon: '💵' },
  { id: 'card', type: 'expense', name: '信用卡', icon: '💳' },
  { id: 'mobile', type: 'expense', name: '行動支付', icon: '📱' },
  { id: 'transit', type: 'expense', name: '電子票證', icon: '🪪' },
  { id: 'transfer', type: 'expense', name: '轉帳', icon: '🏦' },
  { id: 'bank_in', type: 'income', name: '銀行入帳', icon: '🏦' },
  { id: 'cash_in', type: 'income', name: '現金收款', icon: '💵' },
  { id: 'mobile_in', type: 'income', name: '行動支付入帳', icon: '📱' },
  { id: 'other_in', type: 'income', name: '其他轉帳', icon: '🔁' }
];

/* 本地時間工具（嚴禁使用 UTC 截斷日期） */
const TimeUtil = {
  pad: (n) => String(n).padStart(2, '0'),
  today(d = new Date()) {
    return `${d.getFullYear()}-${this.pad(d.getMonth() + 1)}-${this.pad(d.getDate())}`;
  },
  nowTime(d = new Date()) {
    return `${this.pad(d.getHours())}:${this.pad(d.getMinutes())}`;
  },
  currentMonth(d = new Date()) {
    return `${d.getFullYear()}-${this.pad(d.getMonth() + 1)}`;
  },
  daysAgo(n) {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return this.today(d);
  },
  diffDays(dateStr, refDateStr = this.today()) {
    if (!dateStr) return null;
    const [y1, m1, d1] = dateStr.split('-').map(Number);
    const [y2, m2, d2] = refDateStr.split('-').map(Number);
    if (!y1 || !y2) return null;
    return Math.round((new Date(y2, m2 - 1, d2) - new Date(y1, m1 - 1, d1)) / 86400000);
  },
  daysInMonth(ym) {
    const [y, m] = ym.split('-').map(Number);
    return new Date(y, m, 0).getDate();
  },
  shiftMonth(ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${this.pad(d.getMonth() + 1)}`;
  },
  formatHeader(d = new Date()) {
    const days = ['日', '一', '二', '三', '四', '五', '六'];
    return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日（週${days[d.getDay()]}） ${this.pad(d.getHours())}:${this.pad(d.getMinutes())}`;
  }
};

function genId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtMoney(n) {
  return 'NT$ ' + Math.round(Number(n) || 0).toLocaleString('zh-TW');
}

const Storage = {
  createBlankState() {
    return {
      version: 2,
      theme: 'light',
      themeMode: 'system',
      budget: 20000,
      monthlyBudgets: {},
      transactions: [],
      customCategories: [],
      categoryOverrides: {},
      customMethods: [],
      methodOverrides: {},
      savingsGoals: [],
      favorites: { shops: [] }
    };
  },

  createDemoState() {
    const base = this.createBlankState();
    base.budget = 15000;
    base.transactions = [
      { id: genId(), type: 'income', store: '工讀與生活費', category: 'salary', amount: 18500, payment: 'bank_in', date: TimeUtil.daysAgo(14), time: '09:00', note: '本月生活費入帳', originalPrice: 0, fixed: false, necessary: true, items: [] },
      { id: genId(), type: 'expense', store: '學校附近自助餐', category: 'food', amount: 115, payment: 'cash', date: TimeUtil.daysAgo(0), time: '12:15', note: '雞腿便當＋青菜', originalPrice: 0, fixed: false, necessary: true, items: [{ name: '雞腿便當', qty: 1, unitPrice: 115, subtotal: 115, matchedFavorite: true }] },
      { id: genId(), type: 'expense', store: '迷客夏', category: 'food', amount: 70, payment: 'mobile', date: TimeUtil.daysAgo(1), time: '15:20', note: '珍珠伯爵紅茶拿鐵（大）', originalPrice: 75, fixed: false, necessary: false, items: [{ name: '珍珠伯爵紅茶拿鐵（大）', qty: 1, unitPrice: 70, subtotal: 70, matchedFavorite: true }] },
      { id: genId(), type: 'expense', store: '八方雲集', category: 'food', amount: 135, payment: 'mobile', date: TimeUtil.daysAgo(2), time: '18:40', note: '招牌鍋貼10顆＋酸辣湯', originalPrice: 0, fixed: false, necessary: true, items: [{ name: '招牌鍋貼 10顆', qty: 1, unitPrice: 70, subtotal: 70, matchedFavorite: true }, { name: '酸辣湯', qty: 1, unitPrice: 40, subtotal: 40, matchedFavorite: false }, { name: '燙青菜', qty: 1, unitPrice: 25, subtotal: 25, matchedFavorite: false }] },
      { id: genId(), type: 'expense', store: '7-ELEVEN', category: 'food', amount: 88, payment: 'mobile', date: TimeUtil.daysAgo(3), time: '08:25', note: 'i珍食折扣早餐', originalPrice: 125, fixed: false, necessary: true, items: [{ name: '炙燒明太子鮭魚飯糰', qty: 1, unitPrice: 29, subtotal: 29, matchedFavorite: false }, { name: 'CITY CAFE 大冰拿鐵', qty: 1, unitPrice: 59, subtotal: 59, matchedFavorite: false }] },
      { id: genId(), type: 'expense', store: '宿舍房租與水電', category: 'housing', amount: 5500, payment: 'transfer', date: TimeUtil.daysAgo(5), time: '10:00', note: '每月固定房租', originalPrice: 0, fixed: true, necessary: true, items: [] },
      { id: genId(), type: 'expense', store: '捷運 TPASS 月票', category: 'transport', amount: 1200, payment: 'transit', date: TimeUtil.daysAgo(7), time: '08:10', note: '通勤月票', originalPrice: 0, fixed: true, necessary: true, items: [] },
      { id: genId(), type: 'expense', store: '鮮茶道', category: 'food', amount: 60, payment: 'mobile', date: TimeUtil.daysAgo(11), time: '14:30', note: '紅/綠茶拿鐵 L', originalPrice: 0, fixed: false, necessary: false, items: [{ name: '紅/綠茶拿鐵', qty: 1, unitPrice: 60, subtotal: 60, matchedFavorite: true }] },
      { id: genId(), type: 'expense', store: '丹丹漢堡', category: 'food', amount: 109, payment: 'cash', date: TimeUtil.daysAgo(13), time: '11:45', note: '1號餐（赤肉麵線焿＋脆皮炸雞）', originalPrice: 0, fixed: false, necessary: true, items: [{ name: '1號餐（赤肉麵線焿＋脆皮炸雞）', qty: 1, unitPrice: 109, subtotal: 109, matchedFavorite: true }] },
      { id: genId(), type: 'expense', store: '誠品書店', category: 'shopping', amount: 420, payment: 'card', date: TimeUtil.daysAgo(9), time: '16:15', note: '參考書（會員折扣）', originalPrice: 465, fixed: false, necessary: false, items: [] }
    ];
    base.savingsGoals = [
      { id: genId(), name: '購買新筆電基金', target: 32000, saved: 14500, deadline: '2027-06-30', completed: false },
      { id: genId(), name: '暑假旅遊基金', target: 25000, saved: 8200, deadline: '2027-08-01', completed: false }
    ];
    base.favorites = {
      shops: [
        {
          id: 'fav-dandan', name: '丹丹漢堡', region: '南部', category: 'food', starred: true, note: '南部高CP值速食',
          dishes: [
            { id: genId(), name: '1號餐（赤肉麵線焿＋脆皮炸雞）', price: 109, starred: true, note: '附紅茶牛奶' },
            { id: genId(), name: '5號餐（鮮脆雞腿堡＋玉米濃湯）', price: 104, starred: true, note: '雞腿堡酥脆' },
            { id: genId(), name: '11號餐（赤肉麵線焿＋經典排骨酥）', price: 89, starred: true, note: '月底百元省錢首選' },
            { id: genId(), name: '香酥米糕', price: 35, starred: false, note: '加點小點心' }
          ]
        },
        {
          id: 'fav-presotea', name: '鮮茶道', region: '南部', category: 'food', starred: true, note: '現萃茶順口',
          dishes: [
            { id: genId(), name: '阿里山冰茶 (L)', price: 30, starred: true, note: '無糖微冰' },
            { id: genId(), name: '紅/綠茶拿鐵 (L)', price: 60, starred: true, note: '下午茶最愛' }
          ]
        },
        {
          id: 'fav-milksha', name: '迷客夏', region: '南部', category: 'food', starred: true, note: '綠光鮮奶系列',
          dishes: [
            { id: genId(), name: '珍珠伯爵紅茶拿鐵（大）', price: 70, starred: true, note: '微糖少冰' },
            { id: genId(), name: '芋頭鮮奶（中）', price: 65, starred: true, note: '綿密好喝' }
          ]
        },
        {
          id: 'fav-bafang', name: '八方雲集', region: '全部', category: 'food', starred: true, note: '趕課方便吃',
          dishes: [
            { id: genId(), name: '招牌鍋貼 10顆＋酸辣湯', price: 110, starred: true, note: '' },
            { id: genId(), name: '韓式辣味鍋貼 8顆', price: 64, starred: true, note: '省錢吃法' }
          ]
        },
        {
          id: 'fav-ramen', name: '巷口豚骨拉麵', region: '南部', category: 'food', starred: true, note: '濃厚系拉麵',
          dishes: [
            { id: genId(), name: '特製叉燒豚骨拉麵', price: 220, starred: true, note: '預算夠時小犒賞' }
          ]
        },
        {
          id: 'fav-noodle', name: '阿明切仔麵', region: '南部', category: 'food', starred: false, note: '巷口銅板價老店',
          dishes: [
            { id: genId(), name: '乾意麵（大）＋貢丸湯', price: 75, starred: true, note: '省錢吃得飽' }
          ]
        }
      ]
    };
    return base;
  },

  migrate(s) {
    const base = this.createBlankState();
    const merged = { ...base, ...s };
    if (!Array.isArray(merged.transactions)) merged.transactions = [];
    if (!merged.monthlyBudgets || typeof merged.monthlyBudgets !== 'object') merged.monthlyBudgets = {};
    if (!Array.isArray(merged.customCategories)) merged.customCategories = [];
    if (!merged.categoryOverrides) merged.categoryOverrides = {};
    if (!Array.isArray(merged.customMethods)) merged.customMethods = [];
    if (!merged.methodOverrides) merged.methodOverrides = {};
    if (!Array.isArray(merged.savingsGoals)) merged.savingsGoals = [];
    if (!merged.favorites || !Array.isArray(merged.favorites.shops)) merged.favorites = { shops: [] };
    return merged;
  },

  load() {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    try { return this.migrate(JSON.parse(raw)); } catch { return this.createBlankState(); }
  },

  save(state) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  },

  async loadMenuShops() {
    try {
      const cached = localStorage.getItem(MENU_DB_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}

    try {
      const res = await fetch('./data/shops.json');
      if (res.ok) {
        const json = await res.json();
        const shops = Array.isArray(json) ? json : (Array.isArray(json.shops) ? json.shops : []);
        if (shops.length > 0) {
          this.saveMenuShops(shops);
          return shops;
        }
      }
    } catch {}

    // file:// 雙擊開啟無法 fetch 時的內建備援菜單
    return [
      {
        id: 'dain-dain-hamburger-south-001', name: '丹丹漢堡', region: '南部', branch: '台南／高雄／屏東各分店',
        menu: [{ category: '精選定食餐', items: [
          { name: '1號餐（赤肉麵線焿＋脆皮炸雞）', price: 109, note: '附 29 元飲料' },
          { name: '5號餐（鮮脆雞腿堡＋玉米濃湯）', price: 104, note: '附 29 元飲料' },
          { name: '9號餐（赤肉麵線焿＋鮮脆雞腿堡）', price: 119, note: '附 29 元飲料' },
          { name: '11號餐（赤肉麵線焿＋經典排骨酥）', price: 89, note: '附 29 元飲料' }
        ]}]
      },
      {
        id: 'milksha-south-001', name: '迷客夏', region: '南部', branch: '南部一般門市',
        menu: [{ category: '醇濃鮮奶茶', items: [
          { name: '大正紅茶拿鐵 / 伯爵紅茶拿鐵', price: 50, prices: { '中': 50, '大': 60 }, note: '' },
          { name: '珍珠伯爵紅茶拿鐵', price: 60, prices: { '中': 60, '大': 70 }, note: '' },
          { name: '芋頭鮮奶', price: 65, prices: { '中': 65, '大': 85 }, note: '' }
        ]}]
      },
      {
        id: 'presotea-south-001', name: '鮮茶道', region: '南部', branch: '彰投・雲嘉南・高屏區門市',
        menu: [{ category: '鮮淬茶與奶茶', items: [
          { name: '阿里山冰茶 / 頂級茉莉綠茶', price: 30, prices: { 'L': 30, '瓶': 60 }, note: '' },
          { name: '紅/綠茶拿鐵', price: 60, prices: { 'L': 60, '瓶': 100 }, note: '' },
          { name: '熊貓黑糖珍奶茶', price: 70, prices: { 'L': 70 }, note: '' }
        ]}]
      }
    ];
  },

  saveMenuShops(shops) {
    localStorage.setItem(MENU_DB_KEY, JSON.stringify(shops));
  }
};
