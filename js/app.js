/* ==========================================================================
   AI簡帳 — 主畫面渲染與互動控制器 (js/app.js)
   ========================================================================== */

const App = {
  state: null,
  menuShops: [],
  page: 'dashboard',
  selectedMonth: TimeUtil.currentMonth(),
  analyticsType: 'expense',
  favTab: 'shops', // 'shops' | 'starred_dishes' | 'menu_library'
  recordFilter: {
    q: '', type: 'all', category: 'all', sort: 'date_desc', page: 1,
    showAdv: false, fixed: 'all', necessary: 'all', hasSavings: false,
    minAmount: '', maxAmount: '', startDate: '', endDate: ''
  },
  eatSeed: 0,
  eatPenaltyDays: 5,
  _photoCompressed: null,
  _modalItems: [],
  _modalFavShop: false,

  async boot() {
    const cfg = AIService.loadConfig();
    this.eatPenaltyDays = cfg.eatPenaltyDays || 5;

    // 非同步載入 agent.md 與本地菜單庫 data/shops.json
    AIService.loadAgentRules();
    this.menuShops = await Storage.loadMenuShops();

    const loaded = Storage.load();
    if (!loaded) {
      this.state = Storage.createBlankState();
      this.applyTheme();
      document.getElementById('welcomeScreen').classList.add('open');
    } else {
      this.state = loaded;
      this.applyTheme();
      this.renderAll();
    }

    this.updateHeaderClock();
    setInterval(() => this.updateHeaderClock(), 30000);

    if (window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        if (this.state && this.state.themeMode === 'system') this.applyTheme();
      });
    }
  },

  saveState() {
    Storage.save(this.state);
    this.updateNavBadges();
  },

  initWithDemo() {
    this.state = Storage.createDemoState();
    this.saveState();
    document.getElementById('welcomeScreen').classList.remove('open');
    this.applyTheme();
    this.renderAll();
    this.toast('已載入示範資料');
  },

  initBlank() {
    this.state = Storage.createBlankState();
    this.saveState();
    document.getElementById('welcomeScreen').classList.remove('open');
    this.applyTheme();
    this.renderAll();
    this.toast('已建立空白帳本');
  },

  updateHeaderClock() {
    const el = document.getElementById('headerLocalDate');
    if (el) el.textContent = TimeUtil.formatHeader(new Date());
  },

  applyTheme() {
    const mode = this.state?.themeMode || 'system';
    const sysDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const effective = mode === 'system' ? (sysDark ? 'dark' : 'light') : mode;
    document.documentElement.setAttribute('data-theme', effective);
  },

  setThemeMode(mode) {
    this.state.themeMode = mode;
    this.state.theme = mode === 'dark' ? 'dark' : 'light';
    this.saveState();
    this.applyTheme();
    this.renderPage();
  },

  go(page) {
    this.page = page;
    document.querySelectorAll('.nav-item, .mobile-nav-btn').forEach(el => {
      el.classList.toggle('active', el.dataset.page === page);
    });
    const titles = { dashboard: '首頁', favorites: '我的最愛', records: '紀錄', analytics: '分析', settings: '設定' };
    document.getElementById('pageTitle').textContent = titles[page] || 'AI簡帳';
    this.renderPage();
    if (page === 'settings' && AIService.isGeminiReady() && (!this._geminiModels || this._geminiModels.length === 0)) {
      this.fetchGeminiModels(true);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  updateNavBadges() {
    const txEl = document.getElementById('navTxCount');
    const favEl = document.getElementById('navFavCount');
    if (txEl) txEl.textContent = (this.state?.transactions || []).length;
    if (favEl) {
      const starredDishes = (this.state?.favorites?.shops || []).reduce((acc, s) => acc + s.dishes.filter(d => d.starred).length, 0);
      favEl.textContent = starredDishes;
    }
    const cfg = AIService.loadConfig();
    const ready = AIService.isGeminiReady(cfg);
    const dot = document.getElementById('sidebarAiDot');
    const lbl = document.getElementById('sidebarAiLabel');
    const sub = document.getElementById('sidebarAiSub');
    if (dot && lbl && sub) {
      dot.className = 'status-dot ' + (ready ? 'online' : 'demo');
      lbl.textContent = ready ? 'Gemini 已連線' : '示範模式';
      sub.textContent = ready ? (cfg.geminiModel || 'gemini-2.5-flash') : '前往 API 設定';
    }
  },

  /* 分類與付款方式 */
  getCategories(type = null) {
    const ov = this.state.categoryOverrides || {};
    const list = [
      ...DEFAULT_CATEGORIES.map(c => ({ ...c, ...(ov[c.id] || {}), isDefault: true })),
      ...(this.state.customCategories || []).map(c => ({ ...c, isDefault: false }))
    ];
    return type ? list.filter(c => c.type === type) : list;
  },
  getCategoryById(id) {
    return this.getCategories().find(c => c.id === id) || { id, name: id || '未分類', icon: '📌', type: 'expense', defaultNecessary: true };
  },
  getMethods(type = null) {
    const ov = this.state.methodOverrides || {};
    const list = [
      ...DEFAULT_METHODS.map(m => ({ ...m, ...(ov[m.id] || {}), isDefault: true })),
      ...(this.state.customMethods || []).map(m => ({ ...m, isDefault: false }))
    ];
    return type ? list.filter(m => m.type === type) : list;
  },
  getMethodById(id) {
    return this.getMethods().find(m => m.id === id) || { id, name: id || '未指定', icon: '💳' };
  },
  getFirstActiveId(kind, type) {
    const list = kind === 'cat' ? this.getCategories(type) : this.getMethods(type);
    const active = list.find(x => !x.disabled && !x.deleted);
    return active ? active.id : (list[0]?.id || '');
  },

  /* 月份統計 */
  getEffectiveBudget(ym) {
    if (this.state.monthlyBudgets && this.state.monthlyBudgets[ym] !== undefined) {
      return Number(this.state.monthlyBudgets[ym]) || 0;
    }
    return Number(this.state.budget) || 0;
  },
  getMonthStats(ym) {
    const txs = (this.state.transactions || []).filter(t => (t.date || '').startsWith(ym));
    let income = 0, expense = 0, savings = 0;
    const catMap = {};
    for (const t of txs) {
      const amt = Number(t.amount) || 0;
      if (t.type === 'income') income += amt;
      else {
        expense += amt;
        const orig = Number(t.originalPrice) || 0;
        if (orig > amt) savings += (orig - amt);
        catMap[t.category] = (catMap[t.category] || 0) + amt;
      }
    }
    const budget = this.getEffectiveBudget(ym);
    const usagePct = budget > 0 ? Math.min(100, Math.round((expense / budget) * 100)) : 0;
    const rawPct = budget > 0 ? (expense / budget) * 100 : 0;
    const remaining = budget > 0 ? Math.max(0, budget - expense) : 0;
    const catRanking = Object.entries(catMap)
      .map(([id, total]) => ({ cat: this.getCategoryById(id), total }))
      .sort((a, b) => b.total - a.total);
    return { txs, income, expense, savings, budget, usagePct, rawPct, remaining, catRanking };
  },

  renderAll() {
    this.updateNavBadges();
    this.renderPage();
  },
  renderPage() {
    const el = document.getElementById('mainContent');
    if (!el) return;
    if (this.page === 'dashboard') el.innerHTML = this.renderDashboard();
    else if (this.page === 'favorites') el.innerHTML = this.renderFavorites();
    else if (this.page === 'records') el.innerHTML = this.renderRecords();
    else if (this.page === 'analytics') el.innerHTML = this.renderAnalytics();
    else if (this.page === 'settings') el.innerHTML = this.renderSettings();
  },

  /* ========================================================================
     首頁
     ======================================================================== */
  renderDashboard() {
    const st = this.getMonthStats(this.selectedMonth);
    const isSurplus = st.income >= st.expense;
    const netLabel = isSurplus ? '本月結餘' : '本月淨支出';
    const netVal = isSurplus ? (st.income - st.expense) : (st.expense - st.income);
    const netCls = isSurplus ? 'green' : 'accent';

    let alertHtml = '';
    if (st.budget > 0 && st.rawPct >= 100) {
      alertHtml = `<div class="alert alert-danger"><span>本月支出已達預算 ${Math.round(st.rawPct)}%（超支 ${fmtMoney(st.expense - st.budget)}）</span><button class="btn btn-sm btn-danger" onclick="App.openEatModal()">今天吃什麼</button></div>`;
    } else if (st.budget > 0 && st.rawPct >= 80) {
      alertHtml = `<div class="alert alert-warn"><span>本月預算已使用 ${Math.round(st.rawPct)}%，剩餘 ${fmtMoney(st.remaining)}</span><button class="btn btn-sm btn-secondary" onclick="App.openEatModal()">今天吃什麼</button></div>`;
    }

    const barCls = st.rawPct >= 100 ? 'red' : (st.rawPct >= 80 ? 'yellow' : '');
    const recent = st.txs
      .map((t, idx) => ({ t, idx }))
      .sort((a, b) => (`${b.t.date} ${b.t.time || '00:00'}`).localeCompare(`${a.t.date} ${a.t.time || '00:00'}`) || (a.idx - b.idx))
      .slice(0, 6)
      .map(x => x.t);

    // 整理帳本中所有有紀錄的月份，方便快速切換且不遺漏任何月份資料
    const monthCountMap = {};
    for (const t of (this.state.transactions || [])) {
      const ym = (t.date || '').slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(ym)) monthCountMap[ym] = (monthCountMap[ym] || 0) + 1;
    }
    const activeMonths = Object.keys(monthCountMap).sort((a, b) => b.localeCompare(a));

    let otherMonthBanner = '';
    if (st.txs.length === 0 && activeMonths.length > 0) {
      const latestYm = activeMonths[0];
      otherMonthBanner = `<div class="alert alert-info"><span>${this.selectedMonth} 目前尚無紀錄（其他月份共有 ${this.state.transactions.length} 筆）</span><button class="btn btn-primary btn-xs" onclick="App.setMonth('${latestYm}')">切換至 ${latestYm}</button></div>`;
    }

    return `
      <div class="month-bar">
        <div class="month-ctrl">
          <button class="btn btn-ghost btn-sm" onclick="App.changeMonth(-1)">◀</button>
          <input type="month" value="${this.selectedMonth}" onchange="App.setMonth(this.value)">
          <button class="btn btn-ghost btn-sm" onclick="App.changeMonth(1)">▶</button>
        </div>
      </div>

      ${otherMonthBanner}
      ${alertHtml}

      <div class="grid-4">
        <div class="kpi-card">
          <div class="kpi-label"><span>${netLabel}</span></div>
          <div class="kpi-value num ${netCls}">${fmtMoney(netVal)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>本月支出</span></div>
          <div class="kpi-value num">${fmtMoney(st.expense)}</div>
          <div class="kpi-sub num">省下 ${fmtMoney(st.savings)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>本月收入</span></div>
          <div class="kpi-value num green">${fmtMoney(st.income)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>本月預算 (${st.usagePct}%)</span></div>
          <div class="kpi-value num">${fmtMoney(st.remaining)}</div>
          <div class="progress-track" style="margin:3px 0;"><div class="progress-fill ${barCls}" style="width:${st.usagePct}%"></div></div>
          <div class="kpi-sub num">剩餘 / ${fmtMoney(st.budget)}</div>
        </div>
      </div>

      <!-- 快速記帳 3 入口 -->
      <div class="quick-grid">
        <button class="quick-btn featured" onclick="App.openPhotoModal()">
          <div class="quick-ico">📷</div>
          <div class="quick-title">拍照辨識</div>
        </button>
        <button class="quick-btn" onclick="App.openPriceModal()">
          <div class="quick-ico">🔍</div>
          <div class="quick-title">自動查價</div>
        </button>
        <button class="quick-btn" onclick="App.openTxModal()">
          <div class="quick-ico">✏️</div>
          <div class="quick-title">手動新增</div>
        </button>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <div class="card-title">支出分類排行</div>
            <button class="btn btn-ghost btn-sm" onclick="App.go('analytics')">查看分析 →</button>
          </div>
          ${st.catRanking.length === 0 ? '<div class="empty">本月尚無支出紀錄</div>' : st.catRanking.slice(0, 6).map(r => {
            const pct = st.expense > 0 ? Math.round((r.total / st.expense) * 100) : 0;
            return `<div class="rank-item">
              <div class="rank-top">
                <span>${r.cat.icon || '📌'} ${escHtml(r.cat.name)}</span>
                <span class="num">${fmtMoney(r.total)} <span style="color:var(--text-secondary);font-weight:500;">(${pct}%)</span></span>
              </div>
              <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
            </div>`;
          }).join('')}
        </div>

        <div class="card">
          <div class="card-header">
            <div class="card-title">最近紀錄</div>
            <button class="btn btn-ghost btn-sm" onclick="App.go('records')">全部紀錄 →</button>
          </div>
          ${recent.length === 0 ? '<div class="empty">本月尚無紀錄</div>' : `<div class="tx-list">${recent.map(t => this.renderTxRow(t, false)).join('')}</div>`}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div class="card-title">儲蓄目標</div>
          <button class="btn btn-soft btn-sm" onclick="App.openGoalModal()">新增目標</button>
        </div>
        ${(this.state.savingsGoals || []).length === 0
          ? '<div class="empty">尚未建立儲蓄目標</div>'
          : `<div class="grid-2">${this.state.savingsGoals.map(g => {
              const pct = g.target > 0 ? Math.min(100, Math.round((g.saved / g.target) * 100)) : 0;
              const remain = Math.max(0, g.target - g.saved);
              return `<div style="padding:16px;border-radius:14px;background:var(--bg-subtle);display:flex;flex-direction:column;gap:10px;">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                  <div>
                    <div style="font-weight:800;font-size:15px;">${escHtml(g.name)} ${g.completed ? '<span class="tag tag-green">已完成</span>' : ''}</div>
                    <div style="font-size:12px;color:var(--text-secondary);">${g.deadline ? '預計完成：' + escHtml(g.deadline) : '未設定期限'}</div>
                  </div>
                  <div style="display:flex;gap:4px;">
                    <button class="btn btn-ghost btn-xs" onclick="App.openGoalModal('${g.id}')">編輯</button>
                    <button class="btn btn-ghost btn-xs" onclick="App.deleteGoal('${g.id}')">刪除</button>
                  </div>
                </div>
                <div class="progress-track"><div class="progress-fill ${g.completed ? 'green' : ''}" style="width:${pct}%"></div></div>
                <div style="display:flex;justify-content:space-between;font-size:12.5px;" class="num">
                  <span>已累積 <strong>${fmtMoney(g.saved)}</strong> (${pct}%)</span>
                  <span style="color:var(--text-secondary);">尚差 ${fmtMoney(remain)} / ${fmtMoney(g.target)}</span>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button class="btn btn-secondary btn-xs" onclick="App.adjustGoal('${g.id}', -1000)">-1,000</button>
                  <button class="btn btn-secondary btn-xs" onclick="App.adjustGoal('${g.id}', -100)">-100</button>
                  <button class="btn btn-soft btn-xs" onclick="App.adjustGoal('${g.id}', 100)">+100</button>
                  <button class="btn btn-primary btn-xs" onclick="App.adjustGoal('${g.id}', 1000)">+1,000</button>
                </div>
              </div>`;
            }).join('')}</div>`}
      </div>
    `;
  },

  renderTxRow(t, showFullActions = true) {
    const cat = this.getCategoryById(t.category);
    const method = this.getMethodById(t.payment);
    const saved = t.type === 'expense' && Number(t.originalPrice) > Number(t.amount) ? (Number(t.originalPrice) - Number(t.amount)) : 0;
    const itemsHtml = (t.items && t.items.length > 0)
      ? `<div class="tx-items-mini">${t.items.map(it => `<span class="tag ${it.matchedFavorite ? 'tag-yellow' : ''}">${it.matchedFavorite ? '★ ' : ''}${escHtml(it.name)} $${it.subtotal}</span>`).join('')}</div>`
      : '';

    return `<div class="tx-row">
      <div class="tx-left">
        <div class="tx-ico ${t.type}">${cat.icon || '📌'}</div>
        <div class="tx-info">
          <div class="tx-store">
            <span>${escHtml(t.store)}</span>
            ${saved > 0 ? `<span class="tag tag-green num">省 ${fmtMoney(saved)}</span>` : ''}
            ${t.fixed ? '<span class="tag tag-blue">固定</span>' : ''}
            ${t.type === 'expense' && t.necessary === false ? '<span class="tag tag-purple">非必要</span>' : ''}
          </div>
          <div class="tx-meta num">
            <span>${escHtml(t.date)} ${escHtml(t.time || '')}</span>
            <span>· ${escHtml(cat.name)}</span>
            <span>· ${escHtml(method.name)}</span>
            ${t.note ? `<span>· ${escHtml(t.note)}</span>` : ''}
          </div>
          ${itemsHtml}
        </div>
      </div>
      <div class="tx-right">
        <div class="tx-amount num ${t.type}">${t.type === 'income' ? '+' : '-'}${fmtMoney(t.amount)}</div>
        ${showFullActions ? `<div class="tx-actions">
          <button class="btn btn-ghost btn-xs" onclick="App.openTxModal('${t.id}')">編輯</button>
          <button class="btn btn-ghost btn-xs" onclick="App.deleteTx('${t.id}')">刪除</button>
        </div>` : `<button class="btn btn-ghost btn-xs" onclick="App.openTxModal('${t.id}')">編輯</button>`}
      </div>
    </div>`;
  },

  /* ========================================================================
     我的最愛
     ======================================================================== */
  getShopLastVisit(shopName) {
    const today = TimeUtil.today();
    const key = shopName.trim().toLowerCase();
    let minDiff = null;
    for (const t of (this.state.transactions || [])) {
      if (t.type !== 'expense') continue;
      if (t.store.trim().toLowerCase() === key) {
        const d = TimeUtil.diffDays(t.date, today);
        if (d !== null && d >= 0 && (minDiff === null || d < minDiff)) minDiff = d;
      }
    }
    return minDiff;
  },

  renderFavorites() {
    const shops = this.state.favorites?.shops || [];
    const totalStarredDishes = shops.reduce((a, s) => a + s.dishes.filter(d => d.starred).length, 0);
    let bodyHtml = '';

    if (this.favTab === 'shops') {
      if (shops.length === 0) {
        bodyHtml = '<div class="card empty">尚未建立最愛店家，可點右上角「新增店家」或從「內建菜單庫」收藏。</div>';
      } else {
        bodyHtml = `<div class="grid-2">${shops.map(s => {
          const minDiff = this.getShopLastVisit(s.name);
          const visitTag = minDiff === null
            ? '<span class="tag tag-purple">尚未造訪</span>'
            : minDiff <= this.eatPenaltyDays
              ? `<span class="tag tag-yellow">近 ${minDiff} 天吃過</span>`
              : `<span class="tag tag-green">已 ${minDiff} 天沒吃</span>`;
          return `<div class="fav-shop-card">
            <div class="fav-shop-head">
              <div>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <button class="star-btn ${s.starred ? 'starred' : 'unstarred'}" onclick="App.toggleFavShopStar('${s.id}')">${s.starred ? '★' : '☆'}</button>
                  <strong style="font-size:16px;">${escHtml(s.name)}</strong>
                  ${s.region ? `<span class="tag">${escHtml(s.region)}</span>` : ''}
                  ${visitTag}
                </div>
                ${s.note ? `<div style="font-size:12.5px;color:var(--text-secondary);margin-top:4px;padding-left:30px;">${escHtml(s.note)}</div>` : ''}
              </div>
              <div style="display:flex;gap:4px;">
                <button class="btn btn-soft btn-xs" onclick="App.openAddDishModal('${s.id}')">新增餐點</button>
                <button class="btn btn-ghost btn-xs" onclick="App.deleteFavShop('${s.id}')">刪除</button>
              </div>
            </div>
            <div class="fav-dish-list">
              ${s.dishes.length === 0 ? '<div style="font-size:12.5px;color:var(--text-muted);padding:6px;">尚未加入餐點</div>' : s.dishes.map(d => `
                <div class="fav-dish-row">
                  <div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1;">
                    <button class="star-btn ${d.starred ? 'starred' : 'unstarred'}" onclick="App.toggleFavDishStar('${s.id}','${d.id}')">${d.starred ? '★' : '☆'}</button>
                    <div style="min-width:0;">
                      <div style="font-weight:700;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(d.name)}</div>
                      ${d.note ? `<div style="font-size:11.5px;color:var(--text-secondary);">${escHtml(d.note)}</div>` : ''}
                    </div>
                  </div>
                  <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                    <span class="num" style="font-weight:800;font-size:13.5px;color:var(--accent-text);">${d.price ? fmtMoney(d.price) : '未定價'}</span>
                    <button class="btn btn-secondary btn-xs" onclick="App.quickRecordFavorite('${s.id}','${d.id}')">記這道</button>
                    <button class="btn btn-ghost btn-xs" onclick="App.deleteFavDish('${s.id}','${d.id}')">✕</button>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>`;
        }).join('')}</div>`;
      }
    } else if (this.favTab === 'starred_dishes') {
      const starred = [];
      shops.forEach(s => s.dishes.filter(d => d.starred).forEach(d => starred.push({ shop: s, dish: d })));
      bodyHtml = starred.length === 0
        ? '<div class="card empty">尚未有星號餐點</div>'
        : `<div class="card"><div class="tx-list">${starred.map(({ shop, dish }) => {
            const minDiff = this.getShopLastVisit(shop.name);
            return `<div class="tx-row">
              <div class="tx-left">
                <div class="tx-ico" style="background:var(--yellow-soft);color:var(--yellow-text);">★</div>
                <div class="tx-info">
                  <div class="tx-store"><span>${escHtml(dish.name)}</span><span class="tag tag-accent">${escHtml(shop.name)}</span></div>
                  <div class="tx-meta">${dish.note ? escHtml(dish.note) + ' · ' : ''}${minDiff === null ? '尚未造訪' : `已 ${minDiff} 天沒吃`}</div>
                </div>
              </div>
              <div class="tx-right">
                <span class="tx-amount num">${fmtMoney(dish.price)}</span>
                <button class="btn btn-primary btn-xs" onclick="App.quickRecordFavorite('${shop.id}','${dish.id}')">記這道</button>
              </div>
            </div>`;
          }).join('')}</div></div>`;
    } else {
      this._menuLibraryItems = [];
      bodyHtml = this.menuShops.length === 0
        ? '<div class="card empty">尚未載入菜單庫（可至設定頁匯入 shops.json）。</div>'
        : `<div style="display:flex;flex-direction:column;gap:14px;">
            ${this.menuShops.map(ms => `<div class="card">
              <div class="card-header">
                <div>
                  <div class="card-title">${escHtml(ms.name)} <span class="tag tag-accent">${escHtml(ms.region || '一般')}</span></div>
                  <div class="card-sub">${escHtml(ms.branch || '')}</div>
                </div>
              </div>
              <div style="display:flex;flex-direction:column;gap:12px;">
                ${(ms.menu || []).map(cat => `<div>
                  <div style="font-size:12.5px;font-weight:800;color:var(--accent-text);margin-bottom:6px;">${escHtml(cat.category)}</div>
                  <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:8px;">
                    ${(cat.items || []).map(it => {
                      const pr = it.price != null ? it.price : (it.prices ? Object.values(it.prices).find(v => v != null) : null);
                      const idx = this._menuLibraryItems.push({ shopName: ms.name, region: ms.region || '', dishName: it.name, price: pr || 0, note: it.note || '' }) - 1;
                      return `<div class="fav-dish-row">
                        <div style="min-width:0;flex:1;">
                          <div style="font-size:13px;font-weight:700;">${escHtml(it.name)}</div>
                          <div style="font-size:11.5px;color:var(--text-secondary);" class="num">${pr != null ? fmtMoney(pr) : '依現場為準'}</div>
                        </div>
                        <button class="btn btn-soft btn-xs" onclick="App.importDishFromLib(${idx})">★ 收藏</button>
                      </div>`;
                    }).join('')}
                  </div>
                </div>`).join('')}
              </div>
            </div>`).join('')}
          </div>`;
    }

    return `
      <div class="card" style="padding:14px 18px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;">
        <div class="tabs">
          <button class="tab-btn ${this.favTab==='shops'?'active':''}" onclick="App.favTab='shops';App.renderPage()">店家與餐點 (${shops.length})</button>
          <button class="tab-btn ${this.favTab==='starred_dishes'?'active':''}" onclick="App.favTab='starred_dishes';App.renderPage()">星號餐點 (${totalStarredDishes})</button>
          <button class="tab-btn ${this.favTab==='menu_library'?'active':''}" onclick="App.favTab='menu_library';App.renderPage()">內建菜單庫 (${this.menuShops.length})</button>
        </div>
        <button class="btn btn-primary btn-sm" onclick="App.openAddFavShopModal()">新增店家</button>
      </div>
      ${bodyHtml}
    `;
  },

  /* ========================================================================
     紀錄
     ======================================================================== */
  renderRecords() {
    const f = this.recordFilter;
    const allTxs = this.state.transactions || [];
    const usedCatIds = new Set(allTxs.map(t => t.category));
    const filterCats = this.getCategories().filter(c => usedCatIds.has(c.id));

    let filtered = allTxs.map((t, idx) => ({ t, idx })).filter(({ t }) => {
      if (f.type !== 'all' && t.type !== f.type) return false;
      if (f.category !== 'all' && t.category !== f.category) return false;
      if (f.q.trim()) {
        const q = f.q.trim().toLowerCase();
        const cat = this.getCategoryById(t.category).name;
        const met = this.getMethodById(t.payment).name;
        const itemsStr = (t.items || []).map(i => i.name).join(' ');
        if (!`${t.store} ${cat} ${met} ${t.note || ''} ${itemsStr}`.toLowerCase().includes(q)) return false;
      }
      if (f.fixed === 'yes' && !t.fixed) return false;
      if (f.fixed === 'no' && t.fixed) return false;
      if (f.necessary === 'yes' && t.necessary === false) return false;
      if (f.necessary === 'no' && t.necessary !== false) return false;
      if (f.hasSavings && !(t.type === 'expense' && Number(t.originalPrice) > Number(t.amount))) return false;
      if (f.minAmount !== '' && Number(t.amount) < Number(f.minAmount)) return false;
      if (f.maxAmount !== '' && Number(t.amount) > Number(f.maxAmount)) return false;
      if (f.startDate && t.date < f.startDate) return false;
      if (f.endDate && t.date > f.endDate) return false;
      return true;
    });

    filtered.sort((a, b) => {
      const dtA = `${a.t.date} ${a.t.time || '00:00'}`;
      const dtB = `${b.t.date} ${b.t.time || '00:00'}`;
      if (f.sort === 'date_desc') return dtB.localeCompare(dtA) || (a.idx - b.idx);
      if (f.sort === 'date_asc') return dtA.localeCompare(dtB) || (b.idx - a.idx);
      if (f.sort === 'amount_desc') return (b.t.amount - a.t.amount) || (a.idx - b.idx);
      if (f.sort === 'amount_asc') return (a.t.amount - b.t.amount) || (a.idx - b.idx);
      return 0;
    });

    const pageSize = 8;
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    if (f.page > totalPages) f.page = totalPages;
    const slice = filtered.slice((f.page - 1) * pageSize, f.page * pageSize);

    return `
      <div class="card" style="display:flex;flex-direction:column;gap:12px;">
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
          <input class="input" style="flex:1;min-width:200px;" placeholder="搜尋店家、餐點、分類或備註" value="${escHtml(f.q)}" oninput="App.setRecFilter('q',this.value)">
          <select class="select" style="width:auto;" onchange="App.setRecFilter('type',this.value)">
            <option value="all" ${f.type==='all'?'selected':''}>全部</option>
            <option value="expense" ${f.type==='expense'?'selected':''}>支出</option>
            <option value="income" ${f.type==='income'?'selected':''}>收入</option>
          </select>
          <select class="select" style="width:auto;" onchange="App.setRecFilter('category',this.value)">
            <option value="all">全部分類</option>
            ${filterCats.map(c => `<option value="${c.id}" ${f.category===c.id?'selected':''}>${c.icon||''} ${escHtml(c.name)}</option>`).join('')}
          </select>
          <select class="select" style="width:auto;" onchange="App.setRecFilter('sort',this.value)">
            <option value="date_desc" ${f.sort==='date_desc'?'selected':''}>日期新到舊</option>
            <option value="date_asc" ${f.sort==='date_asc'?'selected':''}>日期舊到新</option>
            <option value="amount_desc" ${f.sort==='amount_desc'?'selected':''}>金額高到低</option>
            <option value="amount_asc" ${f.sort==='amount_asc'?'selected':''}>金額低到高</option>
          </select>
          <button class="btn btn-secondary btn-sm" onclick="App.recordFilter.showAdv=!App.recordFilter.showAdv;App.renderPage()">${f.showAdv ? '收合篩選' : '進階篩選'}</button>
          <button class="btn btn-primary btn-sm" onclick="App.openTxModal()">手動新增</button>
        </div>

        ${f.showAdv ? `<div style="padding:14px;border-radius:12px;background:var(--bg-subtle);display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;">
          <div class="form-group"><label class="form-label">固定支出</label><select class="select" onchange="App.setRecFilter('fixed',this.value)"><option value="all" ${f.fixed==='all'?'selected':''}>不限</option><option value="yes" ${f.fixed==='yes'?'selected':''}>固定支出</option><option value="no" ${f.fixed==='no'?'selected':''}>非固定支出</option></select></div>
          <div class="form-group"><label class="form-label">必要性</label><select class="select" onchange="App.setRecFilter('necessary',this.value)"><option value="all" ${f.necessary==='all'?'selected':''}>不限</option><option value="yes" ${f.necessary==='yes'?'selected':''}>必要支出</option><option value="no" ${f.necessary==='no'?'selected':''}>非必要支出</option></select></div>
          <div class="form-group"><label class="form-label">最低金額</label><input type="number" class="input" value="${escHtml(f.minAmount)}" oninput="App.setRecFilter('minAmount',this.value)"></div>
          <div class="form-group"><label class="form-label">最高金額</label><input type="number" class="input" value="${escHtml(f.maxAmount)}" oninput="App.setRecFilter('maxAmount',this.value)"></div>
          <div class="form-group"><label class="form-label">開始日期</label><input type="date" class="input" value="${escHtml(f.startDate)}" onchange="App.setRecFilter('startDate',this.value)"></div>
          <div class="form-group"><label class="form-label">結束日期</label><input type="date" class="input" value="${escHtml(f.endDate)}" onchange="App.setRecFilter('endDate',this.value)"></div>
          <div class="form-group" style="justify-content:flex-end;"><label class="check-label"><input type="checkbox" ${f.hasSavings?'checked':''} onchange="App.setRecFilter('hasSavings',this.checked)"> 有節省金額</label></div>
          <div class="form-group" style="justify-content:flex-end;"><button class="btn btn-secondary btn-sm" onclick="App.resetRecFilter()">重設篩選</button></div>
        </div>` : ''}
      </div>

      <div class="card">
        <div class="card-header">
          <div class="card-title">共 ${filtered.length} 筆紀錄</div>
          <div class="card-sub num">第 ${f.page} / ${totalPages} 頁</div>
        </div>
        ${slice.length === 0 ? '<div class="empty">找不到符合條件的紀錄</div>' : `<div class="tx-list">${slice.map(({ t }) => this.renderTxRow(t, true)).join('')}</div>`}
        ${filtered.length > pageSize ? `<div style="display:flex;justify-content:center;align-items:center;gap:12px;margin-top:18px;">
          <button class="btn btn-secondary btn-sm" ${f.page<=1?'disabled':''} onclick="App.recordFilter.page--;App.renderPage()">上一頁</button>
          <span class="num" style="font-size:13.5px;font-weight:700;">${f.page} / ${totalPages}</span>
          <button class="btn btn-secondary btn-sm" ${f.page>=totalPages?'disabled':''} onclick="App.recordFilter.page++;App.renderPage()">下一頁</button>
        </div>` : ''}
      </div>
    `;
  },
  setRecFilter(k, v) { this.recordFilter[k] = v; this.recordFilter.page = 1; this.renderPage(); },
  resetRecFilter() {
    this.recordFilter = { q: '', type: 'all', category: 'all', sort: 'date_desc', page: 1, showAdv: true, fixed: 'all', necessary: 'all', hasSavings: false, minAmount: '', maxAmount: '', startDate: '', endDate: '' };
    this.renderPage();
  },

  /* ========================================================================
     分析
     ======================================================================== */
  renderAnalytics() {
    const days = TimeUtil.daysInMonth(this.selectedMonth);
    const txs = (this.state.transactions || []).filter(t => (t.date || '').startsWith(this.selectedMonth) && t.type === this.analyticsType);
    const daily = Array(days).fill(0);
    const catMap = {};
    let total = 0, fixedSum = 0, nonNecSum = 0, savingsSum = 0;

    for (const t of txs) {
      const d = Number((t.date || '').split('-')[2]);
      const amt = Number(t.amount) || 0;
      if (d >= 1 && d <= days) daily[d - 1] += amt;
      total += amt;
      catMap[t.category] = (catMap[t.category] || 0) + amt;
      if (t.fixed) fixedSum += amt;
      if (t.necessary === false) nonNecSum += amt;
      if (t.type === 'expense' && Number(t.originalPrice) > amt) savingsSum += (Number(t.originalPrice) - amt);
    }

    const maxDay = Math.max(...daily, 0);
    const ranking = Object.entries(catMap).map(([id, val]) => ({ cat: this.getCategoryById(id), val })).sort((a, b) => b.val - a.val);

    return `
      <div class="month-bar">
        <div class="month-ctrl">
          <button class="btn btn-ghost btn-sm" onclick="App.changeMonth(-1)">◀</button>
          <input type="month" value="${this.selectedMonth}" onchange="App.setMonth(this.value)">
          <button class="btn btn-ghost btn-sm" onclick="App.changeMonth(1)">▶</button>
        </div>
        <div class="tabs">
          <button class="tab-btn ${this.analyticsType==='expense'?'active':''}" onclick="App.analyticsType='expense';App.renderPage()">支出分析</button>
          <button class="tab-btn ${this.analyticsType==='income'?'active':''}" onclick="App.analyticsType='income';App.renderPage()">收入分析</button>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">每日趨勢</div>
            <div class="card-sub num">本月總計 ${fmtMoney(total)} · 單日最高 ${fmtMoney(maxDay)}</div>
          </div>
        </div>
        <div class="chart-wrap">
          <div class="chart-bars">
            ${daily.map((v, idx) => {
              const h = v === 0 ? 0 : Math.max(4, Math.round((v / maxDay) * 164));
              return `<div class="chart-col" title="${this.selectedMonth}-${TimeUtil.pad(idx+1)}：${fmtMoney(v)}">${h > 0 ? `<div class="chart-bar ${this.analyticsType}" style="height:${h}px"></div>` : ''}</div>`;
            }).join('')}
          </div>
          <div class="chart-labels">
            ${daily.map((_, idx) => `<div class="chart-lbl num">${(idx + 1) % 2 === 1 || idx === days - 1 ? idx + 1 : ''}</div>`).join('')}
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header"><div class="card-title">分類排行</div></div>
          ${ranking.length === 0 ? '<div class="empty">本月尚無紀錄</div>' : ranking.map(r => {
            const pct = total > 0 ? Math.round((r.val / total) * 100) : 0;
            return `<div class="rank-item">
              <div class="rank-top"><span>${r.cat.icon||'📌'} ${escHtml(r.cat.name)}</span><span class="num">${fmtMoney(r.val)} (${pct}%)</span></div>
              <div class="progress-track"><div class="progress-fill ${this.analyticsType==='income'?'green':''}" style="width:${pct}%"></div></div>
            </div>`;
          }).join('')}
        </div>

        <div class="card">
          <div class="card-header"><div class="card-title">支出結構</div></div>
          ${this.analyticsType === 'income'
            ? '<div class="empty">切換至「支出分析」可檢視固定、非必要與節省金額。</div>'
            : `<div style="display:flex;flex-direction:column;gap:14px;">
                <div class="rank-item">
                  <div class="rank-top"><span>固定支出</span><span class="num">${fmtMoney(fixedSum)} (${total?Math.round(fixedSum/total*100):0}%)</span></div>
                  <div class="progress-track"><div class="progress-fill" style="width:${total?Math.round(fixedSum/total*100):0}%"></div></div>
                </div>
                <div class="rank-item">
                  <div class="rank-top"><span>非必要支出</span><span class="num">${fmtMoney(nonNecSum)} (${total?Math.round(nonNecSum/total*100):0}%)</span></div>
                  <div class="progress-track"><div class="progress-fill yellow" style="width:${total?Math.round(nonNecSum/total*100):0}%"></div></div>
                </div>
                <div style="padding:13px 14px;border-radius:12px;background:var(--green-soft);color:var(--green-text);display:flex;justify-content:space-between;font-weight:700;">
                  <span>本月節省金額</span>
                  <span class="num">${fmtMoney(savingsSum)}</span>
                </div>
              </div>`}
        </div>
      </div>
    `;
  },

  /* ========================================================================
     設定
     ======================================================================== */
  renderSettings() {
    const cfg = AIService.loadConfig();
    const totalMenuItems = this.menuShops.reduce((a, s) => a + (s.menu || []).reduce((b, c) => b + (c.items || []).length, 0), 0);
    const expCats = this.getCategories('expense').filter(c => !c.deleted);
    const incCats = this.getCategories('income').filter(c => !c.deleted);
    const expMets = this.getMethods('expense').filter(m => !m.deleted);
    const incMets = this.getMethods('income').filter(m => !m.deleted);

    return `
      <!-- API 設定（僅保留 Gemini API + 示範模式） -->
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">API 設定</div>
            <div class="card-sub">API Key 僅保存在瀏覽器本機，不會上傳至任何伺服器</div>
          </div>
          <button class="btn btn-secondary btn-sm" onclick="App.openAgentRules()">檢視 agent.md</button>
        </div>

        <div class="form-grid">
          <div class="form-group full">
            <label class="form-label">執行模式</label>
            <div class="tabs">
              <button class="tab-btn ${cfg.mode==='demo'?'active':''}" onclick="App.setAiMode('demo')">示範模式</button>
              <button class="tab-btn ${cfg.mode==='gemini'?'active':''}" onclick="App.setAiMode('gemini')">Gemini API</button>
            </div>
          </div>

          ${cfg.mode === 'gemini' ? `
            <div class="form-group">
              <label class="form-label">Gemini API Key</label>
              <input type="password" class="input" id="cfgGeminiKey" value="${escHtml(cfg.geminiKey)}" placeholder="AIzaSy..." onchange="App.onGeminiKeyChange()">
            </div>
            <div class="form-group">
              <div class="form-label">
                <span>模型（僅顯示實測可連線）</span>
                <button type="button" class="btn btn-soft btn-xs" id="btnFetchModels" onclick="App.fetchGeminiModels()">自動尋找可用模型</button>
              </div>
              ${this._geminiModels && this._geminiModels.length > 0 ? `
                <select class="select" id="cfgGeminiModel" onchange="App.saveAiConfigFromForm(false);App.toast('已選擇模型：'+this.value)">
                  ${this._geminiModels.map(m => `<option value="${escHtml(m.id)}" ${cfg.geminiModel===m.id?'selected':''}>✓ ${escHtml(m.id)}</option>`).join('')}
                </select>
              ` : `
                <input class="input" id="cfgGeminiModel" value="${escHtml(cfg.geminiModel)}" placeholder="輸入 Key 後將自動實測尋找可用模型" onchange="App.saveAiConfigFromForm()">
              `}
            </div>
            <div class="form-group full">
              <label class="check-label">
                <input type="checkbox" id="cfgUseSearch" ${cfg.useSearchForPrice !== false ? 'checked' : ''} onchange="App.saveAiConfigFromForm()">
                <span>自動查價時啟用 Google 聯網搜尋（查詢本地菜單庫以外的即時價格）</span>
              </label>
            </div>
          ` : ''}

          <div class="form-group full">
            <label class="form-label"><span>「今天吃什麼」排除近期常吃天數</span><strong class="num" style="color:var(--accent);">近 ${cfg.eatPenaltyDays || 5} 天</strong></label>
            <input type="range" min="3" max="7" step="1" id="cfgPenaltyDays" value="${cfg.eatPenaltyDays || 5}" oninput="App.saveAiConfigFromForm(true)">
          </div>
        </div>

        <div style="display:flex;gap:10px;margin-top:14px;flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" onclick="App.saveAiConfigFromForm(true);App.toast('已儲存設定')">儲存設定</button>
          ${cfg.mode === 'gemini' ? `<button class="btn btn-secondary btn-sm" onclick="App.testAiConnection()">測試連線</button>` : ''}
        </div>
        <div id="aiTestResultBox" style="margin-top:12px;"></div>
      </div>

      <!-- 外觀主題與預算設定 -->
      <div class="grid-2">
        <div class="card">
          <div class="card-header"><div class="card-title">外觀主題</div></div>
          <div class="tabs">
            <button class="tab-btn ${this.state.themeMode==='system'?'active':''}" onclick="App.setThemeMode('system')">系統</button>
            <button class="tab-btn ${this.state.themeMode==='light'?'active':''}" onclick="App.setThemeMode('light')">淺色</button>
            <button class="tab-btn ${this.state.themeMode==='dark'?'active':''}" onclick="App.setThemeMode('dark')">深色</button>
          </div>
        </div>

        <div class="card">
          <div class="card-header"><div class="card-title">預算設定</div></div>
          <div class="form-grid">
            <div class="form-group">
              <label class="form-label">預設每月預算 (NT$)</label>
              <input type="number" class="input num" min="0" value="${this.state.budget}" onchange="App.updateDefaultBudget(this.value)">
            </div>
            <div class="form-group">
              <label class="form-label">${this.selectedMonth} 預算（留空沿用預設）</label>
              <input type="number" class="input num" min="0" placeholder="${this.state.budget}" value="${this.state.monthlyBudgets[this.selectedMonth] ?? ''}" onchange="App.updateMonthlyBudget(this.value)">
            </div>
          </div>
        </div>
      </div>

      <!-- 本地菜單庫 -->
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">本地菜單庫</div>
            <div class="card-sub">目前收錄 ${this.menuShops.length} 間店家、共 ${totalMenuItems} 筆菜單品項</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <label class="btn btn-soft btn-sm" style="cursor:pointer;">
              匯入菜單
              <input type="file" accept=".json,application/json" style="display:none;" onchange="App.importShopsJson(event)">
            </label>
            <button class="btn btn-secondary btn-sm" onclick="App.exportShopsJson()">匯出菜單</button>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${this.menuShops.length === 0 ? '<span class="card-sub">尚無菜單資料</span>' : this.menuShops.map(s => `<span class="tag tag-accent">${escHtml(s.name)} (${escHtml(s.region||'一般')})</span>`).join('')}
        </div>
      </div>

      <!-- 分類與付款方式 -->
      <div class="card">
        <div class="card-header">
          <div class="card-title">分類與付款方式</div>
          <button class="btn btn-secondary btn-sm" onclick="App.resetDefaultCatsMethods()">恢復預設</button>
        </div>
        <div class="grid-2">
          ${this.renderManageGroup('支出分類', expCats, 'cat', 'expense')}
          ${this.renderManageGroup('收入分類', incCats, 'cat', 'income')}
          ${this.renderManageGroup('付款方式', expMets, 'method', 'expense')}
          ${this.renderManageGroup('入帳方式', incMets, 'method', 'income')}
        </div>
      </div>

      <!-- 資料備份與匯出 -->
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">資料備份與匯出</div>
            <div class="card-sub">JSON 備份相容原版簡帳格式，匯出不含 API Key</div>
          </div>
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" onclick="App.exportJSON()">匯出 JSON</button>
          <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
            匯入還原
            <input type="file" accept=".json,application/json" style="display:none;" onchange="App.importJSON(event)">
          </label>
          <button class="btn btn-secondary btn-sm" onclick="App.exportCSV()">匯出 CSV</button>
          <button class="btn btn-danger btn-sm" onclick="App.confirmRestoreDemo()">恢復示範資料</button>
        </div>
      </div>
    `;
  },

  renderManageGroup(title, list, kind, type) {
    return `<div style="background:var(--bg-subtle);padding:14px;border-radius:13px;display:flex;flex-direction:column;gap:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <strong style="font-size:13.5px;">${title}</strong>
        <button class="btn btn-soft btn-xs" onclick="App.promptAddMeta('${kind}','${type}')">新增</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:5px;">
        ${list.map(item => `<div style="display:flex;align-items:center;justify-content:space-between;background:var(--bg-card);padding:7px 10px;border-radius:9px;font-size:13px;opacity:${item.disabled?0.55:1};">
          <span>${item.icon||'📌'} ${escHtml(item.name)} ${item.disabled?'<span class="tag">已停用</span>':''}</span>
          <div style="display:flex;gap:4px;">
            <button class="btn btn-ghost btn-xs" onclick="App.toggleMetaDisabled('${kind}','${type}','${item.id}')">${item.disabled?'啟用':'停用'}</button>
            <button class="btn btn-ghost btn-xs" onclick="App.softDeleteMeta('${kind}','${type}','${item.id}')">刪除</button>
          </div>
        </div>`).join('')}
      </div>
    </div>`;
  },

  /* ========================================================================
     彈窗：拍照辨識
     ======================================================================== */
  openPhotoModal() {
    this._photoCompressed = null;
    const ready = AIService.isGeminiReady();

    this.showModal(`
      <div class="modal-head">
        <div class="modal-title">拍照辨識</div>
        <button class="btn btn-ghost btn-sm" onclick="App.closeModal()">✕</button>
      </div>
      <div class="modal-body">
        ${!ready ? `<div class="alert alert-info"><span>目前為示範模式，可上傳圖片或點選下方示範發票體驗；於「設定 → API 設定」填入 Gemini API Key 即可辨識真實發票。</span></div>` : ''}

        <div class="dropzone" onclick="document.getElementById('photoFileInput').click()"
             ondragover="event.preventDefault();this.classList.add('dragover')"
             ondragleave="this.classList.remove('dragover')"
             ondrop="event.preventDefault();this.classList.remove('dragover');App.handlePhotoFile(event.dataTransfer.files[0])">
          <div style="font-size:30px;margin-bottom:6px;">📷</div>
          <div style="font-weight:700;font-size:14.5px;">點擊拍攝／選擇發票或明細照片，或拖曳至此</div>
          <div style="font-size:12px;color:var(--text-secondary);margin-top:4px;">前端 Canvas 壓縮後直傳 Gemini API</div>
          <input type="file" id="photoFileInput" accept="image/*" style="display:none;" onchange="App.handlePhotoFile(this.files[0])">
        </div>

        <div id="photoPreviewArea" style="display:none;flex-direction:column;gap:8px;">
          <img id="photoPreviewImg" class="preview-img" alt="預覽圖片">
          <div id="photoStats" style="text-align:center;font-size:12.5px;color:var(--text-secondary);" class="num"></div>
        </div>

        ${!ready ? `<div style="border-top:1px solid var(--border-color);padding-top:12px;">
          <div style="font-size:12.5px;font-weight:700;color:var(--text-secondary);margin-bottom:8px;">示範發票快速測試：</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-secondary btn-sm" onclick="App.runPhotoParse('dandan')">丹丹漢堡明細</button>
            <button class="btn btn-secondary btn-sm" onclick="App.runPhotoParse('milksha')">迷客夏飲料單</button>
            <button class="btn btn-secondary btn-sm" onclick="App.runPhotoParse('convenience')">超商折扣發票</button>
          </div>
        </div>` : ''}
      </div>
      <div class="modal-foot">
        <button class="btn btn-secondary" onclick="App.closeModal()">取消</button>
        <button class="btn btn-primary" id="btnStartParse" disabled onclick="App.runPhotoParse()">開始辨識</button>
      </div>
    `);
  },

  async handlePhotoFile(file) {
    if (!file) return;
    try {
      const comp = await AIService.compressImageToBase64(file, 1280, 0.78);
      this._photoCompressed = comp;
      const area = document.getElementById('photoPreviewArea');
      const img = document.getElementById('photoPreviewImg');
      const stats = document.getElementById('photoStats');
      const btn = document.getElementById('btnStartParse');
      if (area && img && stats && btn) {
        img.src = comp.dataUrl;
        const origKB = Math.max(1, Math.round(comp.originalBytes / 1024));
        const compKB = Math.max(1, Math.round(comp.compressedBytes / 1024));
        const ratio = Math.max(0, Math.round((1 - comp.compressedBytes / Math.max(1, comp.originalBytes)) * 100));
        stats.textContent = `Canvas 壓縮：${comp.width}×${comp.height}px ｜ ${origKB} KB → ${compKB} KB（節省 ${ratio}%）`;
        area.style.display = 'flex';
        btn.disabled = false;
      }
    } catch (err) {
      this.toast('圖片處理失敗：' + err.message);
    }
  },

  async runPhotoParse(demoPreset = null) {
    const btn = document.getElementById('btnStartParse');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span> 辨識中...';
    }
    try {
      const activeCats = this.getCategories('expense').filter(c => !c.disabled && !c.deleted).map(c => `${c.id}(${c.name})`).join(', ');
      const activeMethods = this.getMethods('expense').filter(m => !m.disabled && !m.deleted).map(m => `${m.id}(${m.name})`).join(', ');
      const result = await AIService.parseReceipt(this._photoCompressed, this.state, activeCats, activeMethods, demoPreset);
      this.openTxModal(null, {
        type: 'expense',
        store: result.store,
        date: result.date,
        time: result.time,
        category: result.category,
        payment: result.payment,
        amount: result.amount,
        originalPrice: result.originalPrice,
        note: result.note,
        items: result.items,
        isConfirm: true,
        aiBanner: result.warnings.length ? result.warnings.join(' ') : '辨識完成，請確認金額與明細後儲存。'
      });
    } catch (err) {
      this.toast('辨識失敗：' + err.message);
      if (btn) { btn.disabled = false; btn.textContent = '開始辨識'; }
    }
  },

  /* ========================================================================
     彈窗：自動查價
     ======================================================================== */
  openPriceModal(initialQuery = '') {
    const cleanQuery = (initialQuery === '未命名支出' || initialQuery === '未命名收入') ? '' : (initialQuery || '');
    this.showModal(`
      <div class="modal-head">
        <div class="modal-title">自動查價</div>
        <button class="btn btn-ghost btn-sm" onclick="App.closeModal()">✕</button>
      </div>
      <div class="modal-body">
        <div style="display:flex;gap:8px;">
          <input class="input" id="priceQueryInput" value="${escHtml(cleanQuery)}" placeholder="輸入店家與餐點，例如：丹丹漢堡 5號餐" onkeydown="if(event.key==='Enter')App.runPriceLookup()">
          <button class="btn btn-primary" onclick="App.runPriceLookup()">查詢</button>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn btn-secondary btn-xs" onclick="document.getElementById('priceQueryInput').value='丹丹漢堡 5號餐';App.runPriceLookup()">丹丹漢堡 5號餐</button>
          <button class="btn btn-secondary btn-xs" onclick="document.getElementById('priceQueryInput').value='迷客夏 珍珠伯爵 大';App.runPriceLookup()">迷客夏 珍珠伯爵</button>
          <button class="btn btn-secondary btn-xs" onclick="document.getElementById('priceQueryInput').value='鮮茶道 阿里山冰茶';App.runPriceLookup()">鮮茶道 阿里山冰茶</button>
        </div>
        <div id="priceResultBox"></div>
      </div>
    `);
    setTimeout(() => {
      const inp = document.getElementById('priceQueryInput');
      if (inp) inp.focus();
      if (cleanQuery) this.runPriceLookup();
    }, 50);
  },

  async runPriceLookup() {
    const q = (document.getElementById('priceQueryInput')?.value || '').trim();
    const box = document.getElementById('priceResultBox');
    if (!q || !box) return;
    box.innerHTML = '<div style="padding:18px;text-align:center;color:var(--text-secondary);"><span class="spinner"></span> 查詢中...</div>';
    try {
      const res = await AIService.lookupPrice(q, this.menuShops, this.state);
      this._lastPriceResults = res.results || [];
      if (this._lastPriceResults.length > 0) {
        box.innerHTML = `<div class="tx-list">${this._lastPriceResults.map((r, idx) => `
          <div class="tx-row">
            <div class="tx-left">
              <div class="tx-info">
                <div class="tx-store"><span>${escHtml(r.store)}</span><span class="tag ${r.source==='local_menu'?'tag-green':r.source==='favorite'?'tag-yellow':'tag-blue'}">${escHtml(r.sourceLabel)}</span></div>
                <div class="tx-meta">${escHtml(r.itemName)} ${r.note ? '· ' + escHtml(r.note) : ''}</div>
              </div>
            </div>
            <div class="tx-right">
              <strong class="num" style="font-size:15px;color:var(--accent-text);">${r.price != null ? fmtMoney(r.price) : '未定價'}</strong>
              <button class="btn btn-primary btn-xs" onclick="App.applyPriceResult(${idx})">帶入記帳</button>
            </div>
          </div>
        `).join('')}</div>`;
      } else {
        this._planBStore = q;
        box.innerHTML = `<div class="alert alert-warn" style="flex-direction:column;align-items:flex-start;gap:10px;">
          <div style="font-weight:500;">${escHtml(res.message)}</div>
          <button class="btn btn-primary btn-sm" onclick="App.openTxModal(null,{type:'expense',store:App._planBStore,category:'food',amount:'',isConfirm:true})">帶入店名手動填金額</button>
        </div>`;
      }
    } catch (err) {
      box.innerHTML = `<div class="alert alert-danger">查詢失敗：${escHtml(err.message)}</div>`;
    }
  },

  applyPriceResult(idx) {
    const r = (this._lastPriceResults || [])[idx];
    if (!r) return;
    this.openTxModal(null, {
      type: 'expense',
      store: r.store,
      category: 'food',
      payment: 'cash',
      amount: r.price || '',
      note: r.itemName,
      items: r.price ? [{ name: r.itemName, qty: 1, unitPrice: r.price, subtotal: r.price, matchedFavorite: r.source === 'favorite' }] : [],
      isConfirm: true,
      aiBanner: `已由「${r.sourceLabel}」帶入，確認後即可儲存。`
    });
  },

  /* ========================================================================
     彈窗：確認記帳 / 新增收支 / 編輯紀錄
     ======================================================================== */
  openTxModal(editId = null, prefill = null) {
    const existing = editId ? (this.state.transactions || []).find(t => t.id === editId) : null;
    const tx = existing || {
      id: null,
      type: prefill?.type || 'expense',
      store: prefill?.store || '',
      category: prefill?.category || this.getFirstActiveId('cat', prefill?.type || 'expense'),
      payment: prefill?.payment || this.getFirstActiveId('method', prefill?.type || 'expense'),
      amount: prefill?.amount ?? '',
      originalPrice: prefill?.originalPrice || '',
      date: prefill?.date || TimeUtil.today(),
      time: prefill?.time || TimeUtil.nowTime(),
      note: prefill?.note || '',
      fixed: prefill?.fixed || false,
      necessary: prefill?.necessary !== undefined ? prefill.necessary : true,
      items: prefill?.items ? JSON.parse(JSON.stringify(prefill.items)) : []
    };

    this._modalItems = JSON.parse(JSON.stringify(tx.items || []));
    this._modalFavShop = Boolean(tx.store && (this.state.favorites?.shops || []).some(s => s.name.trim().toLowerCase() === tx.store.trim().toLowerCase() && s.starred));

    const isExp = tx.type === 'expense';
    const cats = this.getCategories(tx.type).filter(c => (!c.disabled && !c.deleted) || c.id === tx.category);
    const methods = this.getMethods(tx.type).filter(m => (!m.disabled && !m.deleted) || m.id === tx.payment);
    const modalTitle = existing ? '編輯紀錄' : (prefill?.isConfirm ? '確認記帳' : '新增收支');

    this.showModal(`
      <div class="modal-head">
        <div class="modal-title">${modalTitle}</div>
        <button class="btn btn-ghost btn-sm" onclick="App.closeModal()">✕</button>
      </div>
      <div class="modal-body">
        ${prefill?.aiBanner ? `<div class="alert alert-success"><span>${escHtml(prefill.aiBanner)}</span></div>` : ''}

        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
          <div class="tabs">
            <button class="tab-btn ${isExp?'active':''}" id="txTypeExp" onclick="App.switchModalTxType('expense')">支出</button>
            <button class="tab-btn ${!isExp?'active':''}" id="txTypeInc" onclick="App.switchModalTxType('income')">收入</button>
          </div>
          ${!existing ? `<button class="btn btn-soft btn-xs" onclick="App.openPriceModal(document.getElementById('txStore').value)">自動查價</button>` : ''}
        </div>

        <input type="hidden" id="txEditId" value="${existing ? existing.id : ''}">
        <input type="hidden" id="txType" value="${tx.type}">

        <div class="form-grid">
          <div class="form-group">
            <label class="form-label"><span>金額 (NT$) *</span><span id="txSavedHint" style="color:var(--green);"></span></label>
            <input type="text" inputmode="numeric" class="input num" id="txAmount" value="${tx.amount}" placeholder="整數金額" oninput="this.value=this.value.replace(/[^0-9]/g,'');App.updateSavingsHint()">
          </div>
          <div class="form-group">
            <label class="form-label" id="txStoreLabel">${isExp ? '店家' : '收入來源'}</label>
            <input class="input" id="txStore" value="${escHtml(tx.store)}" placeholder="${isExp ? '留空為未命名支出' : '留空為未命名收入'}">
          </div>
          <div class="form-group">
            <label class="form-label">分類</label>
            <select class="select" id="txCategory">${cats.map(c => `<option value="${c.id}" ${c.id===tx.category?'selected':''}>${c.icon||''} ${escHtml(c.name)}</option>`).join('')}</select>
          </div>
          <div class="form-group">
            <label class="form-label" id="txMethodLabel">${isExp ? '付款方式' : '入帳方式'}</label>
            <select class="select" id="txPayment">${methods.map(m => `<option value="${m.id}" ${m.id===tx.payment?'selected':''}>${m.icon||''} ${escHtml(m.name)}</option>`).join('')}</select>
          </div>
          <div class="form-group">
            <label class="form-label">日期</label>
            <input type="date" class="input num" id="txDate" value="${escHtml(tx.date)}">
          </div>
          <div class="form-group">
            <label class="form-label">時間</label>
            <input type="time" class="input num" id="txTime" value="${escHtml(tx.time)}">
          </div>
          <div class="form-group expense-only" style="display:${isExp?'flex':'none'};">
            <label class="form-label">原價（選填）</label>
            <input type="text" inputmode="numeric" class="input num" id="txOrigPrice" value="${tx.originalPrice || ''}" placeholder="有折扣時填寫" oninput="this.value=this.value.replace(/[^0-9]/g,'');App.updateSavingsHint()">
          </div>
          <div class="form-group expense-only" style="display:${isExp?'flex':'none'};justify-content:flex-end;">
            <div class="check-row" style="padding-bottom:6px;">
              <label class="check-label"><input type="checkbox" id="txFixed" ${tx.fixed?'checked':''}> 固定支出</label>
              <label class="check-label"><input type="checkbox" id="txNonNec" ${tx.necessary===false?'checked':''}> 非必要支出</label>
            </div>
          </div>

          <div class="form-group full expense-only" style="display:${isExp?'flex':'none'};">
            <div class="form-label">
              <span>消費明細</span>
              <button type="button" class="btn btn-soft btn-xs" onclick="App.addModalItemRow()">新增明細</button>
            </div>
            <div class="itemized-box" id="txItemsContainer"></div>
            <label class="check-label" style="margin-top:6px;">
              <input type="checkbox" id="txFavShopCheck" ${this._modalFavShop?'checked':''}>
              <span>加入我的最愛</span>
            </label>
          </div>

          <div class="form-group full">
            <label class="form-label">備註</label>
            <textarea class="textarea" id="txNote" placeholder="選填">${escHtml(tx.note)}</textarea>
          </div>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn btn-secondary" onclick="App.closeModal()">取消</button>
        <button class="btn btn-primary" onclick="App.submitTxModal()">儲存</button>
      </div>
    `, true);

    this.renderModalItems();
    this.updateSavingsHint();
  },

  switchModalTxType(newType) {
    document.getElementById('txType').value = newType;
    const isExp = newType === 'expense';
    document.getElementById('txTypeExp').classList.toggle('active', isExp);
    document.getElementById('txTypeInc').classList.toggle('active', !isExp);
    document.getElementById('txStoreLabel').textContent = isExp ? '店家' : '收入來源';
    document.getElementById('txMethodLabel').textContent = isExp ? '付款方式' : '入帳方式';
    document.querySelectorAll('.expense-only').forEach(el => el.style.display = isExp ? 'flex' : 'none');

    const cats = this.getCategories(newType).filter(c => !c.disabled && !c.deleted);
    const methods = this.getMethods(newType).filter(m => !m.disabled && !m.deleted);
    document.getElementById('txCategory').innerHTML = cats.map(c => `<option value="${c.id}">${c.icon||''} ${escHtml(c.name)}</option>`).join('');
    document.getElementById('txPayment').innerHTML = methods.map(m => `<option value="${m.id}">${m.icon||''} ${escHtml(m.name)}</option>`).join('');
  },

  updateSavingsHint() {
    const amt = Number(document.getElementById('txAmount')?.value) || 0;
    const orig = Number(document.getElementById('txOrigPrice')?.value) || 0;
    const el = document.getElementById('txSavedHint');
    if (el) el.textContent = orig > amt && amt > 0 ? `省 ${fmtMoney(orig - amt)}` : '';
  },

  renderModalItems() {
    const box = document.getElementById('txItemsContainer');
    if (!box) return;
    if (this._modalItems.length === 0) {
      box.innerHTML = '<div style="font-size:12.5px;color:var(--text-muted);text-align:center;padding:4px;">尚無明細（可點右上角「新增明細」）</div>';
      return;
    }
    const headerRow = `<div class="itemized-row" style="font-size:11.5px;font-weight:700;color:var(--text-secondary);padding:0 2px;">
      <span>品項名稱</span><span>數量</span><span>單價 (NT$)</span><span style="text-align:center;">最愛</span><span></span>
    </div>`;
    const itemsTotal = this.getModalItemsSum();
    box.innerHTML = headerRow + this._modalItems.map((it, idx) => `
      <div class="itemized-row">
        <input class="input" style="padding:6px 8px;font-size:13px;" value="${escHtml(it.name)}" placeholder="品項名稱" oninput="App._modalItems[${idx}].name=this.value">
        <input type="number" class="input num" style="padding:6px 6px;font-size:13px;" min="1" value="${it.qty||1}" placeholder="數量" oninput="App.onModalItemNumChange(${idx},'qty',this.value)">
        <input type="number" class="input num" style="padding:6px 8px;font-size:13px;" min="0" value="${it.unitPrice ?? it.subtotal ?? 0}" placeholder="單價" oninput="App.onModalItemNumChange(${idx},'unitPrice',this.value)">
        <button type="button" class="star-btn ${it.matchedFavorite?'starred':'unstarred'}" title="收藏此餐點" onclick="App._modalItems[${idx}].matchedFavorite=!App._modalItems[${idx}].matchedFavorite;App.renderModalItems()">${it.matchedFavorite?'★':'☆'}</button>
        <button type="button" class="btn btn-ghost btn-xs" onclick="App._modalItems.splice(${idx},1);App.renderModalItems()">✕</button>
      </div>
    `).join('') + `<div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:var(--text-secondary);padding-top:4px;flex-wrap:wrap;gap:6px;">
      <span id="modalItemsSumLabel" class="num">明細合計：<strong>${fmtMoney(itemsTotal)}</strong>（數量 × 單價）</span>
      <button type="button" class="btn btn-soft btn-xs" onclick="App.syncAmountFromItems()">以明細加總填入總金額</button>
    </div>`;
  },

  getModalItemsSum() {
    return this._modalItems.reduce((a, b) => a + (Math.max(1, Number(b.qty) || 1) * Math.max(0, Number(b.unitPrice) || 0)), 0);
  },

  onModalItemNumChange(idx, field, val) {
    const it = this._modalItems[idx];
    if (!it) return;
    if (field === 'qty') it.qty = Math.max(1, Math.round(Number(val) || 1));
    else it.unitPrice = Math.max(0, Math.round(Number(val) || 0));
    it.subtotal = it.qty * it.unitPrice;
    const lbl = document.getElementById('modalItemsSumLabel');
    if (lbl) lbl.innerHTML = `明細合計：<strong>${fmtMoney(this.getModalItemsSum())}</strong>（數量 × 單價）`;
  },

  addModalItemRow() {
    this._modalItems.push({ name: '', qty: 1, unitPrice: 0, subtotal: 0, matchedFavorite: false });
    this.renderModalItems();
  },

  syncAmountFromItems() {
    const sum = this.getModalItemsSum();
    if (sum > 0) {
      document.getElementById('txAmount').value = String(Math.round(sum));
      this.updateSavingsHint();
    }
  },

  submitTxModal() {
    const editId = document.getElementById('txEditId').value;
    const type = document.getElementById('txType').value;
    const cleanItems = type === 'expense'
      ? this._modalItems.filter(i => i.name && i.name.trim()).map(i => {
          const qty = Math.max(1, Math.round(Number(i.qty) || 1));
          const unitPrice = Math.max(0, Math.round(Number(i.unitPrice) || 0));
          return { name: i.name.trim(), qty, unitPrice, subtotal: qty * unitPrice, matchedFavorite: Boolean(i.matchedFavorite) };
        })
      : [];
    const itemsSum = cleanItems.reduce((a, b) => a + b.subtotal, 0);
    let amount = Math.round(Number(document.getElementById('txAmount').value) || 0);
    if (amount <= 0 && itemsSum > 0) amount = itemsSum;
    if (amount <= 0) { this.toast('金額必須大於零'); return; }

    const rawStore = document.getElementById('txStore').value.trim();
    const store = rawStore || (type === 'expense' ? '未命名支出' : '未命名收入');
    const category = document.getElementById('txCategory').value;
    const payment = document.getElementById('txPayment').value;
    const rawDate = (document.getElementById('txDate').value || '').replace(/\//g, '-').trim();
    const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : TimeUtil.today();
    const time = document.getElementById('txTime').value || TimeUtil.nowTime();
    const note = document.getElementById('txNote').value.trim();
    const originalPrice = type === 'expense' ? Math.max(0, Math.round(Number(document.getElementById('txOrigPrice')?.value) || 0)) : 0;
    const fixed = type === 'expense' ? Boolean(document.getElementById('txFixed')?.checked) : false;
    const necessary = type === 'expense' ? !Boolean(document.getElementById('txNonNec')?.checked) : true;

    const record = { id: editId || genId(), type, store, category, amount, payment, date, time, note, originalPrice, fixed, necessary, items: cleanItems };
    if (editId) {
      const idx = this.state.transactions.findIndex(t => t.id === editId);
      if (idx !== -1) this.state.transactions[idx] = record;
    } else {
      this.state.transactions.unshift(record);
    }

    if (type === 'expense' && rawStore) {
      const favShopChecked = Boolean(document.getElementById('txFavShopCheck')?.checked);
      const starredItems = cleanItems.filter(i => i.matchedFavorite);
      if (favShopChecked || starredItems.length > 0) {
        this.upsertFavoriteFromTx(store, favShopChecked, starredItems, amount, note);
      }
    }

    // 若新紀錄與目前檢視月份不同：只有目前月份完全空白時才自動切換，否則保留原月份並提示使用者
    const txMonth = date.slice(0, 7);
    const prevMonth = this.selectedMonth;
    let switchedNotice = '';
    if (/^\d{4}-\d{2}$/.test(txMonth) && txMonth !== prevMonth) {
      const prevCount = this.getMonthStats(prevMonth).txs.length;
      if (prevCount === 0) {
        this.selectedMonth = txMonth;
      } else {
        switchedNotice = `（已歸入 ${txMonth}，可點上方月份切換查看）`;
      }
    }

    this.saveState();
    this.closeModal();
    this.renderAll();
    this.toast((editId ? '已更新紀錄' : '已儲存紀錄') + switchedNotice);
  },

  upsertFavoriteFromTx(shopName, starShop, starredItems, fallbackAmount = 0, fallbackNote = '') {
    if (!this.state.favorites) this.state.favorites = { shops: [] };
    let shop = this.state.favorites.shops.find(s => s.name.trim().toLowerCase() === shopName.trim().toLowerCase());
    if (!shop) {
      shop = { id: genId(), name: shopName.trim(), region: '', category: 'food', starred: starShop, note: '', dishes: [] };
      this.state.favorites.shops.unshift(shop);
    } else if (starShop) {
      shop.starred = true;
    }
    for (const it of starredItems) {
      const ex = shop.dishes.find(d => d.name.trim().toLowerCase() === it.name.trim().toLowerCase());
      if (ex) { ex.starred = true; if (it.unitPrice > 0) ex.price = it.unitPrice; }
      else shop.dishes.unshift({ id: genId(), name: it.name, price: it.unitPrice || it.subtotal || 0, starred: true, note: '' });
    }
    // 若使用者只勾選「加入我的最愛」但未填消費明細，自動補一筆常點餐點供「今天吃什麼」推薦
    if (shop.dishes.length === 0 && (fallbackNote || fallbackAmount > 0)) {
      shop.dishes.push({ id: genId(), name: fallbackNote || '常點餐點', price: Number(fallbackAmount) || 0, starred: true, note: '' });
    }
  },

  deleteTx(id) {
    if (!confirm('確定要刪除這筆紀錄嗎？')) return;
    this.state.transactions = this.state.transactions.filter(t => t.id !== id);
    this.saveState();
    this.renderAll();
    this.toast('已刪除紀錄');
  },

  /* ========================================================================
     彈窗：今天吃什麼
     ======================================================================== */
  async openEatModal(rotate = false) {
    if (rotate) this.eatSeed++;
    const ym = TimeUtil.currentMonth();
    const st = this.getMonthStats(ym);
    const rec = Recommender.compute(this.state, st.budget, st.expense, this.eatPenaltyDays, this.eatSeed, this.menuShops);
    const b = rec.budgetInfo;
    const pctLeft = Math.round(b.remainingRatio * 100);
    const badgeCls = b.budgetMode === 'tight' ? 'tag-red' : (b.budgetMode === 'caution' ? 'tag-yellow' : 'tag-green');
    this._lastEatPicks = rec.picks || [];
    const top = this._lastEatPicks[0];
    const alts = this._lastEatPicks.slice(1);
    const budgetText = b.monthBudget > 0
      ? `本月剩餘 ${fmtMoney(b.remainingBudget)}（${pctLeft}%）· 建議單餐 ≤ ${fmtMoney(b.safeMealBudget)}`
      : '尚未設定每月預算';

    this.showModal(`
      <div class="modal-head">
        <div class="modal-title">今天吃什麼</div>
        <button class="btn btn-ghost btn-sm" onclick="App.closeModal()">✕</button>
      </div>
      <div class="modal-body">
        ${rec.sourceMode === 'fallback' ? `<div class="alert alert-info"><span>尚未建立「我的最愛」，先從內建菜單庫與過去餐飲紀錄為你推薦；收藏愛店後會優先從你的最愛挑選！</span></div>` : ''}
        <div style="padding:14px 16px;border-radius:14px;background:var(--bg-subtle);display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
            <span class="tag ${badgeCls}">${b.budgetModeLabel}</span>
            <span class="num" style="font-size:13px;font-weight:700;">${budgetText}</span>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;font-size:12.5px;">
            <span style="color:var(--text-secondary);">排除近期常吃：</span>
            <div class="tabs" style="padding:2px;">
              ${[3, 5, 7].map(d => `<button class="tab-btn ${this.eatPenaltyDays===d?'active':''}" style="padding:4px 10px;font-size:12px;" onclick="App.setEatPenalty(${d})">近 ${d} 天</button>`).join('')}
            </div>
          </div>
          ${rec.excludedShops.length > 0 ? `<div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;font-size:12px;color:var(--text-secondary);">
            <span>已排除：</span>
            ${rec.excludedShops.map(s => `<span class="tag tag-yellow">${escHtml(s)}</span>`).join('')}
          </div>` : ''}
        </div>

        ${!top ? `
          <div class="empty">
            「我的最愛」目前沒有收藏店家。<br><br>
            <button class="btn btn-primary btn-sm" onclick="App.closeModal();App.go('favorites')">前往我的最愛</button>
          </div>
        ` : `
          <div class="rec-hero">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
              <div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
                  <span class="tag tag-accent">首選推薦</span>
                  <span class="tag tag-green">${top.daysSince === 999 ? '尚未造訪' : `已 ${top.daysSince} 天沒吃`}</span>
                  <span class="tag tag-blue">${escHtml(top.budgetFit)}</span>
                </div>
                <div style="font-size:19px;font-weight:800;">${escHtml(top.shopName)}</div>
                <div style="font-size:15px;font-weight:700;color:var(--accent-text);margin-top:2px;">★ ${escHtml(top.dishName)}</div>
              </div>
              <div style="text-align:right;">
                <div style="font-size:20px;font-weight:800;" class="num">${fmtMoney(top.price)}</div>
              </div>
            </div>
            <div id="aiEatCommentary" style="font-size:13.5px;color:var(--text-secondary);background:var(--bg-card);padding:10px 12px;border-radius:10px;border:1px solid var(--border-color);">
              ${escHtml(top.reasons.join('、'))}${top.note ? '。' + escHtml(top.note) : ''}
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button class="btn btn-primary" style="flex:1;" onclick="App.acceptEatPick(0)">就吃這個</button>
              <button class="btn btn-secondary" onclick="App.openEatModal(true)">換一組</button>
            </div>
          </div>

          ${alts.length > 0 ? `<div style="display:flex;flex-direction:column;gap:8px;">
            <div style="font-size:13px;font-weight:700;color:var(--text-secondary);">其他備選：</div>
            ${alts.map((a, idx) => `<div class="rec-alt">
              <div>
                <div style="font-weight:800;font-size:14px;">${escHtml(a.shopName)} · <span style="color:var(--accent-text);">★ ${escHtml(a.dishName)}</span></div>
                <div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">${a.daysSince===999?'尚未造訪':`已 ${a.daysSince} 天沒吃`} · ${escHtml(a.budgetFit)}</div>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                <strong class="num">${fmtMoney(a.price)}</strong>
                <button class="btn btn-soft btn-xs" onclick="App.acceptEatPick(${idx + 1})">選這個</button>
              </div>
            </div>`).join('')}
          </div>` : ''}
        `}
      </div>
      <div class="modal-foot">
        <button class="btn btn-ghost btn-sm" onclick="App.closeModal();App.go('favorites')">管理我的最愛</button>
        <button class="btn btn-secondary btn-sm" onclick="App.closeModal()">關閉</button>
      </div>
    `);

    if (top && AIService.isGeminiReady()) {
      const comment = await Recommender.fetchAICommentary(rec);
      const box = document.getElementById('aiEatCommentary');
      if (comment && box) box.textContent = comment;
    }
  },

  setEatPenalty(days) {
    this.eatPenaltyDays = days;
    const cfg = AIService.loadConfig();
    cfg.eatPenaltyDays = days;
    AIService.saveConfig(cfg);
    this.openEatModal(false);
  },

  acceptEatPick(idx) {
    const pick = (this._lastEatPicks || [])[idx];
    if (!pick) return;
    this.openTxModal(null, {
      type: 'expense',
      store: pick.shopName,
      category: 'food',
      payment: 'cash',
      amount: pick.price,
      note: pick.dishName,
      items: [{ name: pick.dishName, qty: 1, unitPrice: pick.price, subtotal: pick.price, matchedFavorite: true }],
      isConfirm: true,
      aiBanner: '已帶入推薦餐點，確認後即可儲存。'
    });
  },

  /* ========================================================================
     我的最愛操作
     ======================================================================== */
  toggleFavShopStar(shopId) {
    const s = this.state.favorites.shops.find(x => x.id === shopId);
    if (!s) return;
    s.starred = !s.starred;
    this.saveState();
    this.renderPage();
  },
  toggleFavDishStar(shopId, dishId) {
    const s = this.state.favorites.shops.find(x => x.id === shopId);
    const d = s?.dishes.find(x => x.id === dishId);
    if (!d) return;
    d.starred = !d.starred;
    this.saveState();
    this.renderPage();
  },
  deleteFavShop(shopId) {
    if (!confirm('確定要移除這間店家嗎？')) return;
    this.state.favorites.shops = this.state.favorites.shops.filter(x => x.id !== shopId);
    this.saveState();
    this.renderPage();
  },
  deleteFavDish(shopId, dishId) {
    const s = this.state.favorites.shops.find(x => x.id === shopId);
    if (!s) return;
    s.dishes = s.dishes.filter(d => d.id !== dishId);
    this.saveState();
    this.renderPage();
  },
  quickRecordFavorite(shopId, dishId) {
    const s = this.state.favorites.shops.find(x => x.id === shopId);
    const d = s?.dishes.find(x => x.id === dishId);
    if (!s || !d) return;
    this.openTxModal(null, {
      type: 'expense', store: s.name, category: 'food', payment: 'cash',
      amount: d.price || '', note: d.name,
      items: [{ name: d.name, qty: 1, unitPrice: d.price || 0, subtotal: d.price || 0, matchedFavorite: true }],
      isConfirm: true
    });
  },
  importDishFromLib(idx) {
    const item = (this._menuLibraryItems || [])[idx];
    if (!item) return;
    this.importDishToFav(item.shopName, item.region, item.dishName, item.price, item.note);
  },
  importDishToFav(shopName, region, dishName, price, note) {
    let shop = this.state.favorites.shops.find(s => s.name.trim().toLowerCase() === shopName.trim().toLowerCase());
    if (!shop) {
      shop = { id: genId(), name: shopName, region, category: 'food', starred: true, note: '', dishes: [] };
      this.state.favorites.shops.unshift(shop);
    }
    const existing = shop.dishes.find(d => d.name === dishName);
    if (existing) existing.starred = true;
    else shop.dishes.unshift({ id: genId(), name: dishName, price: Number(price) || 0, starred: true, note: note || '' });
    this.saveState();
    this.toast(`已收藏：${shopName} - ${dishName}`);
  },
  openAddFavShopModal() {
    this.showModal(`
      <div class="modal-head"><div class="modal-title">新增店家</div><button class="btn btn-ghost btn-sm" onclick="App.closeModal()">✕</button></div>
      <div class="modal-body">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">店家名稱 *</label><input class="input" id="newFavShopName"></div>
          <div class="form-group"><label class="form-label">地區（選填）</label><input class="input" id="newFavShopRegion" placeholder="北部 / 中部 / 南部"></div>
          <div class="form-group full"><label class="form-label">備註</label><input class="input" id="newFavShopNote"></div>
          <div class="form-group"><label class="form-label">首道星號餐點（選填）</label><input class="input" id="newFavFirstDish"></div>
          <div class="form-group"><label class="form-label">餐點價格 (NT$)</label><input type="number" class="input num" id="newFavFirstPrice"></div>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn btn-secondary" onclick="App.closeModal()">取消</button>
        <button class="btn btn-primary" onclick="App.submitNewFavShop()">儲存</button>
      </div>
    `);
  },
  submitNewFavShop() {
    const name = document.getElementById('newFavShopName').value.trim();
    if (!name) { this.toast('請輸入店家名稱'); return; }
    const region = document.getElementById('newFavShopRegion').value.trim();
    const note = document.getElementById('newFavShopNote').value.trim();
    const dishName = document.getElementById('newFavFirstDish').value.trim();
    const dishPrice = Math.max(0, Math.round(Number(document.getElementById('newFavFirstPrice').value) || 0));
    const dishes = dishName ? [{ id: genId(), name: dishName, price: dishPrice, starred: true, note: '' }] : [];
    this.state.favorites.shops.unshift({ id: genId(), name, region, category: 'food', starred: true, note, dishes });
    this.saveState();
    this.closeModal();
    this.favTab = 'shops';
    this.renderAll();
  },
  openAddDishModal(shopId) {
    const shop = this.state.favorites.shops.find(s => s.id === shopId);
    if (!shop) return;
    this.showModal(`
      <div class="modal-head"><div class="modal-title">新增餐點 — ${escHtml(shop.name)}</div><button class="btn btn-ghost btn-sm" onclick="App.closeModal()">✕</button></div>
      <div class="modal-body">
        <div class="form-grid">
          <div class="form-group full"><label class="form-label">餐點名稱 *</label><input class="input" id="newDishName"></div>
          <div class="form-group"><label class="form-label">價格 (NT$)</label><input type="number" class="input num" id="newDishPrice"></div>
          <div class="form-group"><label class="form-label">備註</label><input class="input" id="newDishNote"></div>
          <div class="form-group full"><label class="check-label"><input type="checkbox" id="newDishStar" checked> 標記為星號餐點</label></div>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn btn-secondary" onclick="App.closeModal()">取消</button>
        <button class="btn btn-primary" onclick="App.submitNewDish('${shopId}')">儲存</button>
      </div>
    `);
  },
  submitNewDish(shopId) {
    const shop = this.state.favorites.shops.find(s => s.id === shopId);
    const name = document.getElementById('newDishName').value.trim();
    if (!shop || !name) { this.toast('請輸入餐點名稱'); return; }
    const price = Math.max(0, Math.round(Number(document.getElementById('newDishPrice').value) || 0));
    const note = document.getElementById('newDishNote').value.trim();
    const starred = document.getElementById('newDishStar').checked;
    shop.dishes.unshift({ id: genId(), name, price, starred, note });
    this.saveState();
    this.closeModal();
    this.renderAll();
  },

  /* ========================================================================
     儲蓄目標
     ======================================================================== */
  openGoalModal(goalId = null) {
    const g = goalId ? (this.state.savingsGoals || []).find(x => x.id === goalId) : null;
    this.showModal(`
      <div class="modal-head"><div class="modal-title">${g ? '編輯儲蓄目標' : '新增目標'}</div><button class="btn btn-ghost btn-sm" onclick="App.closeModal()">✕</button></div>
      <div class="modal-body">
        <div class="form-grid">
          <div class="form-group full"><label class="form-label">目標名稱 *</label><input class="input" id="goalName" value="${escHtml(g?.name||'')}"></div>
          <div class="form-group"><label class="form-label">目標金額 (NT$) *</label><input type="number" class="input num" id="goalTarget" min="1" value="${g?.target||''}"></div>
          <div class="form-group"><label class="form-label">目前累積 (NT$)</label><input type="number" class="input num" id="goalSaved" min="0" value="${g?.saved??0}"></div>
          <div class="form-group full"><label class="form-label">預計完成日期（選填）</label><input type="date" class="input num" id="goalDeadline" value="${escHtml(g?.deadline||'')}"></div>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn btn-secondary" onclick="App.closeModal()">取消</button>
        <button class="btn btn-primary" onclick="App.submitGoal('${goalId||''}')">儲存</button>
      </div>
    `);
  },
  submitGoal(goalId) {
    const name = document.getElementById('goalName').value.trim();
    const target = Math.round(Number(document.getElementById('goalTarget').value) || 0);
    let saved = Math.max(0, Math.round(Number(document.getElementById('goalSaved').value) || 0));
    const deadline = document.getElementById('goalDeadline').value || '';
    if (!name || target <= 0) { this.toast('請填寫名稱與大於 0 的目標金額'); return; }
    if (saved > target) saved = target;
    const completed = saved >= target;
    if (goalId) {
      const idx = this.state.savingsGoals.findIndex(x => x.id === goalId);
      if (idx !== -1) this.state.savingsGoals[idx] = { id: goalId, name, target, saved, deadline, completed };
    } else {
      this.state.savingsGoals.push({ id: genId(), name, target, saved, deadline, completed });
    }
    this.saveState();
    this.closeModal();
    this.renderPage();
  },
  adjustGoal(id, delta) {
    const g = this.state.savingsGoals.find(x => x.id === id);
    if (!g) return;
    g.saved = Math.max(0, Math.min(g.target, (Number(g.saved) || 0) + delta));
    g.completed = g.saved >= g.target;
    this.saveState();
    this.renderPage();
  },
  deleteGoal(id) {
    if (!confirm('確定要刪除此儲蓄目標嗎？')) return;
    this.state.savingsGoals = this.state.savingsGoals.filter(x => x.id !== id);
    this.saveState();
    this.renderPage();
  },

  /* ========================================================================
     設定操作
     ======================================================================== */
  setAiMode(mode) {
    const cfg = AIService.loadConfig();
    cfg.mode = mode;
    AIService.saveConfig(cfg);
    this.updateNavBadges();
    this.renderPage();
    if (mode === 'gemini' && cfg.geminiKey && (!this._geminiModels || this._geminiModels.length === 0)) {
      this.fetchGeminiModels(true);
    }
  },

  onGeminiKeyChange() {
    this.saveAiConfigFromForm(false);
    const key = (document.getElementById('cfgGeminiKey')?.value || '').trim();
    if (key.length >= 20) {
      this.fetchGeminiModels(false);
    }
  },

  async fetchGeminiModels(silent = false) {
    this.saveAiConfigFromForm(false);
    const box = document.getElementById('aiTestResultBox');
    const btn = document.getElementById('btnFetchModels');
    if (btn) { btn.disabled = true; btn.textContent = '實測中...'; }
    if (box) box.innerHTML = '<div class="alert alert-info"><span><span class="spinner"></span> 正在逐一實測目前可連線的模型...</span></div>';
    try {
      const { working, tested, lastError } = await AIService.discoverWorkingGeminiModels(null, (cur, total, modelId, found) => {
        const b = document.getElementById('aiTestResultBox');
        if (b) b.innerHTML = `<div class="alert alert-info"><span><span class="spinner"></span> 正在實測第 ${cur}/${total} 個模型（${escHtml(modelId)}）… 目前已找到 ${found} 個可用</span></div>`;
      });

      this._geminiModels = working;
      const cfg = AIService.loadConfig();
      if (working.length > 0) {
        if (!working.some(m => m.id === cfg.geminiModel)) {
          cfg.geminiModel = working[0].id;
          AIService.saveConfig(cfg);
        }
        this.updateNavBadges();
        this.renderPage();
        const box2 = document.getElementById('aiTestResultBox');
        if (box2) {
          box2.innerHTML = `<div class="alert alert-success"><span>已實測找到 ${working.length} 個確定可連線的模型，並自動套用 <strong>${escHtml(cfg.geminiModel)}</strong>。</span></div>`;
        }
        if (!silent) this.toast(`已找到 ${working.length} 個可用模型`);
      } else {
        if (btn) { btn.disabled = false; btn.textContent = '自動尋找可用模型'; }
        if (box) {
          box.innerHTML = `<div class="alert alert-danger" style="flex-direction:column;align-items:flex-start;gap:4px;"><strong>實測 ${tested} 個模型皆無法連線</strong><code style="font-size:12px;word-break:break-all;">${escHtml(lastError || '此 API Key 目前無可用額度或金鑰無效')}</code></div>`;
        }
      }
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = '自動尋找可用模型'; }
      if (box) {
        box.innerHTML = `<div class="alert alert-danger" style="flex-direction:column;align-items:flex-start;gap:4px;"><strong>尋找模型失敗</strong><code style="font-size:12px;word-break:break-all;">${escHtml(err.message)}</code></div>`;
      }
    }
  },

  saveAiConfigFromForm(rerender = false) {
    const cfg = AIService.loadConfig();
    const gk = document.getElementById('cfgGeminiKey');
    if (gk) cfg.geminiKey = gk.value.trim();
    const gm = document.getElementById('cfgGeminiModel');
    if (gm) cfg.geminiModel = gm.value.trim() || 'gemini-2.5-flash';
    const us = document.getElementById('cfgUseSearch');
    if (us) cfg.useSearchForPrice = us.checked;
    const pd = document.getElementById('cfgPenaltyDays');
    if (pd) { cfg.eatPenaltyDays = Number(pd.value) || 5; this.eatPenaltyDays = cfg.eatPenaltyDays; }
    AIService.saveConfig(cfg);
    this.updateNavBadges();
    if (rerender) this.renderPage();
  },

  async testAiConnection() {
    this.saveAiConfigFromForm(false);
    const box = document.getElementById('aiTestResultBox');
    if (box) box.innerHTML = '<div class="alert alert-info"><span><span class="spinner"></span> 測試連線中...</span></div>';
    try {
      const reply = await AIService.callGemini({ prompt: '請只回覆「連線成功」四個字。', expectJson: false });
      this.toast('連線成功');
      if (box) box.innerHTML = `<div class="alert alert-success"><span>連線成功！模型回應：<strong>${escHtml(reply.slice(0, 60))}</strong></span></div>`;
    } catch (err) {
      this.toast('連線失敗');
      if (box) box.innerHTML = `<div class="alert alert-danger" style="flex-direction:column;align-items:flex-start;gap:4px;"><strong>連線失敗</strong><code style="font-size:12px;word-break:break-all;">${escHtml(err.message)}</code></div>`;
    }
  },

  openAgentRules() {
    this.showModal(`
      <div class="modal-head"><div class="modal-title">agent.md</div><button class="btn btn-ghost btn-sm" onclick="App.closeModal()">✕</button></div>
      <div class="modal-body">
        <pre style="white-space:pre-wrap;font-family:inherit;font-size:13.5px;line-height:1.7;background:var(--bg-subtle);padding:16px;border-radius:12px;">${escHtml(AIService.rulesText)}</pre>
      </div>
      <div class="modal-foot"><button class="btn btn-primary btn-sm" onclick="App.closeModal()">關閉</button></div>
    `, true);
  },

  changeMonth(delta) { this.selectedMonth = TimeUtil.shiftMonth(this.selectedMonth, delta); this.renderPage(); },
  setMonth(val) { if (/^\d{4}-\d{2}$/.test(val)) { this.selectedMonth = val; this.renderPage(); } },
  updateDefaultBudget(v) { this.state.budget = Math.max(0, Math.round(Number(v) || 0)); this.saveState(); this.toast('已更新預設預算'); },
  updateMonthlyBudget(v) {
    if (v === '') delete this.state.monthlyBudgets[this.selectedMonth];
    else this.state.monthlyBudgets[this.selectedMonth] = Math.max(0, Math.round(Number(v) || 0));
    this.saveState();
    this.toast(`已更新 ${this.selectedMonth} 預算`);
  },

  promptAddMeta(kind, type) {
    const name = prompt(`請輸入新的${kind==='cat'?'分類':'方式'}名稱：`);
    if (!name || !name.trim()) return;
    const item = { id: 'custom_' + Date.now().toString(36), type, name: name.trim(), icon: kind === 'cat' ? '🏷️' : '💳', disabled: false, deleted: false };
    if (kind === 'cat') this.state.customCategories.push(item);
    else this.state.customMethods.push(item);
    this.saveState();
    this.renderPage();
  },
  toggleMetaDisabled(kind, type, id) {
    const list = kind === 'cat' ? this.getCategories(type) : this.getMethods(type);
    const target = list.find(x => x.id === id);
    if (!target) return;
    const activeCount = list.filter(x => !x.disabled && !x.deleted).length;
    if (!target.disabled && activeCount <= 1) { this.toast('每組至少須保留一個啟用項目'); return; }
    this.setMetaProp(kind, target, { disabled: !target.disabled });
  },
  softDeleteMeta(kind, type, id) {
    const list = kind === 'cat' ? this.getCategories(type) : this.getMethods(type);
    const target = list.find(x => x.id === id);
    if (!target) return;
    const activeCount = list.filter(x => !x.disabled && !x.deleted).length;
    if (!target.disabled && activeCount <= 1) { this.toast('每組至少須保留一個啟用項目'); return; }
    this.setMetaProp(kind, target, { deleted: true, disabled: true });
  },
  setMetaProp(kind, target, patch) {
    if (target.isDefault) {
      const map = kind === 'cat' ? this.state.categoryOverrides : this.state.methodOverrides;
      map[target.id] = { ...(map[target.id] || {}), ...patch };
    } else {
      const arr = kind === 'cat' ? this.state.customCategories : this.state.customMethods;
      const it = arr.find(x => x.id === target.id);
      if (it) Object.assign(it, patch);
    }
    this.saveState();
    this.renderPage();
  },
  resetDefaultCatsMethods() {
    if (!confirm('確定要恢復預設分類與方式嗎？')) return;
    this.state.categoryOverrides = {};
    this.state.methodOverrides = {};
    this.saveState();
    this.renderPage();
    this.toast('已恢復預設');
  },

  importShopsJson(ev) {
    const file = ev.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const json = JSON.parse(reader.result);
        const incoming = Array.isArray(json) ? json : (Array.isArray(json.shops) ? json.shops : null);
        if (!incoming) throw new Error('JSON 必須包含 shops 陣列');
        const map = new Map(this.menuShops.map(s => [s.id || s.name, s]));
        for (const s of incoming) map.set(s.id || s.name, s);
        this.menuShops = Array.from(map.values());
        Storage.saveMenuShops(this.menuShops);
        this.renderPage();
        this.toast(`匯入成功，目前共 ${this.menuShops.length} 間店家`);
      } catch (err) {
        this.toast('匯入失敗：' + err.message);
      }
    };
    reader.readAsText(file);
  },
  exportShopsJson() {
    this.downloadFile(JSON.stringify({ schemaVersion: '1.0.0', module: 'menu-price-collector', shops: this.menuShops }, null, 2), `shops-${TimeUtil.today()}.json`, 'application/json');
  },
  exportJSON() {
    this.downloadFile(JSON.stringify(this.state, null, 2), `ai-ledger-${TimeUtil.today()}.json`, 'application/json');
    this.toast('已匯出 JSON 備份');
  },
  importJSON(ev) {
    const file = ev.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const json = JSON.parse(reader.result);
        if (json.version !== 2 || !Array.isArray(json.transactions)) throw new Error('格式錯誤');
        this.state = Storage.migrate(json);
        this.saveState();
        this.applyTheme();
        this.renderAll();
        this.toast('已還原 JSON 備份');
      } catch (err) {
        this.toast('匯入失敗：' + err.message);
      }
    };
    reader.readAsText(file);
  },
  exportCSV() {
    const headers = ['日期','時間','類型','店家或收入來源','分類','金額','原價','節省金額','固定支出','必要性','付款／入帳方式','備註'];
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [headers.map(q).join(',')];
    for (const t of this.state.transactions) {
      const cat = this.getCategoryById(t.category).name;
      const met = this.getMethodById(t.payment).name;
      const saved = t.type === 'expense' && Number(t.originalPrice) > Number(t.amount) ? (Number(t.originalPrice) - Number(t.amount)) : 0;
      rows.push(['\t' + t.date, t.time || '', t.type === 'income' ? '收入' : '支出', t.store, cat, t.amount, t.originalPrice || 0, saved, t.fixed ? '是' : '否', t.type === 'income' ? '-' : (t.necessary === false ? '非必要' : '必要'), met, t.note || ''].map(q).join(','));
    }
    this.downloadFile('\uFEFF' + rows.join('\r\n'), `ai-ledger-${TimeUtil.today()}.csv`, 'text/csv;charset=utf-8');
    this.toast('已匯出 CSV');
  },
  confirmRestoreDemo() {
    if (!confirm('確定要以示範資料覆蓋目前帳本嗎？')) return;
    this.state = Storage.createDemoState();
    this.saveState();
    this.renderAll();
    this.toast('已恢復示範資料');
  },

  downloadFile(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  showModal(html, wide = false) {
    const box = document.getElementById('modalBox');
    box.className = 'modal' + (wide ? ' wide' : '');
    box.innerHTML = html;
    document.getElementById('modalBackdrop').classList.add('open');
  },
  closeModal() {
    document.getElementById('modalBackdrop').classList.remove('open');
  },
  toast(msg) {
    const stack = document.getElementById('toastStack');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity 0.25s'; }, 2500);
    setTimeout(() => el.remove(), 2800);
  }
};

document.addEventListener('DOMContentLoaded', () => App.boot());
