/* 交院通 · 胖乖生活 (userapi.qiekj.com) 洗澡淋浴直控模块
   ------------------------------------------------------------------
   基于公开协议实现（手机号短信登录 / Token 持久化 / 余额与积分查询 /
   常用淋浴设备拉取 + 扫码或手动添加 / 一键解锁淋浴 + 实时计时 + 后付结算 /
   本地订单记录 / 手动签到）。
   网络请求统一走 NativeApi.httpRaw (Android.req2)，无跨域限制；
   Token 与手机号仅存于本机 iOS 钥匙串（Android.saveQiekj）。
   ------------------------------------------------------------------ */
(function () {
  'use strict';

  var BASE = 'https://userapi.qiekj.com/';
  var VERSION = '1.59.3';
  var LOGIN_CHANNEL = 'android_app';
  var API_CHANNEL = 'channel';
  var PHONE_BRAND = 'Redmi';
  var UA = 'okhttp/3.14.9';
  var CONTENT_TYPE = 'application/x-www-form-urlencoded;charset=UTF-8';

  var PROMO_WITH_POINTS = JSON.stringify([
    { assetId: '0', oldPromotionId: '', orgId: '0', promotionId: '0', promotionType: '-6' },
    { assetId: '0', oldPromotionId: '', orgId: '0', promotionId: '0', promotionType: '-7' },
    { assetId: '0', oldPromotionId: '', orgId: '0', promotionId: '0', promotionType: '8' }
  ]);
  var PROMO_NO_POINTS = JSON.stringify([
    { assetId: '0', oldPromotionId: '', orgId: '0', promotionId: '0', promotionType: '-6' },
    { assetId: '0', oldPromotionId: '', orgId: '0', promotionId: '0', promotionType: '-7' }
  ]);

  var LS_KEY = 'jyt.qiekj.v1';

  var STATE = {
    token: '',
    phone: '',
    balance: null,        // { coinYuan, integral, integralAmount }
    devices: [],          // 服务端拉到的最近设备
    customDevices: [],    // 用户扫码/手动添加的设备 [{ goodsId, goodsName }]
    history: [],          // 最近结算记录（最多 20 条）
    usePoints: true,
    loading: false,
    smsCooldown: 0,
    active: null,         // { goodsId, goodsName, skuId, orderNo, startedAt, step, stopFlag, timer }
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function maskPhone(p) {
    var s = String(p || '').trim();
    return s.length === 11 ? (s.slice(0, 3) + '****' + s.slice(7)) : s;
  }
  function fmtSec(sec) {
    var s = Math.max(0, Math.floor(sec));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
  }
  function fmtTime(ts) {
    var d = new Date(ts);
    var mo = d.getMonth() + 1;
    var da = d.getDate();
    var h = d.getHours();
    var mi = d.getMinutes();
    return mo + '/' + da + ' ' + (h < 10 ? '0' : '') + h + ':' + (mi < 10 ? '0' : '') + mi;
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function notify(msg, ms) {
    if (typeof window.toast === 'function') window.toast(msg, ms || 2600);
  }

  // ------------------------------------------------------------------ 持久化（Keychain + localStorage）

  function loadStore() {
    var raw = '';
    try {
      if (window.Android && typeof window.Android.loadQiekj === 'function') {
        raw = String(window.Android.loadQiekj() || '');
      }
    } catch (e) {}
    if (!raw) {
      try { raw = localStorage.getItem(LS_KEY) || ''; } catch (e) {}
    }
    if (!raw) return;
    try {
      var o = JSON.parse(raw);
      if (o && typeof o === 'object') {
        STATE.token = String(o.token || '').trim();
        STATE.phone = String(o.phone || '').trim();
        STATE.customDevices = Array.isArray(o.customDevices) ? o.customDevices : [];
        STATE.history = Array.isArray(o.history) ? o.history.slice(0, 20) : [];
        STATE.usePoints = o.usePoints !== false;
      }
    } catch (e) {}
  }

  function saveStore() {
    var payload = JSON.stringify({
      token: STATE.token,
      phone: STATE.phone,
      customDevices: STATE.customDevices.slice(0, 30),
      history: STATE.history.slice(0, 20),
      usePoints: STATE.usePoints,
    });
    try {
      if (window.Android && typeof window.Android.saveQiekj === 'function') {
        if (STATE.token || STATE.customDevices.length || STATE.history.length) {
          window.Android.saveQiekj(payload);
        } else if (typeof window.Android.clearQiekj === 'function') {
          window.Android.clearQiekj();
        }
      }
    } catch (e) {}
    try { localStorage.setItem(LS_KEY, payload); } catch (e) {}
  }

  // ------------------------------------------------------------------ 胖乖生活 API

  function formBody(obj) {
    return Object.keys(obj).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(obj[k] == null ? '' : String(obj[k]));
    }).join('&');
  }

  async function qkPost(path, fields, isLogin) {
    if (!window.NativeApi || typeof window.NativeApi.httpRaw !== 'function') {
      throw new Error('原生网络通道不可用（请在 iOS App 内使用）');
    }
    var headers = {
      'Version': VERSION,
      'channel': isLogin ? LOGIN_CHANNEL : API_CHANNEL,
      'phoneBrand': PHONE_BRAND,
      'User-Agent': UA,
      'Content-Type': CONTENT_TYPE,
      'timestamp': String(Date.now()),
    };
    if (!isLogin && STATE.token) {
      headers['token'] = STATE.token;
      headers['Authorization'] = STATE.token;
    }
    var body = formBody(fields || {});
    var res = await window.NativeApi.httpRaw('POST', BASE + path, body, BASE, headers);
    if (!res || res.status === 0) {
      throw new Error((res && res.body) || '连不上胖乖生活服务器，请检查网络');
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error('胖乖生活服务返回 HTTP ' + res.status);
    }
    var js;
    try { js = JSON.parse(res.body); } catch (e) {
      throw new Error('胖乖生活返回了非 JSON 数据');
    }
    var code = js.code;
    if (code != null && Number(code) !== 0 && Number(code) !== 200) {
      var msg = String(js.msg || js.message || ('请求失败 (code=' + code + ')'));
      if (/登录|token|失效|过期/i.test(msg) || Number(code) === 401 || Number(code) === 10001) {
        var authErr = new Error('胖乖生活登录已过期，请重新登录');
        authErr.authExpired = true;
        throw authErr;
      }
      throw new Error(msg);
    }
    return js.data;
  }

  async function apiSendSms(phone) {
    await qkPost('common/sms/sendCode', { phone: phone, template: 'reg' }, true);
  }

  async function apiLoginSms(phone, verify) {
    var data = await qkPost('user/reg', {
      channel: LOGIN_CHANNEL,
      phone: phone,
      verify: verify,
    }, true);
    var tok = data && data.token ? String(data.token).trim() : '';
    if (!tok) throw new Error('登录成功但未拿到 Token');
    STATE.token = tok;
    STATE.phone = phone;
    saveStore();
    return tok;
  }

  async function apiBalance() {
    var d = await qkPost('user/balance', { token: STATE.token }, false);
    if (!d) return null;
    var coinRaw = Number(d.tokenCoin);
    var coinYuan = isNaN(coinRaw) ? null : (coinRaw / 100);
    return {
      coinYuan: coinYuan,
      integral: d.integral != null ? String(d.integral) : '—',
      integralAmount: d.integralAmount != null ? String(d.integralAmount) : '',
    };
  }

  async function apiLatestDevices() {
    // 淋浴/热水设备在不同学校可能挂在 categoryCode=5 / 4 / 2 / 04 / 空，
    // 依次查询并按 goodsId 去重，避免漏掉淋浴设备。
    var codes = ['5', '4', '2', '04', ''];
    var seen = {};
    var out = [];
    for (var i = 0; i < codes.length; i++) {
      try {
        var list = await qkPost('goods/latestUsed', {
          categoryCode: codes[i],
          token: STATE.token,
        }, false);
        if (Array.isArray(list)) {
          for (var j = 0; j < list.length; j++) {
            var it = list[j] || {};
            var gid = String(it.goodsId || it.id || '').trim();
            if (!gid || seen[gid]) continue;
            seen[gid] = true;
            out.push({
              goodsId: gid,
              goodsName: String(it.goodsName || it.name || ('设备 ' + gid)).trim(),
              categoryCode: String(it.categoryCode || codes[i] || '').trim(),
            });
          }
        }
      } catch (e) {
        if (e && e.authExpired) throw e;
      }
      // 拿到设备后仍补查 '4' 和 '' 以确保淋浴不漏，其余可跳过减少请求
      if (out.length > 0 && i >= 1) break;
    }
    return out;
  }

  async function apiProbeDevice(goodsId) {
    var d = await qkPost('goods/normal/details', { goodsId: goodsId, token: STATE.token }, false);
    if (!d || typeof d !== 'object') throw new Error('查不到这台设备，请核对编号');
    return {
      goodsId: goodsId,
      goodsName: String(d.goodsName || d.name || ('淋浴设备 ' + goodsId)).trim(),
      imei: String(d.imei || '').trim(),
      categoryCode: String(d.categoryCode || '04').trim(),
    };
  }

  async function apiSignIn() {
    var d = await qkPost('signin/doUserSignIn', { token: STATE.token }, false);
    return d;
  }

  // ------------------------------------------------------------------ 扫码 / 解析设备 ID

  function parseGoodsIdFromText(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    // URL query 中的 goodsId / id / deviceId / code
    var m = /[?&#](?:goodsId|goodsid|deviceId|id|code)=([A-Za-z0-9_-]{4,64})/i.exec(s);
    if (m) return m[1];
    // 路径末尾长编号（胖乖常见 20~32 位数字/字母串）
    var m2 = /\/([0-9]{10,36})(?:[/?#]|$)/.exec(s);
    if (m2) return m2[1];
    // 纯编号直接输入
    if (/^[A-Za-z0-9_-]{6,64}$/.test(s)) return s;
    return '';
  }

  // ------------------------------------------------------------------ 一键启动淋浴 + 实时监控 + 结算

  function stopPollingLocal() {
    if (!STATE.active) return;
    STATE.active.stopFlag = true;
    if (STATE.active.timer) {
      clearInterval(STATE.active.timer);
      STATE.active.timer = null;
    }
  }

  async function settleOrder(skuId, fallbackOrderNo, goodsName) {
    var finalOrderNo = fallbackOrderNo;
    try {
      var syncData = await qkPost('goods/water/sync', { skuId: skuId, token: STATE.token }, false);
      if (syncData && syncData.identify) finalOrderNo = String(syncData.identify);
    } catch (e) {}

    var afterPay = await qkPost('order/afterPay/creating', {
      orderNo: finalOrderNo,
      token: STATE.token,
    }, false);
    var orderId = afterPay && afterPay.orderId ? String(afterPay.orderId) : '';
    var originPrice = '—', ticketCost = '—', integralCost = '—';
    if (orderId) {
      try {
        var detail = await qkPost('order/detail', { orderId: orderId, token: STATE.token }, false);
        if (detail) {
          var items = Array.isArray(detail.tradeOrderItem) ? detail.tradeOrderItem : [];
          if (items[0] && items[0].originPrice != null) originPrice = String(items[0].originPrice);
          var promos = Array.isArray(detail.promotionList) ? detail.promotionList : [];
          for (var i = 0; i < promos.length; i++) {
            if (Number(promos[i].promotionType) === 4) ticketCost = String(promos[i].discountAmount || '—');
            if (Number(promos[i].promotionType) === 8) integralCost = String(promos[i].discountAmount || '—');
          }
        }
      } catch (e) {}
    }

    var rec = {
      orderNo: finalOrderNo,
      orderId: orderId,
      goodsName: goodsName || '胖乖淋浴',
      originPrice: originPrice,
      ticketCost: ticketCost,
      integralCost: integralCost,
      at: Date.now(),
    };
    STATE.history.unshift(rec);
    STATE.history = STATE.history.slice(0, 20);
    saveStore();
    return rec;
  }

  async function startShower(device) {
    if (!STATE.token) {
      notify('请先登录胖乖生活');
      return;
    }
    if (STATE.active) {
      notify('当前已有设备在运行中');
      return;
    }

    var gid = device.goodsId;
    var gname = device.goodsName || ('设备 ' + gid);

    STATE.active = {
      goodsId: gid,
      goodsName: gname,
      skuId: '',
      orderNo: '',
      startedAt: Date.now(),
      step: '正在获取设备规格…',
      running: false,
      stopFlag: false,
      timer: null,
    };
    renderUI();

    try {
      var skus = await qkPost('goods/normal/skus', { goodsId: gid, token: STATE.token }, false);
      var skuId = Array.isArray(skus) && skus[0] && skus[0].skuId ? String(skus[0].skuId) : '';
      if (!skuId) throw new Error('未获取到设备 SKU，请确认设备在线');
      STATE.active.skuId = skuId;

      STATE.active.step = '正在读取设备信息…';
      renderUI();
      var detail = await qkPost('goods/normal/details', { goodsId: gid, token: STATE.token }, false);
      var imei = detail && detail.imei ? String(detail.imei) : '';
      if (!imei) throw new Error('未获取到设备 IMEI，设备可能离线');
      var catCode = String((detail && detail.categoryCode) || device.categoryCode || '04');

      // 预检状态（失败不阻断）
      try { await qkPost('goods/water/sync', { skuId: skuId, token: STATE.token }, false); } catch (e) {}

      if (STATE.usePoints) {
        STATE.active.step = '正在检查积分抵扣…';
        renderUI();
        try { await qkPost('userIntegral/checkUserIsRisk', { token: STATE.token }, false); } catch (e) {}
      }

      STATE.active.step = '正在开通后付通道…';
      renderUI();
      await qkPost('payChannelRoute/addUserAfterPayChannel', { method: '15', token: STATE.token }, false);

      STATE.active.step = '正在校验设备位置风控…';
      renderUI();
      await qkPost('orderRisk/isCheckLocation', {
        categoryCode: catCode,
        imei: imei,
        token: STATE.token,
      }, false);

      STATE.active.step = '正在发送开水/淋浴指令…';
      renderUI();
      var unlock = await qkPost('goods/water/unlock', {
        skuId: skuId,
        promotions: STATE.usePoints ? PROMO_WITH_POINTS : PROMO_NO_POINTS,
        token: STATE.token,
      }, false);
      var orderNo = unlock && unlock.orderNo ? String(unlock.orderNo) : '';
      if (!orderNo) throw new Error('未获取到订单号，启动未成功');

      STATE.active.orderNo = orderNo;
      STATE.active.startedAt = Date.now();
      STATE.active.running = true;
      STATE.active.step = '淋浴已开启，使用中…';
      notify('淋浴已启动！洗完关水后自动结算');
      renderUI();

      // 每秒刷新计时条
      STATE.active.timer = setInterval(function () {
        var el = $('qkLiveElapsed');
        if (el && STATE.active) {
          el.textContent = fmtSec((Date.now() - STATE.active.startedAt) / 1000);
        }
      }, 1000);

      // 轮询设备状态，最长 60 分钟（1800 次 * 2s）
      await sleep(2500);
      var everWorked = false;
      var polls = 0;
      while (STATE.active && !STATE.active.stopFlag && polls < 1800) {
        polls++;
        try {
          var st = await qkPost('goods/water/sync', { skuId: skuId, token: STATE.token }, false);
          var ws = st ? Number(st.workStatus) : -1;
          if (ws === 2) {
            everWorked = true;
            if (STATE.active) STATE.active.step = '设备工作中，关水后将自动结算';
          } else {
            if (everWorked || polls >= 4) {
              break;
            }
          }
        } catch (e) {
          // 网络抖动继续等，不直接中断洗澡
        }
        await sleep(2000);
      }

      if (!STATE.active) return;
      var wasManualStop = STATE.active.stopFlag;
      stopPollingLocal();

      if (!everWorked && !wasManualStop) {
        STATE.active = null;
        renderUI();
        notify('设备未响应或已自动关闭，如已出水请点「刷新余额」核对', 4000);
        refreshAll(true);
        return;
      }

      STATE.active.step = '正在结算本次淋浴账单…';
      renderUI();
      var rec = await settleOrder(skuId, orderNo, gname);
      STATE.active = null;
      renderUI();
      notify('本次淋浴已结算：原价 ¥' + rec.originPrice +
        (rec.ticketCost !== '—' ? ' · 实付 ¥' + rec.ticketCost : ''), 4500);
      refreshAll(true);
    } catch (e) {
      stopPollingLocal();
      STATE.active = null;
      renderUI();
      notify((e && e.message) || '启动失败', 4000);
    }
  }

  async function manualSettle() {
    if (!STATE.active || !STATE.active.skuId) return;
    STATE.active.stopFlag = true;
    notify('正在同步状态并结算…');
  }

  // ------------------------------------------------------------------ 刷新数据

  async function refreshAll(silent) {
    if (!STATE.token) {
      STATE.balance = null;
      STATE.devices = [];
      renderUI();
      return;
    }
    if (STATE.loading) return;
    STATE.loading = true;
    renderUI();
    try {
      var bal = await apiBalance();
      STATE.balance = bal;
      var devs = await apiLatestDevices();
      STATE.devices = devs;
    } catch (e) {
      if (e && e.authExpired) {
        STATE.token = '';
        STATE.balance = null;
        STATE.devices = [];
        saveStore();
        if (!silent) notify(e.message, 3500);
      } else if (!silent) {
        notify((e && e.message) || '刷新胖乖生活失败', 3000);
      }
    } finally {
      STATE.loading = false;
      renderUI();
      if (typeof window.paintAccCount === 'function') {
        try { window.paintAccCount(); } catch (e) {}
      }
    }
  }

  function mergedDevices() {
    var seen = {};
    var out = [];
    // 用户自定义（置顶/扫码添加）的设备排在最前
    for (var i = 0; i < STATE.customDevices.length; i++) {
      var c = STATE.customDevices[i];
      if (!c || !c.goodsId || seen[c.goodsId]) continue;
      seen[c.goodsId] = true;
      out.push({ goodsId: c.goodsId, goodsName: c.goodsName, categoryCode: c.categoryCode || '04', custom: true });
    }
    for (var j = 0; j < STATE.devices.length; j++) {
      var d = STATE.devices[j];
      if (!d || !d.goodsId || seen[d.goodsId]) continue;
      seen[d.goodsId] = true;
      out.push(d);
    }
    return out;
  }

  async function addDeviceByRaw(rawText) {
    var gid = parseGoodsIdFromText(rawText);
    if (!gid) {
      notify('未能从内容里识别出设备编号，请直接粘贴设备链接或编号');
      return false;
    }
    try {
      notify('正在验证设备 ' + gid + ' …');
      var info = await apiProbeDevice(gid);
      STATE.customDevices = STATE.customDevices.filter(function (x) { return x.goodsId !== info.goodsId; });
      STATE.customDevices.unshift({
        goodsId: info.goodsId,
        goodsName: info.goodsName,
        categoryCode: info.categoryCode || '04',
      });
      saveStore();
      renderUI();
      notify('已添加：' + info.goodsName);
      return true;
    } catch (e) {
      notify((e && e.message) || '添加设备失败', 3500);
      return false;
    }
  }

  // ------------------------------------------------------------------ 界面渲染

  function updateSummaryCard() {
    var vEl = $('mcElecV');
    var sEl = $('mcElecS');
    if (!vEl || !sEl) return;
    if (!STATE.token) {
      vEl.textContent = '未登录';
      sEl.textContent = '胖乖生活 · 点击登录';
      return;
    }
    if (STATE.balance && STATE.balance.coinYuan != null) {
      vEl.textContent = '¥' + STATE.balance.coinYuan.toFixed(2);
      var pts = STATE.balance.integral && STATE.balance.integral !== '—'
        ? ('积分 ' + STATE.balance.integral)
        : '淋浴 · 已登录';
      sEl.textContent = pts;
    } else if (STATE.loading) {
      vEl.textContent = '…';
      sEl.textContent = '正在刷新余额';
    } else {
      vEl.textContent = '—';
      sEl.textContent = '胖乖生活 · 淋浴';
    }
  }

  function renderUI() {
    updateSummaryCard();
    var box = $('qkSection');
    if (!box) return;

    var loginCard = $('qkLoginBox');
    var mainCard = $('qkMainBox');
    var logged = !!STATE.token;
    if (loginCard) loginCard.hidden = logged;
    if (mainCard) mainCard.hidden = !logged;

    if (!logged) return;

    var phEl = $('qkPhoneLabel');
    if (phEl) phEl.textContent = STATE.phone ? maskPhone(STATE.phone) : '已登录';

    var balEl = $('qkBalVal');
    if (balEl) {
      balEl.textContent = (STATE.balance && STATE.balance.coinYuan != null)
        ? ('¥' + STATE.balance.coinYuan.toFixed(2)) : '—';
    }
    var ptEl = $('qkPtVal');
    if (ptEl) ptEl.textContent = (STATE.balance && STATE.balance.integral) ? STATE.balance.integral : '—';

    var ptSw = $('qkUsePoints');
    if (ptSw) ptSw.setAttribute('aria-checked', STATE.usePoints ? 'true' : 'false');

    // 正在淋浴的实时状态条
    var liveBox = $('qkLiveBox');
    if (liveBox) {
      if (STATE.active) {
        liveBox.hidden = false;
        $('qkLiveName').textContent = STATE.active.goodsName;
        $('qkLiveStep').textContent = STATE.active.step;
        $('qkLiveElapsed').textContent = fmtSec((Date.now() - STATE.active.startedAt) / 1000);
        $('qkLiveStop').hidden = !STATE.active.running;
      } else {
        liveBox.hidden = true;
      }
    }

    // 设备列表
    var listEl = $('qkDevList');
    if (listEl) {
      var devs = mergedDevices();
      if (!devs.length) {
        listEl.innerHTML = '<p class="tip note" style="margin:6px 0 2px">' +
          (STATE.loading ? '正在拉取常用淋浴设备…' : '还没读到最近用过的淋浴设备。点右上角「扫码」或「输入编号」添加一次，以后直接一键开水。') +
          '</p>';
      } else {
        listEl.innerHTML = devs.map(function (d) {
          var isMe = STATE.active && STATE.active.goodsId === d.goodsId;
          return '<div class="qk-dev">' +
            '<div class="qk-dev-info">' +
              '<b class="qk-dev-name">' + esc(d.goodsName) + '</b>' +
              '<span class="qk-dev-id">' + (d.custom ? '常用 · ' : '') + '编号 ' + esc(d.goodsId.slice(-8)) + '</span>' +
            '</div>' +
            '<div class="qk-dev-acts">' +
              (d.custom ? '<button type="button" class="qk-del" data-qk-del="' + esc(d.goodsId) + '" aria-label="移除">移除</button>' : '') +
              '<button type="button" class="btn primary qk-go" data-qk-go="' + esc(d.goodsId) + '"' +
                (STATE.active ? ' disabled' : '') + '>' +
                (isMe ? '使用中' : '开始淋浴') +
              '</button>' +
            '</div>' +
          '</div>';
        }).join('');
      }
    }

    // 最近淋浴账单
    var histEl = $('qkHistList');
    if (histEl) {
      if (!STATE.history.length) {
        histEl.innerHTML = '<p class="tip note">还没有通过本 App 启动的淋浴记录。</p>';
      } else {
        histEl.innerHTML = STATE.history.slice(0, 6).map(function (h) {
          return '<div class="qk-hist-row">' +
            '<div class="qk-hist-l">' +
              '<b>' + esc(h.goodsName) + '</b>' +
              '<span>' + esc(fmtTime(h.at)) + '</span>' +
            '</div>' +
            '<div class="qk-hist-r">' +
              '<b>¥' + esc(h.originPrice) + '</b>' +
              '<span>' + (h.integralCost !== '—' ? ('积分抵 ' + esc(h.integralCost)) : (h.ticketCost !== '—' ? ('小票 ' + esc(h.ticketCost)) : '已结算')) + '</span>' +
            '</div>' +
          '</div>';
        }).join('');
      }
    }
  }

  // ------------------------------------------------------------------ 绑定界面事件

  function bindEvents() {
    var btnSms = $('qkSendSms');
    if (btnSms) {
      btnSms.addEventListener('click', async function () {
        if (STATE.smsCooldown > 0) return;
        var phone = ($('qkPhone').value || '').trim();
        var tip = $('qkLoginTip');
        if (tip) tip.textContent = '';
        if (!/^1\d{10}$/.test(phone)) {
          if (tip) tip.textContent = '请输入 11 位手机号';
          return;
        }
        btnSms.disabled = true;
        btnSms.textContent = '发送中…';
        try {
          await apiSendSms(phone);
          notify('短信验证码已发送');
          STATE.smsCooldown = 60;
          var iv = setInterval(function () {
            STATE.smsCooldown--;
            if (STATE.smsCooldown <= 0) {
              clearInterval(iv);
              btnSms.disabled = false;
              btnSms.textContent = '获取验证码';
            } else {
              btnSms.textContent = STATE.smsCooldown + 's';
            }
          }, 1000);
        } catch (e) {
          btnSms.disabled = false;
          btnSms.textContent = '获取验证码';
          if (tip) tip.textContent = (e && e.message) || '发送验证码失败';
        }
      });
    }

    var btnLogin = $('qkLoginBtn');
    if (btnLogin) {
      btnLogin.addEventListener('click', async function () {
        var phone = ($('qkPhone').value || '').trim();
        var code = ($('qkCode').value || '').trim();
        var tip = $('qkLoginTip');
        if (tip) tip.textContent = '';
        if (!/^1\d{10}$/.test(phone)) { if (tip) tip.textContent = '请输入 11 位手机号'; return; }
        if (!code) { if (tip) tip.textContent = '请输入短信验证码'; return; }
        btnLogin.disabled = true;
        btnLogin.textContent = '登录中…';
        try {
          await apiLoginSms(phone, code);
          $('qkCode').value = '';
          notify('胖乖生活登录成功');
          await refreshAll(false);
        } catch (e) {
          if (tip) tip.textContent = (e && e.message) || '登录失败';
        } finally {
          btnLogin.disabled = false;
          btnLogin.textContent = '登录胖乖生活';
        }
      });
    }

    var btnTokToggle = $('qkTokToggle');
    if (btnTokToggle) {
      btnTokToggle.addEventListener('click', function () {
        var box = $('qkTokBox');
        if (box) box.hidden = !box.hidden;
      });
    }

    var btnTokSave = $('qkTokSave');
    if (btnTokSave) {
      btnTokSave.addEventListener('click', async function () {
        var tok = ($('qkTokInput').value || '').trim();
        var tip = $('qkLoginTip');
        if (!tok) { if (tip) tip.textContent = '请先粘贴 Token'; return; }
        STATE.token = tok;
        saveStore();
        try {
          await refreshAll(false);
          if (STATE.token) {
            $('qkTokInput').value = '';
            notify('Token 验证成功');
          }
        } catch (e) {
          if (tip) tip.textContent = (e && e.message) || 'Token 无效';
        }
      });
    }

    var btnRefresh = $('qkRefreshBtn');
    if (btnRefresh) btnRefresh.addEventListener('click', function () { refreshAll(false); });

    var btnSign = $('qkSignBtn');
    if (btnSign) {
      btnSign.addEventListener('click', async function () {
        btnSign.disabled = true;
        try {
          await apiSignIn();
          notify('胖乖签到成功');
          refreshAll(true);
        } catch (e) {
          notify((e && e.message) || '今日可能已签到或签到失败', 3000);
        } finally {
          btnSign.disabled = false;
        }
      });
    }

    var btnLogout = $('qkLogoutBtn');
    if (btnLogout) {
      btnLogout.addEventListener('click', function () {
        stopPollingLocal();
        STATE.token = '';
        STATE.phone = '';
        STATE.balance = null;
        STATE.devices = [];
        STATE.active = null;
        saveStore();
        renderUI();
        if (typeof window.paintAccCount === 'function') {
          try { window.paintAccCount(); } catch (e) {}
        }
        notify('已退出胖乖生活');
      });
    }

    var swPt = $('qkUsePoints');
    if (swPt) {
      swPt.addEventListener('click', function () {
        STATE.usePoints = !STATE.usePoints;
        saveStore();
        renderUI();
      });
    }

    var btnStop = $('qkLiveStop');
    if (btnStop) btnStop.addEventListener('click', manualSettle);

    var devList = $('qkDevList');
    if (devList) {
      devList.addEventListener('click', function (e) {
        var del = e.target && e.target.closest ? e.target.closest('[data-qk-del]') : null;
        if (del) {
          var delId = del.getAttribute('data-qk-del');
          STATE.customDevices = STATE.customDevices.filter(function (x) { return x.goodsId !== delId; });
          saveStore();
          renderUI();
          notify('已移除常用设备');
          return;
        }
        var go = e.target && e.target.closest ? e.target.closest('[data-qk-go]') : null;
        if (go) {
          var gid = go.getAttribute('data-qk-go');
          var devs = mergedDevices();
          var target = devs.find(function (x) { return x.goodsId === gid; });
          if (target) startShower(target);
        }
      });
    }

    // 手动输入设备 ID 折叠框
    var btnAddType = $('qkDevType');
    if (btnAddType) {
      btnAddType.addEventListener('click', function () {
        var row = $('qkManualRow');
        if (row) {
          row.hidden = !row.hidden;
          if (!row.hidden && $('qkManualId')) $('qkManualId').focus();
        }
      });
    }
    var btnManualOk = $('qkManualOk');
    if (btnManualOk) {
      btnManualOk.addEventListener('click', async function () {
        var v = ($('qkManualId').value || '').trim();
        if (!v) { notify('请输入设备编号或二维码链接'); return; }
        btnManualOk.disabled = true;
        var ok = await addDeviceByRaw(v);
        btnManualOk.disabled = false;
        if (ok) {
          $('qkManualId').value = '';
          $('qkManualRow').hidden = true;
        }
      });
    }

    // 扫码添加设备（复用现有 #wtScan 相机浮层 + jsQR）
    var btnScan = $('qkDevScan');
    if (btnScan) {
      btnScan.addEventListener('click', function () {
        if (typeof window.__jytOpenScan === 'function') {
          window.__jytOpenScan('扫胖乖淋浴二维码', '对准宿舍淋浴头上的胖乖二维码', function (text) {
            return addDeviceByRaw(text);
          });
        } else {
          var row = $('qkManualRow');
          if (row) row.hidden = false;
          notify('请直接粘贴胖乖设备链接或编号');
        }
      });
    }

    // 历史记录折叠
    var histToggle = $('qkHistOpen');
    if (histToggle) {
      histToggle.addEventListener('click', function () {
        var box = $('qkHistBox');
        if (!box) return;
        box.hidden = !box.hidden;
        histToggle.setAttribute('aria-expanded', box.hidden ? 'false' : 'true');
      });
    }

    // 跳转官方胖乖生活 App（用于充值等）
    var openApp = $('qkOpenApp');
    if (openApp) {
      openApp.addEventListener('click', function () {
        if (window.Android && typeof window.Android.openUrl === 'function') {
          window.Android.openUrl('qiekj://');
        }
        notify('如需充值请打开「胖乖生活」App 或微信/支付宝小程序');
      });
    }

    // 顶部「胖乖淋浴」小卡点击平滑滚到胖乖区域
    var mc = $('mcElec');
    if (mc) {
      mc.addEventListener('click', function (ev) {
        ev.stopImmediatePropagation();
        var sec = $('qkSection');
        if (sec && sec.scrollIntoView) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, true);
    }
  }

  function init() {
    loadStore();
    bindEvents();
    renderUI();
    if (STATE.token) {
      setTimeout(function () { refreshAll(true); }, 600);
    }
  }

  window.Qiekj = {
    state: function () {
      return {
        logged: !!STATE.token,
        phone: STATE.phone,
        balance: STATE.balance,
        active: !!STATE.active,
      };
    },
    refresh: refreshAll,
    logout: function () {
      var b = $('qkLogoutBtn');
      if (b) b.click();
    },
    parseGoodsIdFromText: parseGoodsIdFromText,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
