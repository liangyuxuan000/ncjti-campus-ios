/* 交院通 · 南昌交通学院 正方新教务系统 (jw.ncjti.edu.cn/jwglxt) 适配层
   ------------------------------------------------------------------
   接管 NativeApi.handle 中的教务接口：
     - /api/jw/captcha : 拉取登录页 csrftoken + RSA 公钥 + 同会话图形验证码
     - /api/login      : RSA-PKCS#1 v1.5 加密密码 + 验证码登录（或网页登录后的 trusted 会话）→ 拉取课表与学籍
     - /api/sync       : 复用当前会话刷新课表；会话失效时提示输入验证码或网页登录
     - /api/eams/web   : 唤起内置 WKWebView 打开教务登录页，登录成功后自动同步 Cookie 返回
     - /api/unbind     : 清空本地教务凭据与会话 Cookie
   同时把原版属于郑州航院的接口（门户/公告/空教室/财务/学工等）安全置空，
   保留 /api/cx/*（学习通）和 /api/water/*（慧生活798）走原版 native.js。
   ------------------------------------------------------------------ */
(function () {
  'use strict';

  var JW_ORIGIN = 'https://jw.ncjti.edu.cn';
  var JW_PREFIX = '/jwglxt';
  var JW_BASE = JW_ORIGIN + JW_PREFIX;
  var JW_LOGIN_URL = JW_BASE + '/xtgl/login_slogin.html';
  var JW_PUBKEY_URL = JW_BASE + '/xtgl/login_getPublicKey.html';
  var JW_KAPTCHA_URL = JW_BASE + '/kaptcha';
  var JW_KB_INDEX = JW_BASE + '/kbcx/xskbcx_cxXskbcxIndex.html?gnmkdm=N2151&layout=default';
  var JW_KB_API_1 = JW_BASE + '/kbcx/xskbcx_cxXsgrkb.html?gnmkdm=N2151';
  var JW_KB_API_2 = JW_BASE + '/kbcx/xskbcx_cxXsKb.html?gnmkdm=N2151';

  // 缓存最近一次拉取的登录页上下文（与当前 JSESSIONID 绑定）
  var loginCtx = { csrftoken: '', modulus: '', exponent: '', mmsfjm: '1', at: 0 };

  // ------------------------------------------------------------------ Base64 & BigInt RSA PKCS#1 v1.5

  function b64ToBytes(b64) {
    var clean = String(b64 || '').replace(/\s+/g, '');
    var bin = atob(clean);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToB64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }

  function bytesToHex(bytes) {
    var hex = '';
    for (var i = 0; i < bytes.length; i++) {
      var h = bytes[i].toString(16);
      hex += h.length === 1 ? '0' + h : h;
    }
    return hex;
  }

  function hexToBytes(hex, byteLen) {
    var h = hex;
    while (h.length < byteLen * 2) h = '0' + h;
    if (h.length > byteLen * 2) h = h.slice(h.length - byteLen * 2);
    var out = new Uint8Array(byteLen);
    for (var i = 0; i < byteLen; i++) {
      out[i] = parseInt(h.substr(i * 2, 2), 16);
    }
    return out;
  }

  function utf8Encode(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        var c2 = str.charCodeAt(++i);
        var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63),
                 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      }
    }
    return new Uint8Array(out);
  }

  function modPow(base, exp, mod) {
    var result = 1n;
    var b = base % mod;
    var e = exp;
    while (e > 0n) {
      if (e & 1n) result = (result * b) % mod;
      e >>= 1n;
      b = (b * b) % mod;
    }
    return result;
  }

  function randNonZeroByte() {
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      var a = new Uint8Array(1);
      do { crypto.getRandomValues(a); } while (a[0] === 0);
      return a[0];
    }
    return 1 + Math.floor(Math.random() * 255);
  }

  /** 正方新教务标准 RSA PKCS#1 v1.5 加密，与前端 jsbn/rsa.js + hex2b64 一致。 */
  function zfRsaEncrypt(password, modulusB64, exponentB64) {
    var modBytes = b64ToBytes(modulusB64);
    var expBytes = b64ToBytes(exponentB64);
    var nHex = bytesToHex(modBytes).replace(/^0+/, '') || '0';
    var eHex = bytesToHex(expBytes).replace(/^0+/, '') || '0';
    var n = BigInt('0x' + nHex);
    var e = BigInt('0x' + eHex);
    var bitLen = n.toString(2).length;
    var k = (bitLen + 7) >> 3;
    var msg = utf8Encode(String(password || ''));
    if (msg.length > k - 11) {
      throw new Error('密码过长，无法加密');
    }
    var em = new Uint8Array(k);
    em[0] = 0x00;
    em[1] = 0x02;
    var psLen = k - msg.length - 3;
    for (var i = 0; i < psLen; i++) em[2 + i] = randNonZeroByte();
    em[2 + psLen] = 0x00;
    for (var j = 0; j < msg.length; j++) em[3 + psLen + j] = msg[j];
    var m = BigInt('0x' + bytesToHex(em));
    var c = modPow(m, e, n);
    var outBytes = hexToBytes(c.toString(16), k);
    return bytesToB64(outBytes);
  }

  // ------------------------------------------------------------------ HTTP 封装

  function jwReq(method, url, body, referer, headers) {
    if (!window.NativeApi || typeof window.NativeApi.httpRaw !== 'function') {
      return Promise.reject(new Error('原生网络通道不可用'));
    }
    return window.NativeApi.httpRaw(method, url, body || '', referer || JW_LOGIN_URL, headers || null);
  }

  function formEncode(pairs) {
    return pairs.map(function (kv) {
      return encodeURIComponent(kv[0]) + '=' + encodeURIComponent(kv[1] == null ? '' : String(kv[1]));
    }).join('&');
  }

  function extractInput(html, nameOrId) {
    var re = new RegExp(
      '<input[^>]+(?:id|name)=["\']' + nameOrId + '["\'][^>]*value=["\']?([^"\'>\\s]*)',
      'i'
    );
    var m = re.exec(html);
    if (m) return m[1];
    var re2 = new RegExp(
      '<input[^>]+value=["\']?([^"\'>\\s]*)[^>]+(?:id|name)=["\']' + nameOrId + '["\']',
      'i'
    );
    var m2 = re2.exec(html);
    return m2 ? m2[1] : '';
  }

  function extractTips(html) {
    var m = /<p[^>]+id=["']tips["'][^>]*>([\s\S]*?)<\/p>/i.exec(html || '');
    if (!m) return '';
    return m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  }

  function looksLikeLoginPage(res) {
    if (!res) return true;
    var u = String(res.url || '');
    var b = String(res.body || '');
    if (/login_slogin\.html/i.test(u)) return true;
    if (/id=["']csrftoken["']/i.test(b) && /id=["']yhm["']/i.test(b)) return true;
    return false;
  }

  // ------------------------------------------------------------------ 周次与节次解析

  /** 解析正方周次串，如 "1-16周", "1-8周(单),10-16周(双)", "3周,5-7周" */
  function parseZfWeeks(zcd) {
    var set = {};
    var raw = String(zcd || '').replace(/（/g, '(').replace(/）/g, ')').replace(/，/g, ',');
    var parts = raw.split(/[,;、\s]+/);
    for (var i = 0; i < parts.length; i++) {
      var seg = parts[i].trim();
      if (!seg) continue;
      var parity = 0; // 0=all, 1=odd, 2=even
      if (/单/.test(seg)) parity = 1;
      else if (/双/.test(seg)) parity = 2;
      var range = /(\d+)\s*[-~—至到]\s*(\d+)/.exec(seg);
      if (range) {
        var a = parseInt(range[1], 10);
        var b = parseInt(range[2], 10);
        if (a > 0 && b >= a && b <= 30) {
          for (var w = a; w <= b; w++) {
            if (parity === 1 && w % 2 === 0) continue;
            if (parity === 2 && w % 2 === 1) continue;
            set[w] = true;
          }
        }
      } else {
        var single = /(\d+)/.exec(seg);
        if (single) {
          var sw = parseInt(single[1], 10);
          if (sw > 0 && sw <= 30) set[sw] = true;
        }
      }
    }
    return Object.keys(set).map(Number).sort(function (x, y) { return x - y; });
  }

  /** 解析节次串，如 "1-2" / "5-6" / "3" → 0 基准数组 [0, 1] */
  function parseZfPeriods(jcs) {
    var s = String(jcs || '').trim();
    var m = /(\d+)\s*[-~—]\s*(\d+)/.exec(s);
    var out = [];
    if (m) {
      var a = parseInt(m[1], 10);
      var b = parseInt(m[2], 10);
      for (var p = a; p <= b; p++) {
        if (p >= 1 && p <= 16) out.push(p - 1);
      }
      return out;
    }
    var m2 = /(\d+)/.exec(s);
    if (m2) {
      var p1 = parseInt(m2[1], 10);
      if (p1 >= 1 && p1 <= 16) out.push(p1 - 1);
    }
    return out;
  }

  function guessTerm() {
    var now = new Date();
    var y = now.getFullYear();
    var mo = now.getMonth() + 1;
    if (mo >= 8) return { xnm: String(y), xqm: '3' };
    if (mo === 1) return { xnm: String(y - 1), xqm: '3' };
    return { xnm: String(y - 1), xqm: '12' };
  }

  function parseSelectedTerm(html) {
    var guess = guessTerm();
    var xnm = '', xqm = '';
    try {
      var doc = new DOMParser().parseFromString(html || '', 'text/html');
      var selY = doc.querySelector('select[name="xnm"], #xnm');
      if (selY) {
        var optY = selY.querySelector('option[selected]') || selY.options[selY.selectedIndex];
        if (optY && /^\d{4}$/.test(String(optY.value || '').trim())) {
          xnm = String(optY.value).trim();
        }
      }
      var selT = doc.querySelector('select[name="xqm"], #xqm');
      if (selT) {
        var optT = selT.querySelector('option[selected]') || selT.options[selT.selectedIndex];
        if (optT && /^(3|12|16)$/.test(String(optT.value || '').trim())) {
          xqm = String(optT.value).trim();
        }
      }
    } catch (e) {}
    return { xnm: xnm || guess.xnm, xqm: xqm || guess.xqm };
  }

  function termLabel(xnm, xqm, xsxx) {
    var yStr = (xsxx && xsxx.XNMC) ? String(xsxx.XNMC).trim()
      : (xnm + '-' + (parseInt(xnm, 10) + 1));
    var tStr = (xsxx && xsxx.XQMMC) ? String(xsxx.XQMMC).trim()
      : (xqm === '12' ? '2' : (xqm === '16' ? '3' : '1'));
    return yStr + ' 学年第 ' + tStr + ' 学期';
  }

  function parseZfTimetable(jsonData, xnm, xqm, fallbackUser) {
    var xsxx = (jsonData && jsonData.xsxx) || {};
    var kbList = (jsonData && Array.isArray(jsonData.kbList)) ? jsonData.kbList : [];

    var profile = {
      name: String(xsxx.XM || '').trim(),
      studentId: String(xsxx.XH || fallbackUser || '').trim(),
      clazz: String(xsxx.BJMC || '').trim(),
      major: String(xsxx.ZYMC || '').trim(),
      grade: String(xsxx.NJDM_ID || '').trim(),
      department: String(xsxx.JGMC || xsxx.XYMC || '').trim(),
      school: '南昌交通学院',
    };

    var merged = {};
    var order = [];
    var maxPeriod = 9; // 至少 10 节（0..9）
    var maxWeek = 18;

    for (var i = 0; i < kbList.length; i++) {
      var item = kbList[i] || {};
      var dayNum = parseInt(item.xqj, 10);
      if (!(dayNum >= 1 && dayNum <= 7)) continue;
      var day = dayNum - 1;
      var periods = parseZfPeriods(item.jcs || item.jc);
      if (!periods.length) continue;

      var weeks = parseZfWeeks(item.zcd);
      if (!weeks.length) continue;

      for (var pi = 0; pi < periods.length; pi++) {
        if (periods[pi] > maxPeriod) maxPeriod = periods[pi];
      }
      var lastW = weeks[weeks.length - 1];
      if (lastW > maxWeek) maxWeek = lastW;

      var name = String(item.kcmc || '').trim();
      if (!name) continue;
      var code = String(item.kch_id || item.kch || item.jxb_id || '').trim();
      var teacher = String(item.xm || '').trim();
      var room = String(item.cdmc || '').trim();
      var credits = String(item.xf || '').trim();
      var kind = String(item.kcxz || item.khfsmc || '').trim();

      var key = [name, code, teacher, room, weeks.join(',')].join('\u0001');
      if (!merged[key]) {
        merged[key] = {
          name: name,
          code: code,
          teacher: teacher,
          room: room,
          weeks: weeks,
          slots: [],
          credits: credits,
          kind: kind,
        };
        order.push(key);
      }
      var target = merged[key];
      for (var si = 0; si < periods.length; si++) {
        var p = periods[si];
        var dup = target.slots.some(function (s) { return s.day === day && s.period === p; });
        if (!dup) target.slots.push({ day: day, period: p });
      }
    }

    var courses = order.map(function (k) { return merged[k]; });
    courses.sort(function (a, b) {
      return (a.slots[0].day - b.slots[0].day) || (a.slots[0].period - b.slots[0].period);
    });

    // 正方常见一天 10 节或 12 节
    var unitCount = maxPeriod >= 10 ? Math.max(12, maxPeriod + 1) : 10;

    return {
      ok: true,
      syncedAt: Math.floor(Date.now() / 1000),
      profile: profile,
      semester: termLabel(xnm, xqm, xsxx),
      unitCount: unitCount,
      totalWeeks: Math.max(20, maxWeek),
      courses: courses,
      grades: { summary: [], overall: null, courses: [] },
      exams: { exams: [], published: false, semesters: [] },
      plan: { total: 0, cats: [], courses: [], subs: [] },
    };
  }

  // ------------------------------------------------------------------ 业务流程

  async function fetchCaptcha() {
    try {
      if (window.Android && typeof window.Android.clearCookiesFor === 'function') {
        window.Android.clearCookiesFor('jw.ncjti.edu.cn');
      }
    } catch (e) {}

    var r1 = await jwReq('GET', JW_LOGIN_URL + '?time=' + Date.now(), '', JW_BASE + '/', {
      'Cache-Control': 'no-cache',
      'Pragma': 'no-cache',
    });
    if (!r1 || r1.status !== 200) {
      return { ok: false, error: '连不上南昌交通学院教务系统，请检查网络' };
    }
    var csrftoken = extractInput(r1.body, 'csrftoken');
    var mmsfjm = extractInput(r1.body, 'mmsfjm') || '1';

    var r2 = await jwReq('GET', JW_PUBKEY_URL + '?time=' + Date.now(), '', JW_LOGIN_URL, {
      'Accept': 'application/json, text/javascript, */*; q=0.01',
      'X-Requested-With': 'XMLHttpRequest',
    });
    if (!r2 || r2.status !== 200) {
      return { ok: false, error: '获取教务系统加密公钥失败' };
    }
    var pk;
    try { pk = JSON.parse(r2.body); } catch (e) { pk = null; }
    if (!pk || !pk.modulus || !pk.exponent) {
      return { ok: false, error: '教务系统公钥格式异常' };
    }

    var r3 = await jwReq('GET', JW_KAPTCHA_URL + '?time=' + Date.now(), '', JW_LOGIN_URL, {
      'Accept': 'image/webp,image/apng,image/*,*/*;q=0.8',
    });
    var img = (r3 && r3.status === 200 && String(r3.body || '').indexOf('data:image/') === 0)
      ? r3.body : '';

    loginCtx = {
      csrftoken: csrftoken,
      modulus: pk.modulus,
      exponent: pk.exponent,
      mmsfjm: mmsfjm,
      at: Date.now(),
    };

    return { ok: true, image: img, needCaptcha: !!img };
  }

  async function doZfLogin(username, password, captcha) {
    if (!loginCtx.modulus || (Date.now() - loginCtx.at) > 5 * 60 * 1000) {
      var cap = await fetchCaptcha();
      if (!cap.ok) throw new Error(cap.error || '无法连接教务系统');
      if (cap.needCaptcha && !captcha) {
        var eCap = new Error('请先输入验证码');
        eCap.kind = 'captcha';
        throw eCap;
      }
    }

    var encPwd = loginCtx.mmsfjm === '0'
      ? password
      : zfRsaEncrypt(password, loginCtx.modulus, loginCtx.exponent);

    var body = formEncode([
      ['csrftoken', loginCtx.csrftoken],
      ['language', 'zh_CN'],
      ['ydType', ''],
      ['yhm', username],
      ['mm', encPwd],
      ['mm', encPwd],
      ['yzm', String(captcha || '').trim()],
    ]);

    var res = await jwReq('POST', JW_LOGIN_URL + '?time=' + Date.now(), body, JW_LOGIN_URL, {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Origin': JW_ORIGIN,
    });

    if (!res || res.status === 0) {
      throw new Error((res && res.body) || '连不上教务系统');
    }

    if (looksLikeLoginPage(res)) {
      var tip = extractTips(res.body);
      var msg = tip || '登录未通过，请检查学号、密码或验证码';
      var err = new Error(msg);
      err.kind = /验证码/.test(msg) ? 'captcha' : 'auth';
      throw err;
    }

    return true;
  }

  async function fetchZfTimetable(fallbackUser) {
    var idx = await jwReq('GET', JW_KB_INDEX, '', JW_BASE + '/xtgl/index_initMenu.html');
    if (!idx || idx.status === 0) {
      throw new Error('连不上教务课表页面，请检查网络');
    }
    if (looksLikeLoginPage(idx)) {
      var e = new Error('教务系统登录已过期，请重新输入验证码同步');
      e.needCaptcha = true;
      throw e;
    }

    var term = parseSelectedTerm(idx.body);
    var postBody = formEncode([
      ['xnm', term.xnm],
      ['xqm', term.xqm],
      ['kzlx', 'ck'],
      ['xsdm', ''],
    ]);
    var hdr = {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      'Accept': 'application/json, text/javascript, */*; q=0.01',
      'Origin': JW_ORIGIN,
    };

    var r = await jwReq('POST', JW_KB_API_1, postBody, JW_KB_INDEX, hdr);
    if (!r || r.status !== 200 || looksLikeLoginPage(r)) {
      r = await jwReq('POST', JW_KB_API_2, postBody, JW_KB_INDEX, hdr);
    }
    if (!r || r.status !== 200) {
      throw new Error('拉取课表失败（HTTP ' + ((r && r.status) || 0) + '）');
    }
    if (looksLikeLoginPage(r)) {
      var e2 = new Error('教务系统登录已过期，请重新输入验证码同步');
      e2.needCaptcha = true;
      throw e2;
    }

    var data;
    try { data = JSON.parse(r.body); } catch (ex) {
      throw new Error('教务课表接口返回格式异常，请尝试用「网页登录教务」');
    }
    return parseZfTimetable(data, term.xnm, term.xqm, fallbackUser);
  }

  function loadCred() {
    try {
      var raw = window.Android && window.Android.loadCred ? String(window.Android.loadCred() || '') : '';
      if (!raw) return null;
      var o = JSON.parse(raw);
      return (o && o.u) ? o : null;
    } catch (e) { return null; }
  }

  // ------------------------------------------------------------------ 挂载到 NativeApi

  function install() {
    if (!window.NativeApi || typeof window.NativeApi.handle !== 'function') return;
    var origHandle = window.NativeApi.handle.bind(window.NativeApi);

    window.NativeApi.handle = async function (path, body) {
      body = body || {};
      var cleanPath = String(path || '').split('?')[0];

      // 1. 教务图形验证码
      if (cleanPath === '/api/jw/captcha') {
        try {
          return await fetchCaptcha();
        } catch (e) {
          return { ok: false, error: (e && e.message) || '获取验证码失败' };
        }
      }

      // 2. 教务绑定状态
      if (cleanPath === '/api/state') {
        var c = loadCred();
        var cs = '';
        try { cs = String(window.Android.credState() || ''); } catch (e) { cs = ''; }
        return { ok: true, bound: !!c, username: c ? c.u : '', credState: cs };
      }

      // 3. 教务登录并拉取课表
      if (cleanPath === '/api/login') {
        var user = String(body.username || '').trim();
        var pwd = String(body.password || '');
        var captcha = String(body.captcha || '').trim();
        var trusted = body.trusted === true || body.trusted === '1';

        if (trusted) {
          var old = loadCred() || {};
          if (!user) user = old.u || '';
          if (!pwd) pwd = old.p || '';
        }

        try {
          if (!trusted) {
            if (!user || !pwd) return { ok: false, kind: 'auth', error: '请填写学号和密码' };
            await doZfLogin(user, pwd, captcha);
          }
          var payload = await fetchZfTimetable(user);
          if (body.remember !== false && user && pwd) {
            var why = '';
            try { why = String(window.Android.saveCred(user, pwd) || ''); } catch (e) {
              why = 'fail: ' + ((e && e.message) || e);
            }
            payload.saved = why;
          } else if (trusted) {
            payload.saved = '';
          }
          return payload;
        } catch (e) {
          return {
            ok: false,
            kind: (e && e.kind) || (e && e.needCaptcha ? 'captcha' : 'net'),
            needCaptcha: !!(e && e.needCaptcha),
            error: (e && e.message) || '登录失败',
          };
        }
      }

      // 4. 课表刷新
      if (cleanPath === '/api/sync') {
        var acc = loadCred();
        if (!acc) return { ok: false, error: '还没绑定教务账号', needBind: true };
        try {
          return await fetchZfTimetable(acc.u);
        } catch (e) {
          return {
            ok: false,
            needCaptcha: !!(e && e.needCaptcha),
            kind: (e && e.needCaptcha) ? 'captcha' : 'net',
            error: (e && e.message) || '同步课表失败',
          };
        }
      }

      // 5. 内置网页登录教务兜底
      if (cleanPath === '/api/eams/web') {
        if (!(window.Android && typeof window.Android.openWebLogin === 'function')) {
          return { ok: false, error: '当前版本不支持网页登录' };
        }
        try {
          var errStr = String(window.Android.openWebLogin(JW_LOGIN_URL, '南昌交通学院教务登录') || '');
          if (errStr) return { ok: false, error: '打不开网页登录：' + errStr };
          return { ok: true };
        } catch (e) {
          return { ok: false, error: '打不开网页登录：' + ((e && e.message) || e) };
        }
      }

      // 6. 解绑教务
      if (cleanPath === '/api/unbind') {
        try { window.Android.clearCred(); } catch (e) {}
        try { window.Android.clearCookiesFor('jw.ncjti.edu.cn'); } catch (e) {}
        loginCtx = { csrftoken: '', modulus: '', exponent: '', mmsfjm: '1', at: 0 };
        return { ok: true };
      }

      // 7. 屏蔽原版属于郑州航院的后台请求（避免向 zua.edu.cn 发起无效请求）
      if (cleanPath === '/api/notice') {
        return { ok: true, at: Date.now(), cached: true, total: 0, items: [], failed: [], sources: 0 };
      }
      if (cleanPath === '/api/todo') {
        return { ok: true, items: [] };
      }
      if (cleanPath === '/api/exams') {
        return { ok: true, exams: [], published: false };
      }
      if (cleanPath === '/api/semesters') {
        return { ok: true, semesters: [] };
      }
      if (cleanPath.indexOf('/api/portal/') === 0 ||
          cleanPath.indexOf('/api/cw/') === 0 ||
          cleanPath.indexOf('/api/rooms') === 0) {
        return { ok: false, error: '当前精简版不含此模块' };
      }

      // 8. 其余接口（/api/cx/* 学习通、/api/water/* 慧生活798 等）走原版 native.js
      return origHandle(path, body);
    };

    // 暴露给单元测试和外部调用
    window.NCJTI = {
      JW_LOGIN_URL: JW_LOGIN_URL,
      zfRsaEncrypt: zfRsaEncrypt,
      parseZfWeeks: parseZfWeeks,
      parseZfPeriods: parseZfPeriods,
      parseZfTimetable: parseZfTimetable,
      fetchCaptcha: fetchCaptcha,
    };
  }

  install();
})();
