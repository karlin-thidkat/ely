/**
 * שכבת האינטגרציה ל-Cardcom. כל שאר הקוד מדבר רק עם הממשק הזה:
 *   createLowProfile(req)             → { ok, lowProfileId, url, code, message }
 *   getLowProfileResult(lowProfileId) → { ok, pending, uncertain, code, message, returnValue, amount, token,
 *                                         tokenExpiryMMYY, last4, approvalNumber, transactionId }
 *   holdWithToken(pm, amount, opId)   → { ok, uncertain, code, message, approvalNumber, transactionId }
 *   chargeAgainstHold(pm, hold, amount, opId)
 *   chargeToken(pm, amount, opId)
 *   releaseHold(hold, amount, opId)
 *   refund(chargeOp, amount, opId)
 *
 * ⚠️ חשוב: שמות השדות ונקודות הקצה של Cardcom API v11 מבוססים על התיעוד הציבורי ומסומנים
 *    "VERIFY". לפני מעבר ל-Sandbox/ייצור חובה לקבל מ-Cardcom אישור טכני בכתב לתרחיש המלא:
 *    J5 בתפיסה, Token, חיוב מתוך J5 לפי מספר אישור, חיוב נוסף מעבר למסגרת, שחרור יתרה וזיכוי
 *    (ראו docs/CARDCOM.md).
 */
function Gateway() {
  var m = Config.cardcomMode();
  if (m === 'off') throw new AppError('CONFIG', 'סליקת אשראי אינה פעילה באתר (CARDCOM_MODE=off). יש להגדיר קישור לדף התשלום בנדרים פלוס.');
  return m === 'mock' ? MockGateway : CardcomGateway;
}

var CardcomGateway = (function () {
  function base() { return Config.get('CARDCOM_API_BASE', 'https://secure.cardcom.solutions/api/v11'); }
  function creds() {
    return { TerminalNumber: Number(Config.require('CARDCOM_TERMINAL')), ApiName: Config.require('CARDCOM_API_NAME') };
  }
  /** POST JSON. שגיאת תקשורת/5xx → uncertain (לא ידוע אם בוצע). */
  function post(path, body) {
    try {
      var resp = UrlFetchApp.fetch(base() + path, {
        method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true
      });
      var code = resp.getResponseCode();
      var json = null;
      try { json = JSON.parse(resp.getContentText()); } catch (e) { json = null; }
      if (code >= 500 || !json) return { transportError: true, message: 'HTTP ' + code };
      return { json: json, httpCode: code };
    } catch (e) {
      Util.rethrowControl(e);
      return { transportError: true, message: String(e).slice(0, 200) };
    }
  }
  function txnResult(res) {
    if (res.transportError) return { ok: false, uncertain: true, message: res.message };
    var j = res.json;
    var rc = Number(j.ResponseCode);
    return {
      ok: rc === 0, uncertain: false, code: rc, message: j.Description || '',
      transactionId: String(j.TranzactionId || j.TransactionId || ''),          // VERIFY: Cardcom משתמשת באיות "Tranzaction"
      approvalNumber: String(j.ApprovalNumber || (j.TranzactionInfo && j.TranzactionInfo.ApprovalNumber) || '')
    };
  }

  function createLowProfile(req) {
    var body = Object.assign(creds(), {
      // VERIFY: CreateTokenOnly + JValidateType=5 → בדיקת J5 (תפיסת מסגרת) ויצירת Token ללא חיוב.
      //         בעדכון אמצעי תשלום: JValidateType=2 (בדיקת תקינות בלבד).
      Operation: 'CreateTokenOnly',
      ReturnValue: req.opId,
      Amount: req.amount,
      SuccessRedirectUrl: req.successUrl,
      FailedRedirectUrl: req.failedUrl,
      WebHookUrl: req.webhookUrl,
      ProductName: req.description,
      Language: 'he',
      ISOCoinId: 1,
      UIDefinition: { CardOwnerNameValue: req.customer.name || '', CardOwnerEmailValue: req.customer.email || '' },
      AdvancedDefinition: { JValidateType: req.kind === 'TOKEN_UPDATE' ? 2 : 5 }
    });
    var res = post('/LowProfile/Create', body);
    if (res.transportError) return { ok: false, message: res.message };
    var j = res.json;
    if (Number(j.ResponseCode) !== 0 || !j.Url) return { ok: false, code: j.ResponseCode, message: j.Description || 'שגיאה' };
    return { ok: true, lowProfileId: String(j.LowProfileId), url: String(j.Url) };
  }

  function getLowProfileResult(lowProfileId) {
    var res = post('/LowProfile/GetLpResult', Object.assign(creds(), { LowProfileId: lowProfileId }));
    if (res.transportError) return { ok: false, uncertain: true, message: res.message };
    var j = res.json;
    var rc = Number(j.ResponseCode);
    var ti = j.TokenInfo || {};
    var tr = j.TranzactionInfo || {};
    if (rc !== 0) return { ok: false, code: rc, message: j.Description || 'העסקה לא אושרה' };
    if (!ti.Token) return { ok: false, pending: true, code: rc, message: 'ממתין להשלמת התשלום' };
    var mm = ('0' + (ti.CardMonth || '')).slice(-2);
    var yy = String(ti.CardYear || '').slice(-2);
    return {
      ok: true, code: rc, message: j.Description || '',
      returnValue: String(j.ReturnValue || ''),
      amount: Number(tr.Amount != null ? tr.Amount : j.Amount),     // VERIFY: מיקום סכום ה-J5 בתשובה
      token: String(ti.Token),
      tokenExpiryMMYY: mm + yy,
      last4: String(tr.Last4CardDigits || tr.Last4CardDigitsString || '').slice(-4),
      approvalNumber: String(ti.TokenApprovalNumber || tr.ApprovalNumber || ''),   // VERIFY: מספר אישור ה-J5
      transactionId: String(j.TranzactionId || tr.TranzactionId || '')
    };
  }

  function tokenTxn(pm, amount, opId, advanced) {
    return Object.assign(creds(), {
      Amount: amount,
      Token: pm.token,
      CardExpirationMMYY: pm.tokenExpiryMMYY,
      ExternalUniqTranId: opId,                 // VERIFY: מניעת כפילות בצד Cardcom
      ExternalUniqUniqTranIdResponse: true,     // VERIFY: בכפילות – החזרת העסקה המקורית
      ISOCoinId: 1,
      Advanced: advanced || {}
    });
  }

  function holdWithToken(pm, amount, opId) {
    // VERIFY: תפיסת מסגרת (J5) נוספת באמצעות Token ללא נוכחות הכרטיס – דורש אישור Cardcom
    return txnResult(post('/Transactions/Transaction', tokenTxn(pm, amount, opId, { JParameter: 5 })));
  }
  function chargeAgainstHold(pm, hold, amount, opId) {
    // VERIFY: חיוב מתוך J5 לפי מספר האישור שהתקבל בתפיסה
    return txnResult(post('/Transactions/Transaction', tokenTxn(pm, amount, opId, { ApprovalNumber: hold.approvalNumber })));
  }
  function chargeToken(pm, amount, opId) {
    return txnResult(post('/Transactions/Transaction', tokenTxn(pm, amount, opId, {})));
  }
  function releaseHold(hold, amount, opId) {
    // VERIFY: לפי המידע הזמין, J5 שלא נוצל פג אוטומטית אצל חברת האשראי ואין קריאת API לשחרור חלקי.
    // עד קבלת הנחיה מ-Cardcom – רישום בלבד. אם Cardcom תספק נקודת קצה לביטול J5, יש לממש כאן.
    return { ok: true, code: 0, message: 'סומן לשחרור (J5 פג אוטומטית – לאימות מול Cardcom)' };
  }
  function refund(chargeOp, amount, opId) {
    var body = {
      ApiName: Config.require('CARDCOM_API_NAME'),
      ApiPassword: Config.require('CARDCOM_API_PASSWORD'),
      TransactionId: Number(chargeOp.transactionId),
      PartialSum: amount
    };
    return txnResult(post('/Transactions/RefundByTransactionId', body));   // VERIFY
  }

  return {
    createLowProfile: createLowProfile, getLowProfileResult: getLowProfileResult, holdWithToken: holdWithToken,
    chargeAgainstHold: chargeAgainstHold, chargeToken: chargeToken, releaseHold: releaseHold, refund: refund
  };
})();

/**
 * סימולטור Cardcom לפיתוח ובדיקות (CARDCOM_MODE=mock בלבד; חסום בסביבת ייצור).
 * כרטיסי בדיקה:
 *   4580000000000000 – מאושר
 *   4000000000000002 – מאושר בתפיסה, אך כל חיוב/תפיסה עתידיים ב-Token נדחים (לבדיקת כישלון חיוב)
 *   4000000000000069 – נדחה כבר בדף התשלום
 */
var MockGateway = (function () {
  var DECLINE_LATER = '4000000000000002';
  var DECLINE_NOW = '4000000000000069';

  function guard() { Util.assert(Config.cardcomMode() === 'mock', 'FORBIDDEN', 'סימולטור תשלום זמין רק בסביבת פיתוח'); }

  function createLowProfile(req) {
    guard();
    var row = Db.insert('MockCardcom', {
      kind: 'LP', opKey: req.opId, amount: req.amount, status: 'CREATED', successUrl: req.successUrl,
      failedUrl: req.failedUrl, jType: req.kind === 'TOKEN_UPDATE' ? '2' : '5'
    });
    return { ok: true, lowProfileId: row.id, url: Config.appLink('mockpay', { lp: row.id }) };
  }
  function getLowProfileResult(lp) {
    guard();
    var row = Db.get('MockCardcom', lp);
    if (!row) return { ok: false, code: 404, message: 'not found' };
    if (row.status === 'CREATED') return { ok: false, pending: true, message: 'ממתין' };
    if (row.status === 'DECLINED') return { ok: false, code: 5, message: 'כרטיס נדחה (סימולציה)' };
    return {
      ok: true, code: 0, message: 'אושר (סימולציה)', returnValue: row.opKey, amount: row.amount, token: row.token,
      tokenExpiryMMYY: '1230', last4: row.last4, approvalNumber: row.approvalNumber, transactionId: row.transactionId
    };
  }
  /** השלמת דף התשלום המדומה. */
  function complete(lp, card) {
    guard();
    var row = Db.getOrThrow('MockCardcom', lp);
    if (row.status === 'CREATED') {
      card = String(card || '').replace(/\D/g, '');
      var declined = card === DECLINE_NOW || card.length < 12;
      Db.update('MockCardcom', row.id, {
        status: declined ? 'DECLINED' : 'APPROVED',
        token: declined ? '' : 'mtok_' + Util.uuid().slice(0, 12) + (card === DECLINE_LATER ? '_F' : ''),
        last4: card.slice(-4), approvalNumber: declined ? '' : Util.randomDigits(7), transactionId: declined ? '' : Util.randomDigits(9)
      });
    }
    row = Db.get('MockCardcom', lp);
    return { approved: row.status === 'APPROVED', redirectUrl: row.status === 'APPROVED' ? row.successUrl : row.failedUrl };
  }
  function txn(pm, amount, opId, kind) {
    guard();
    var existing = Db.first('MockCardcom', function (r) { return r.kind === 'TXN' && r.opKey === opId; });
    if (existing) return { ok: existing.status === 'APPROVED', code: existing.status === 'APPROVED' ? 0 : 4, message: 'duplicate-original', transactionId: existing.transactionId, approvalNumber: existing.approvalNumber };
    var fail = /_F$/.test(pm.token || '');
    var row = Db.insert('MockCardcom', {
      kind: 'TXN', opKey: opId, amount: amount, status: fail ? 'DECLINED' : 'APPROVED', token: pm.token, jType: kind,
      approvalNumber: fail ? '' : Util.randomDigits(7), transactionId: fail ? '' : Util.randomDigits(9)
    });
    return { ok: !fail, code: fail ? 4 : 0, message: fail ? 'סירוב – כרטיס מוגבל (סימולציה)' : 'אושר (סימולציה)', transactionId: row.transactionId, approvalNumber: row.approvalNumber };
  }
  return {
    createLowProfile: createLowProfile, getLowProfileResult: getLowProfileResult, complete: complete,
    holdWithToken: function (pm, amount, opId) { return txn(pm, amount, opId, 'J5'); },
    chargeAgainstHold: function (pm, hold, amount, opId) { return txn(pm, amount, opId, 'CHARGE_J5'); },
    chargeToken: function (pm, amount, opId) { return txn(pm, amount, opId, 'CHARGE'); },
    releaseHold: function () { guard(); return { ok: true, code: 0, message: 'שוחרר (סימולציה)' }; },
    refund: function (op, amount, opId) { return txn({ token: 'refund' }, amount, opId, 'REFUND'); },
    info: function (lp) {
      guard();
      var row = Db.getOrThrow('MockCardcom', lp);
      return { id: row.id, amount: row.amount, status: row.status, jType: row.jType };
    }
  };
})();
