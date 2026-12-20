/* ==========================================================================
   AI簡帳 — Gemini API 引擎、Canvas 圖片壓縮、查價與 agent.md 載入 (js/ai-service.js)
   ========================================================================== */

const DEFAULT_AI_CONFIG = {
  mode: 'demo', // 'demo' | 'gemini'
  geminiKey: '',
  geminiModel: 'gemini-2.5-flash',
  useSearchForPrice: true,
  eatPenaltyDays: 5
};

const FALLBACK_AGENT_RULES = `# AI簡帳 — Agent 行為規範 (agent.md)
1. 純前端架構：資料與 Gemini API Key 僅保存於瀏覽器 localStorage，絕不上傳第三方伺服器。
2. 拍照辨識：前端 Canvas 壓縮圖片轉 Base64 直傳 Gemini API，解析為純 JSON（店家、本地日期時間、分類、付款方式、實付總額、原價折扣、消費明細 items），並比對本地「我的最愛」。所有結果須經確認彈窗微調後再入帳。
3. 自動查價：優先比對本地菜單庫 (data/shops.json) 與最愛歷史紀錄；查無再透過 Gemini 聯網查詢公開定價。若查無明確標價，強制執行「方案 B」防幻覺規則，嚴禁捏造金額。
4. 今天吃什麼：由前端計算近 3~7 天排除名單、久未造訪天數與預算狀態，AI 僅負責撰寫自然簡潔的推薦理由。
5. 本地時間：一律使用電腦本地時間 YYYY-MM-DD / HH:mm。`;

const AIService = {
  rulesText: FALLBACK_AGENT_RULES,

  async loadAgentRules() {
    try {
      const res = await fetch('./agent.md');
      if (res.ok) {
        const txt = await res.text();
        if (txt && txt.trim().length > 20) this.rulesText = txt.trim();
      }
    } catch {}
    return this.rulesText;
  },

  loadConfig() {
    try {
      const raw = localStorage.getItem(AI_CONFIG_KEY);
      if (!raw) return { ...DEFAULT_AI_CONFIG };
      const parsed = JSON.parse(raw);
      // 向下相容舊鍵名 provider -> mode
      if (!parsed.mode && parsed.provider) {
        parsed.mode = parsed.provider === 'gemini' ? 'gemini' : 'demo';
      }
      return { ...DEFAULT_AI_CONFIG, ...parsed };
    } catch {
      return { ...DEFAULT_AI_CONFIG };
    }
  },

  saveConfig(cfg) {
    localStorage.setItem(AI_CONFIG_KEY, JSON.stringify({
      mode: cfg.mode === 'gemini' ? 'gemini' : 'demo',
      geminiKey: (cfg.geminiKey || '').trim(),
      geminiModel: (cfg.geminiModel || 'gemini-2.5-flash').trim(),
      useSearchForPrice: cfg.useSearchForPrice !== false,
      eatPenaltyDays: Number(cfg.eatPenaltyDays) || 5
    }));
  },

  isGeminiReady(cfg = this.loadConfig()) {
    return cfg.mode === 'gemini' && Boolean(cfg.geminiKey && cfg.geminiKey.trim());
  },

  /* HTML5 Canvas 即時圖片壓縮轉 Base64 */
  compressImageToBase64(file, maxDim = 1280, quality = 0.78) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('讀取圖片失敗'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('無法解析圖片格式'));
        img.onload = () => {
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width >= height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          const base64 = dataUrl.split(',')[1];
          const compressedBytes = Math.round((base64.length * 3) / 4);
          resolve({
            dataUrl,
            base64,
            mimeType: 'image/jpeg',
            width,
            height,
            originalBytes: file.size || compressedBytes,
            compressedBytes
          });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  },

  extractJSON(text) {
    if (!text) throw new Error('AI 未回傳任何內容');
    const cleaned = text.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end === -1) throw new Error('AI 回傳格式非有效 JSON');
    return JSON.parse(cleaned.slice(start, end + 1));
  },

  async callGemini({ prompt, imageBase64 = null, mimeType = 'image/jpeg', expectJson = true, useSearch = false }) {
    const cfg = this.loadConfig();
    if (!this.isGeminiReady(cfg)) throw new Error('尚未設定 Gemini API Key');

    const model = (cfg.geminiModel || 'gemini-2.5-flash').trim();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cfg.geminiKey.trim())}`;
    const sysPrompt = this.rulesText + `\n\n現在電腦本地時間：${TimeUtil.today()} ${TimeUtil.nowTime()}`;

    const parts = [{ text: prompt }];
    if (imageBase64) {
      parts.push({ inline_data: { mime_type: mimeType, data: imageBase64 } });
    }

    const body = {
      system_instruction: { parts: [{ text: sysPrompt }] },
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: 0.2,
        ...(expectJson && !useSearch ? { responseMimeType: 'application/json' } : {})
      },
      ...(useSearch ? { tools: [{ google_search: {} }] } : {})
    };

    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
    } catch (err) {
      throw new Error(`無法連線至 Gemini API（請檢查網路狀態：${err.message}）`);
    }

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      // 若 Google Search Grounding 遭限流 (429) 或不支援 (400/403)，自動退回純模型再試一次
      if (useSearch && (res.status === 400 || res.status === 403 || res.status === 429)) {
        return this.callGemini({ prompt, imageBase64, mimeType, expectJson, useSearch: false });
      }
      if (res.status === 429) {
        throw new Error('已達 Gemini 免費方案每分鐘／每日請求上限，請稍候約 30~60 秒再試，或至「設定 → API 設定」切換其他可用模型。');
      }
      throw new Error(json?.error?.message || `Gemini API 錯誤 (${res.status})`);
    }

    const text = json?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
    return expectJson ? this.extractJSON(text) : text.trim();
  },

  /* 自動向 Gemini API 讀取候選清單並逐一實測，只保留確定能成功連線的模型 */
  async discoverWorkingGeminiModels(apiKey = null, onProgress = null) {
    const key = (apiKey ?? this.loadConfig().geminiKey ?? '').trim();
    if (!key) throw new Error('請先輸入 Gemini API Key');

    const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}&pageSize=100`;
    let res;
    try {
      res = await fetch(url);
    } catch (err) {
      throw new Error(`無法連線至 Gemini API（${err.message}）`);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json?.error?.message || `讀取模型失敗 (${res.status})`);
    }

    const raw = Array.isArray(json.models) ? json.models : [];
    const excludeRe = /embedding|aqa|imagen|veo|tts|audio|live|robotics|computer-use|deep-research|image-generation|gemma|learnlm|bisection/i;

    const priority = (id) => {
      if (id === 'gemini-2.5-flash') return 0;
      if (id === 'gemini-2.5-flash-lite') return 1;
      if (id === 'gemini-flash-latest') return 2;
      if (id === 'gemini-2.0-flash') return 3;
      if (id === 'gemini-2.0-flash-lite') return 4;
      if (/^gemini-2\.5-flash/i.test(id)) return 5;
      if (/^gemini-2\.0-flash/i.test(id)) return 6;
      if (/^gemini-.*flash/i.test(id)) return 7;
      if (/^gemini-2\.5-pro/i.test(id)) return 8;
      if (/^gemini-/i.test(id)) return 9;
      return 10;
    };

    const candidates = raw
      .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map(m => ({
        id: String(m.name || '').replace(/^models\//, ''),
        displayName: m.displayName || String(m.name || '').replace(/^models\//, '')
      }))
      .filter(m => m.id && /^gemini-/i.test(m.id) && !excludeRe.test(m.id))
      .sort((a, b) => priority(a.id) - priority(b.id) || a.id.localeCompare(b.id))
      .slice(0, 10); // 只實測最有可能支援多模態且免費額度高的前 10 個，避免耗盡每分鐘額度

    const working = [];
    let lastError = '';

    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      if (onProgress) onProgress(i + 1, candidates.length, cand.id, working.length);
      try {
        const pingUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cand.id)}:generateContent?key=${encodeURIComponent(key)}`;
        const pingRes = await fetch(pingUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
            generationConfig: { maxOutputTokens: 4, temperature: 0 }
          })
        });
        if (pingRes.ok) {
          working.push(cand);
          // 已找到 4 個確定可用的模型就停止，避免多餘請求觸發限流
          if (working.length >= 4) break;
        } else {
          const errJson = await pingRes.json().catch(() => ({}));
          lastError = errJson?.error?.message || `HTTP ${pingRes.status}`;
        }
      } catch (e) {
        lastError = e.message;
      }
    }

    return { working, tested: candidates.length, lastError };
  },

  /* 拍照辨識 */
  async parseReceipt(compressedImg, state, activeCats, activeMethods, demoPreset = null) {
    if (demoPreset || !this.isGeminiReady()) {
      await new Promise(r => setTimeout(r, 550));
      return this.simulateReceipt(demoPreset || 'dandan', state);
    }

    const favSummary = (state.favorites?.shops || []).map(s =>
      `${s.name}: [${s.dishes.filter(d => d.starred).map(d => d.name).join(', ')}]`
    ).join(' | ');

    const prompt = `請仔細分析這張台灣發票、收據或點餐明細圖片，嚴格依 agent.md 規則回傳純 JSON。
可用支出分類 ID：${activeCats}
可用付款方式 ID：${activeMethods}
使用者本地「我的最愛」清單：${favSummary || '尚無'}
若圖片中沒有日期或時間，請使用本地日期 ${TimeUtil.today()} 與時間 ${TimeUtil.nowTime()}。

重要欄位規定：
1. amount 必須填寫發票上最終「總計／合計／實付金額」（正整數，除非真的免費否則不可填 0）。
2. originalPrice 只有在發票有明確折扣、折讓或原價時才填折扣前原價；若無折扣，originalPrice 必須填 0（切勿把總計填進 originalPrice 而讓 amount 為 0）。
3. items 陣列中每一筆品項都要盡可能從圖中讀出單價 unitPrice 與小計 subtotal（整數）；若品項名稱與「我的最愛」相符請將 matchedFavorite 設為 true。
4. store 請從發票抬頭、賣方名稱或 Logo 辨識店家名稱。`;

    const parsed = await this.callGemini({
      prompt,
      imageBase64: compressedImg.base64,
      mimeType: compressedImg.mimeType,
      expectJson: true
    });
    return this.normalizeParsedReceipt(parsed, state);
  },

  normalizeParsedReceipt(raw, state) {
    const favDishNames = [];
    (state.favorites?.shops || []).forEach(s => s.dishes.forEach(d => {
      if (d.starred) favDishNames.push(d.name.toLowerCase());
    }));
    const items = Array.isArray(raw.items) ? raw.items.map(it => {
      const name = String(it.name || '品項').trim();
      const qty = Math.max(1, Math.round(Number(it.qty) || 1));
      const unitPrice = Math.max(0, Math.round(Number(it.unitPrice ?? it.subtotal) || 0));
      const subtotal = Math.max(0, Math.round(Number(it.subtotal ?? (unitPrice * qty)) || 0));
      const matched = Boolean(it.matchedFavorite) || favDishNames.some(fn =>
        fn.includes(name.toLowerCase()) || name.toLowerCase().includes(fn.slice(0, 4))
      );
      return { name, qty, unitPrice, subtotal, matchedFavorite: matched };
    }) : [];
    const itemsSum = items.reduce((a, b) => a + b.subtotal, 0);
    let amount = Math.max(0, Math.round(Number(raw.amount) || itemsSum));
    let originalPrice = Math.max(0, Math.round(Number(raw.originalPrice) || 0));
    if (amount === 0 && originalPrice > 0) {
      amount = originalPrice;
      originalPrice = 0;
    }

    // 確保分類與付款方式無論回傳 ID 或中文名稱都能正確對應
    const catMap = { '餐飲': 'food', '購物': 'shopping', '交通': 'transport', '居住': 'housing', '醫療': 'medical', '娛樂': 'entertainment', '其他支出': 'other_expense' };
    const payMap = { '現金': 'cash', '信用卡': 'card', '行動支付': 'mobile', '電子票證': 'transit', '轉帳': 'transfer', 'line pay': 'mobile', '街口': 'mobile', '悠遊卡': 'transit' };
    const rawCat = String(raw.category || 'food').trim();
    const rawPay = String(raw.payment || 'mobile').trim();
    const category = catMap[rawCat] || rawCat;
    const payment = payMap[rawPay.toLowerCase()] || payMap[rawPay] || rawPay;

    // 支援西元 YYYY/MM/DD 與台灣民國年 115/12/20 轉為標準 YYYY-MM-DD
    let normDate = String(raw.date || '').replace(/[/.年]/g, '-').replace(/[月]/g, '-').replace(/[日]/g, '').trim();
    const rocMatch = normDate.match(/^(\d{2,3})-(\d{1,2})-(\d{1,2})$/);
    if (rocMatch) {
      const y = Number(rocMatch[1]) + 1911;
      normDate = `${y}-${TimeUtil.pad(rocMatch[2])}-${TimeUtil.pad(rocMatch[3])}`;
    } else {
      const stdMatch = normDate.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      if (stdMatch) {
        normDate = `${stdMatch[1]}-${TimeUtil.pad(stdMatch[2])}-${TimeUtil.pad(stdMatch[3])}`;
      }
    }
    const curY = new Date().getFullYear();
    const parsedYear = Number(normDate.slice(0, 4));
    const validDate = (/^\d{4}-\d{2}-\d{2}$/.test(normDate) && parsedYear >= 2000 && parsedYear <= curY + 1)
      ? normDate
      : TimeUtil.today();

    return {
      store: String(raw.store || '未命名支出').trim(),
      date: validDate,
      time: /^\d{2}:\d{2}$/.test(String(raw.time || '').trim()) ? String(raw.time).trim() : TimeUtil.nowTime(),
      category,
      payment,
      amount,
      originalPrice: originalPrice > amount ? originalPrice : 0,
      items,
      note: String(raw.note || items.map(i => i.name).join('、')).trim(),
      confidence: raw.confidence || 'high',
      warnings: Array.isArray(raw.warnings) ? raw.warnings : []
    };
  },

  simulateReceipt(preset, state) {
    const presets = {
      dandan: {
        store: '丹丹漢堡', date: TimeUtil.today(), time: TimeUtil.nowTime(),
        category: 'food', payment: 'cash', amount: 144, originalPrice: 0,
        items: [
          { name: '1號餐（赤肉麵線焿＋脆皮炸雞）', qty: 1, unitPrice: 109, subtotal: 109, matchedFavorite: true },
          { name: '香酥米糕', qty: 1, unitPrice: 35, subtotal: 35, matchedFavorite: false }
        ],
        note: '1號餐、香酥米糕', confidence: 'high',
        warnings: ['目前為示範模式結果，於設定頁填入 Gemini API Key 即可辨識真實照片。']
      },
      milksha: {
        store: '迷客夏', date: TimeUtil.today(), time: TimeUtil.nowTime(),
        category: 'food', payment: 'mobile', amount: 125, originalPrice: 135,
        items: [
          { name: '珍珠伯爵紅茶拿鐵（大）', qty: 1, unitPrice: 70, subtotal: 70, matchedFavorite: true },
          { name: '芋頭鮮奶（中）', qty: 1, unitPrice: 65, subtotal: 65, matchedFavorite: true }
        ],
        note: '環保杯折抵 10 元', confidence: 'high',
        warnings: ['偵測到環保杯折抵 NT$ 10，已自動填入原價與實付金額。']
      },
      convenience: {
        store: '7-ELEVEN', date: TimeUtil.today(), time: TimeUtil.nowTime(),
        category: 'food', payment: 'mobile', amount: 103, originalPrice: 148,
        items: [
          { name: '經典奮起湖雞腿便當', qty: 1, unitPrice: 64, subtotal: 64, matchedFavorite: false },
          { name: '純喫茶無糖綠茶', qty: 1, unitPrice: 25, subtotal: 25, matchedFavorite: false },
          { name: '茶葉蛋', qty: 1, unitPrice: 14, subtotal: 14, matchedFavorite: false }
        ],
        note: 'i珍食折扣明細', confidence: 'high',
        warnings: ['偵測到折扣折讓 NT$ 45，已填入原價計算本次節省。']
      }
    };
    return this.normalizeParsedReceipt(presets[preset] || presets.dandan, state);
  },

  /* 三層自動查價（本地 shops.json -> 最愛/歷史 -> Gemini 聯網查價 + 方案 B） */
  async lookupPrice(queryText, menuShops, state) {
    const q = queryText.trim();
    const tokens = q.toLowerCase().split(/[\s,，、＋+]+/).filter(Boolean);
    const localMatches = [];

    // 第 1 層：本地菜單庫 (data/shops.json)
    for (const shop of (menuShops || [])) {
      const shopNameL = shop.name.toLowerCase();
      const shopHit = tokens.some(t => shopNameL.includes(t) || t.includes(shopNameL));
      for (const cat of (shop.menu || [])) {
        for (const item of (cat.items || [])) {
          const itemL = item.name.toLowerCase();
          const itemScore = tokens.reduce((acc, t) => {
            if (itemL.includes(t)) return acc + 3;
            if (shopNameL.includes(t)) return acc + 2;
            if ((cat.category || '').toLowerCase().includes(t)) return acc + 1;
            return acc;
          }, 0);
          if (itemScore >= 3 || (shopHit && tokens.length === 1)) {
            if (item.prices && typeof item.prices === 'object') {
              for (const [sz, pr] of Object.entries(item.prices)) {
                if (pr !== null && pr !== undefined) {
                  localMatches.push({
                    source: 'local_menu',
                    sourceLabel: `本地菜單庫 (${shop.region || '一般'})`,
                    store: shop.name,
                    itemName: `${item.name} (${sz})`,
                    price: Number(pr),
                    note: item.note || cat.category,
                    score: itemScore + (tokens.some(t => sz.toLowerCase() === t || t.includes(sz.toLowerCase())) ? 3 : 0)
                  });
                }
              }
            } else if (item.price !== null && item.price !== undefined) {
              localMatches.push({
                source: 'local_menu',
                sourceLabel: `本地菜單庫 (${shop.region || '一般'})`,
                store: shop.name,
                itemName: item.name,
                price: Number(item.price),
                note: item.note || cat.category,
                score: itemScore
              });
            }
          }
        }
      }
    }

    // 第 2 層：我的最愛與歷史紀錄
    const favMatches = [];
    for (const shop of (state.favorites?.shops || [])) {
      const sL = shop.name.toLowerCase();
      for (const dish of (shop.dishes || [])) {
        const dL = dish.name.toLowerCase();
        const sc = tokens.reduce((acc, t) => acc + (dL.includes(t) ? 3 : 0) + (sL.includes(t) ? 2 : 0), 0);
        if (sc >= 3 && dish.price > 0) {
          favMatches.push({
            source: 'favorite',
            sourceLabel: '我的最愛',
            store: shop.name,
            itemName: dish.name,
            price: Number(dish.price),
            note: dish.note || '',
            score: sc + 1
          });
        }
      }
    }

    const histMatches = [];
    for (const tx of (state.transactions || [])) {
      if (tx.type !== 'expense') continue;
      const hay = `${tx.store} ${tx.note} ${(tx.items || []).map(i => i.name).join(' ')}`.toLowerCase();
      const sc = tokens.reduce((acc, t) => acc + (hay.includes(t) ? 2 : 0), 0);
      if (sc >= 2 && tx.amount > 0) {
        histMatches.push({
          source: 'history',
          sourceLabel: `歷史紀錄 (${tx.date})`,
          store: tx.store,
          itemName: tx.note || tx.store,
          price: Number(tx.amount),
          note: '過去消費紀錄',
          score: sc
        });
      }
    }

    const combined = [...localMatches, ...favMatches, ...histMatches]
      .sort((a, b) => b.score - a.score)
      .filter((m, idx, arr) => arr.findIndex(x => x.store === m.store && x.itemName === m.itemName && x.price === m.price) === idx)
      .slice(0, 8);

    if (combined.length > 0) {
      return { status: 'found', tier: 'local', results: combined };
    }

    // 第 3 層：Gemini 聯網查價（含方案 B 防幻覺）
    const cfg = this.loadConfig();
    if (this.isGeminiReady(cfg)) {
      const prompt = `使用者沒有發票，想查詢台灣店家與餐點價格：「${q}」。
請依 agent.md 的「方案 B 防幻覺鐵則」，只回傳純 JSON（不要其他文字）：
{
  "status": "found" 或 "needs_info",
  "store": "店家名稱",
  "results": [
    { "store": "店名", "itemName": "品項名稱", "price": 整數價格或null, "note": "來源或參考說明" }
  ],
  "message": "若為無公開標價之獨立小店或無法確認價格，請回傳 status: needs_info 且 price: null，嚴禁捏造"
}`;
      const aiRes = await this.callGemini({
        prompt,
        expectJson: true,
        useSearch: cfg.useSearchForPrice !== false
      });
      const results = (aiRes.results || []).map(r => ({
        source: 'ai_estimate',
        sourceLabel: 'Gemini 查詢',
        store: r.store || aiRes.store || q,
        itemName: r.itemName || q,
        price: r.price != null ? Math.round(Number(r.price)) : null,
        note: r.note || aiRes.message || ''
      }));
      return {
        status: aiRes.status || (results.some(r => r.price) ? 'found' : 'needs_info'),
        tier: 'gemini',
        results,
        message: aiRes.message || ''
      };
    }

    // 示範模式常見連鎖參考 + 方案 B
    const demoChains = [
      { keys: ['麥當勞', '大麥克'], store: '麥當勞', itemName: '大麥克經典配餐', price: 140, note: '示範參考價' },
      { keys: ['麥當勞', '勁辣'], store: '麥當勞', itemName: '勁辣雞腿堡經典配餐', price: 140, note: '示範參考價' },
      { keys: ['50嵐', '四季春'], store: '50嵐', itemName: '四季春＋珍波椰 (L)', price: 45, note: '示範參考價（南區）' },
      { keys: ['50嵐', '波霸奶茶'], store: '50嵐', itemName: '波霸奶茶 (L)', price: 55, note: '示範參考價（南區）' },
      { keys: ['星巴克', '那堤', '拿鐵'], store: '星巴克', itemName: '特大杯冰那堤', price: 155, note: '示範參考價' }
    ];
    const demoHit = demoChains.filter(c => c.keys.some(k => q.toLowerCase().includes(k.toLowerCase())));
    if (demoHit.length > 0) {
      return {
        status: 'found',
        tier: 'demo',
        results: demoHit.map(d => ({ source: 'ai_estimate', sourceLabel: '示範查價', ...d }))
      };
    }

    return {
      status: 'needs_info',
      tier: 'plan_b',
      results: [],
      message: `本地菜單庫查無「${q}」的明確標價。依防幻覺方案 B 規則不捏造價格，請帶入店名後手動輸入金額（或於設定頁填入 Gemini API Key 啟用即時聯網查價）。`
    };
  }
};
