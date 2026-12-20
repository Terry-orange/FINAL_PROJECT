/* ==========================================================================
   AI簡帳 — 「今天吃什麼」動態推薦與預算監管演算法 (js/recommender.js)
   ========================================================================== */

const Recommender = {
  compute(state, monthBudget, monthExpense, penaltyDays = 5, seedOffset = 0, menuShops = []) {
    const today = TimeUtil.today();
    const ym = TimeUtil.currentMonth();
    const remainingBudget = monthBudget > 0 ? Math.max(0, monthBudget - monthExpense) : 0;
    const remainingRatio = monthBudget > 0 ? remainingBudget / monthBudget : 1;
    const dayOfMonth = new Date().getDate();
    const totalDays = TimeUtil.daysInMonth(ym);
    const remainingDays = Math.max(1, totalDays - dayOfMonth + 1);
    const dailySafeBudget = Math.round(remainingBudget / remainingDays);
    const safeMealBudget = Math.max(70, Math.round(dailySafeBudget * 0.45));

    let budgetMode = 'healthy';
    let budgetModeLabel = '預算充裕';
    if (monthBudget > 0 && remainingRatio < 0.15) {
      budgetMode = 'tight';
      budgetModeLabel = '省錢模式';
    } else if (monthBudget > 0 && remainingRatio < 0.40) {
      budgetMode = 'caution';
      budgetModeLabel = '預算偏緊';
    }

    const foodTxs = (state.transactions || []).filter(t => t.type === 'expense' && t.category === 'food');
    const shopHistory = {};
    const recentExcluded = new Set();

    for (const tx of foodTxs) {
      const diff = TimeUtil.diffDays(tx.date, today);
      if (diff === null || diff < 0) continue;
      const key = tx.store.trim().toLowerCase();
      if (!shopHistory[key]) shopHistory[key] = { store: tx.store, minDiff: diff, count7d: 0, lastAmount: Number(tx.amount) || 100, lastNote: tx.note || '' };
      if (diff < shopHistory[key].minDiff) {
        shopHistory[key].minDiff = diff;
        shopHistory[key].lastAmount = Number(tx.amount) || shopHistory[key].lastAmount;
        if (tx.note) shopHistory[key].lastNote = tx.note;
      }
      if (diff <= 7) shopHistory[key].count7d += 1;
      if (diff <= penaltyDays) recentExcluded.add(tx.store.trim());
    }

    // 決定候選來源：優先「我的最愛」；若尚未建立最愛，自動改用「過去餐飲紀錄 + 內建菜單庫」作為備援
    let sourceMode = 'favorites';
    let sourceShops = (state.favorites?.shops || []).map(s => ({
      id: s.id, name: s.name, starred: Boolean(s.starred), note: s.note || '',
      dishes: Array.isArray(s.dishes) ? s.dishes : []
    }));

    if (sourceShops.length === 0) {
      sourceMode = 'fallback';
      const seen = new Set();
      // 先納入過去吃過的餐飲紀錄
      for (const h of Object.values(shopHistory)) {
        const k = h.store.trim().toLowerCase();
        if (!seen.has(k) && h.store !== '未命名支出') {
          seen.add(k);
          sourceShops.push({
            id: 'hist_' + k, name: h.store, starred: false, note: '曾吃過的店家',
            dishes: [{ id: 'hd_' + k, name: h.lastNote || '常點餐點', price: h.lastAmount || 100, starred: false, note: '' }]
          });
        }
      }
      // 再補入內建菜單庫（丹丹漢堡、迷客夏、鮮茶道等）
      for (const ms of (menuShops || [])) {
        const k = (ms.name || '').trim().toLowerCase();
        if (!k || seen.has(k)) continue;
        seen.add(k);
        const flatDishes = [];
        for (const cat of (ms.menu || [])) {
          for (const it of (cat.items || [])) {
            const pr = it.price != null ? Number(it.price) : (it.prices ? Object.values(it.prices).find(v => v != null) : null);
            if (pr) flatDishes.push({ id: 'lib_' + flatDishes.length, name: it.name, price: Number(pr), starred: false, note: it.note || '' });
          }
        }
        if (flatDishes.length > 0) {
          sourceShops.push({ id: ms.id || k, name: ms.name, starred: false, note: '內建菜單庫', dishes: flatDishes.slice(0, 5) });
        }
      }
    }

    const candidates = [];
    for (const shop of sourceShops) {
      const hist = shopHistory[shop.name.trim().toLowerCase()];
      const daysSince = hist ? hist.minDiff : 999;
      const count7d = hist ? hist.count7d : 0;

      const dishes = shop.dishes || [];
      const starredDishes = dishes.filter(d => d.starred);
      let targetDishes = starredDishes.length > 0 ? starredDishes : dishes.slice(0, 2);
      // 若最愛店家沒有建任何單品餐點，仍保留該店家作為候選
      if (targetDishes.length === 0) {
        targetDishes = [{
          id: 'default_' + shop.id,
          name: (hist && hist.lastNote) || '招牌餐點',
          price: (hist && hist.lastAmount) || 100,
          starred: false,
          note: shop.note || ''
        }];
      }

      for (const dish of targetDishes) {
        let score = 50;
        const reasons = [];
        let penalized = false;

        if (daysSince <= 2) {
          score -= 80;
          penalized = true;
          reasons.push(`近 ${daysSince} 天吃過`);
        } else if (daysSince <= penaltyDays) {
          score -= Math.round(55 - (daysSince - 2) * 8);
          penalized = true;
          reasons.push(`近 ${daysSince} 天吃過`);
        }
        if (count7d >= 2) score -= count7d * 10;

        if (daysSince === 999) {
          score += 36;
          reasons.push('近期尚未造訪');
        } else if (daysSince > penaltyDays) {
          score += Math.min(45, daysSince * 3);
          reasons.push(`已 ${daysSince} 天沒吃`);
        }

        if (dish.starred) score += 14;
        if (shop.starred) score += 6;

        const price = Number(dish.price) || 100;
        let budgetFit = '符合預算';
        if (budgetMode === 'tight') {
          if (price <= 100) { score += 28; budgetFit = '百元省錢首選'; reasons.push('符合百元省錢門檻'); }
          else if (price <= 130) { score += 5; budgetFit = '尚可負擔'; }
          else { score -= 45; budgetFit = '偏高價位'; }
        } else if (budgetMode === 'caution') {
          if (price <= safeMealBudget) { score += 18; budgetFit = '符合單餐預算'; reasons.push('落在單餐建議額度內'); }
          else if (price > safeMealBudget * 1.4) { score -= 22; budgetFit = '略高於建議額度'; }
        } else {
          if (price <= safeMealBudget * 1.6) { score += 8; budgetFit = '預算輕鬆負擔'; }
        }

        candidates.push({
          shopId: shop.id,
          shopName: shop.name,
          dishId: dish.id,
          dishName: dish.name,
          price,
          note: dish.note || shop.note || '',
          daysSince,
          penalized,
          budgetFit,
          score,
          reasons
        });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const deduped = [];
    const seenShop = new Set();
    for (const c of candidates) {
      if (!seenShop.has(c.shopName)) {
        seenShop.add(c.shopName);
        deduped.push(c);
      }
    }

    const nonPenalized = deduped.filter(c => !c.penalized);
    const pool = nonPenalized.length >= 3 ? nonPenalized : deduped;
    const rotated = pool.length > 1
      ? pool.map((_, i) => pool[(i + (seedOffset % pool.length)) % pool.length])
      : pool;

    return {
      sourceMode,
      budgetInfo: {
        monthBudget, monthExpense, remainingBudget, remainingRatio,
        remainingDays, dailySafeBudget, safeMealBudget, budgetMode, budgetModeLabel
      },
      excludedShops: Array.from(recentExcluded),
      picks: rotated.slice(0, 3)
    };
  },

  async fetchAICommentary(recData) {
    if (!AIService.isGeminiReady() || !recData.picks.length) return null;
    const top = recData.picks[0];
    const prompt = `請根據以下計算結果，寫一段 40~70 字自然簡潔的繁體中文推薦理由（不要列點、不要太浮誇）：
- 首選：${top.shopName} 的「${top.dishName}」（約 NT$ ${top.price}）
- 久未造訪：${top.daysSince === 999 ? '最近都沒吃過' : top.daysSince + ' 天沒吃'}
- 已排除近期常吃：${recData.excludedShops.join('、') || '無'}
- 本月預算：${recData.budgetInfo.budgetModeLabel}（剩餘 ${fmtMoney(recData.budgetInfo.remainingBudget)}，約 ${Math.round(recData.budgetInfo.remainingRatio * 100)}%）`;
    try {
      return await AIService.callGemini({ prompt, expectJson: false });
    } catch {
      return null;
    }
  }
};
