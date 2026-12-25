/**
 * תבניות דוא"ל (RTL) ושליחת ההודעות העסקיות.
 */
var Templates = (function () {
  var e = function (s) { return Util.escapeHtml(s); };

  function layout(title, body) {
    var biz = Settings.get('businessName') || APP.NAME;
    return '<div dir="rtl" style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#1f2933;max-width:620px;margin:auto">' +
      '<div style="background:#7a2e0e;color:#fff;padding:14px 18px;border-radius:8px 8px 0 0;font-size:18px;font-weight:bold">' + e(biz) + '</div>' +
      '<div style="border:1px solid #e5e7eb;border-top:none;padding:18px;border-radius:0 0 8px 8px">' +
      '<h2 style="margin:0 0 12px;font-size:18px">' + e(title) + '</h2>' + body + waLine() +
      '<p style="color:#6b7280;font-size:12px;margin-top:24px">הודעה זו נשלחה אוטומטית ממערכת ההזמנות.</p>' +
      '</div></div>';
  }
  /** עיצוב מייל פתיחת המכירה: כותרת חומה כמו באתר, לוח מועדים וכפתור רחב. טבלאות – בשביל Outlook. */
  function openLayout(sale, body) {
    return '<div dir="rtl" style="background:#f8f3ec;padding:18px 8px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#23160e">' +
      '<table role="presentation" dir="rtl" align="center" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#ffffff;border-collapse:collapse">' +
      '<tr><td align="center" style="background:#3b1d0d;padding:26px 18px 24px;border-bottom:4px solid #b8743c;text-align:center">' +
      '<div style="color:#e8c189;font-size:15px">' + e(Settings.get('businessName') || APP.NAME) + '</div>' +
      '<div style="color:#ffffff;font-size:28px;line-height:1.3;font-weight:bold;font-family:Georgia,\'Times New Roman\',serif;margin-top:4px">' + e(sale.name) + '</div>' +
      '<div style="color:#f2e6d6;font-size:16px;margin-top:4px">פתוחה להזמנות</div></td></tr>' +
      '<tr><td dir="rtl" style="padding:22px 20px;text-align:right">' + body + waLine() +
      '<p style="color:#7d6a5b;font-size:12px;margin:20px 0 0">הודעה זו נשלחה אוטומטית ממערכת ההזמנות.</p></td></tr></table></div>';
  }
  function openRow(label, value, small, last) {
    return '<tr><td style="padding:12px 16px;text-align:right' + (last ? '' : ';border-bottom:1px solid #e7d4bb') + '"><div style="color:#7d6a5b;font-size:14px">' + label + '</div>' +
      '<div style="font-size:18px;font-weight:bold;color:#55290f">' + e(value) + '</div>' + (small ? '<div style="color:#7d6a5b;font-size:13px">' + small + '</div>' : '') + '</td></tr>';
  }
  function openButton(href) {
    return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 0"><tr><td align="center" style="background:#6e3618;border-radius:8px">' +
      '<a href="' + e(href) + '" style="display:block;padding:14px 18px;color:#ffffff;font-size:18px;font-weight:bold;text-decoration:none">להזמנה באתר</a></td></tr></table>';
  }
  /** «שאלות? כתבו לנו בוואטסאפ» בתחתית כל מייל, אם הוגדר מספר. */
  function waLine() {
    var n = Settings.get('whatsappNumber');
    return n ? '<p style="margin-top:20px">שאלות? <a href="https://wa.me/972' + e(String(n).slice(1)) + '">כתבו לנו בוואטסאפ</a></p>' : '';
  }
  function button(href, text) {
    return '<p><a href="' + e(href) + '" style="display:inline-block;background:#b45309;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:bold">' + e(text) + '</a></p>';
  }
  /**
   * כפתור תשלום במייל: תמיד לדף התשלום באתר (Payments.liveUrl), ולא ישר לנדרים. קישור ישיר ממשיך לעבוד גם אחרי ששולם,
   * ומאפשר לשלם פעמיים; הדף באתר מציג את היתרה הנוכחית, או שאין מה לשלם. את מספר התשלומים בוחרים שם.
   */
  function payButton(order, text) {
    var href = order ? Payments.liveUrl(order) : '';
    if (!href) return '';
    var more = Payments.installmentLinks(Payments.payUrl(order));
    return button(href, text) + (more.length ? '<p style="font-size:14px;margin:4px 0 12px">אפשר גם לחלק עד ' + more[more.length - 1].n + ' תשלומים. בוחרים בדף התשלום.</p>' : '');
  }
  function link(page, params) { return Config.appLink(page, params); }
  /** «החלוקה בתחנה X: מועד» – לפי התחנה של ההזמנה. */
  function distLine(sale, order) {
    var ss = order && order.stationId ? Db.get('SaleStations', order.stationId) : null;
    var at = Sales.stationDistributionAt(sale, ss);
    return at ? '<p>החלוקה' + (ss ? ' בתחנה ' + e(ss.name) : '') + ': <b>' + e(Time.fmtLong(at)) + '</b>.</p>' : '';
  }
  /** באישור הזמנה: התחנה שנבחרה, ושאפשר לשנות אותה עד סגירת המכירה. */
  function stationLine(sale, order) {
    var ss = order && order.stationId ? Db.get('SaleStations', order.stationId) : null;
    if (!ss) return '';
    return '<p>תחנת החלוקה שבחרת: <b>' + e(ss.name) + '</b>.<br>ניתן לשנות תחנה עד מועד סגירת המכירה (' + e(Time.fmtLong(sale.closeAt)) + ').' +
      (StationMin.minOf(ss) ? '<br>בתחנה זו נדרש מינימום של ' + StationMin.minOf(ss) + ' קרטונים מכל המזמינים יחד. אם לא יושלם – ההזמנות בתחנה עלולות להתבטל.' : '') + '</p>';
  }
  /** שורות הקרטונים לסיכום חיוב/תשלום; יחידות במחיר קבוע מקובצות לשורה אחת לכל מוצר. */
  function cartonRows(cartons) {
    var units = {}, order = [], html = '';
    cartons.forEach(function (x) {
      if (x.unit) {
        if (!units[x.saleProductId]) { units[x.saleProductId] = { name: x.productName, label: x.cartonTypeName, qty: 0, amt: 0, price: x.unitPrice }; order.push(x.saleProductId); }
        units[x.saleProductId].qty++; units[x.saleProductId].amt = Util.money(units[x.saleProductId].amt + (x.finalAmount || 0));
        return;
      }
      html += '<tr><td style="padding:3px 8px">' + e(x.productName) + ' #' + x.seq + '</td><td style="padding:3px 8px">' +
        x.finalWeightKg + ' ק"ג</td><td style="padding:3px 8px">' + Util.fmtMoney(x.finalAmount) + '</td></tr>';
    });
    order.forEach(function (k) {
      var u = units[k];
      html += '<tr><td style="padding:3px 8px">' + e(u.name) + (u.label && u.label !== 'יחידה' ? ' (' + e(u.label) + ')' : '') + ' × ' + u.qty + '</td><td style="padding:3px 8px">' +
        Util.fmtMoney(u.price) + ' ליחידה</td><td style="padding:3px 8px">' + Util.fmtMoney(u.amt) + '</td></tr>';
    });
    return html;
  }
  function linesTable(calc) {
    if (!calc || !calc.lines.length) return '';
    var rows = calc.lines.map(function (l) {
      return '<tr><td style="padding:4px 8px;border-bottom:1px solid #eee">' + e(l.name) + '</td>' +
        '<td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:center">' + l.qty + '</td>' +
        '<td style="padding:4px 8px;border-bottom:1px solid #eee">' + (l.unit ? Util.fmtMoney(l.unitPrice) + ' ליחידה' : Util.fmtMoney(l.pricePerKg) + ' לק"ג') + '</td>' +
        '<td style="padding:4px 8px;border-bottom:1px solid #eee">' + Util.fmtMoney(l.estAmount) + '</td></tr>';
    }).join('');
    return '<table style="border-collapse:collapse;width:100%;margin:10px 0"><tr style="background:#f3f4f6">' +
      '<th style="padding:4px 8px;text-align:right">מוצר</th><th style="padding:4px 8px">כמות</th>' +
      '<th style="padding:4px 8px;text-align:right">מחיר</th><th style="padding:4px 8px;text-align:right">סכום משוער</th></tr>' +
      rows + '</table>' +
      (calc.fee ? '<div>דמי הזמנה: ' + Util.fmtMoney(calc.fee) + '</div>' : '') +
      '<div><b>סכום משוער: ' + Util.fmtMoney(calc.estTotal) + '</b></div>' +
      '<div style="color:#6b7280;font-size:13px">הסכום הסופי ייקבע לפי המשקל בפועל של כל קרטון.</div>';
  }

  /** יתרות פתוחות של הלקוח מהזמנות במכירות אחרות (כל אחת עם קישור תשלום משלה), וחוב בחשבון שעוד לא נוסף להזמנה. */
  function otherDebtsBlock(customerId, exceptSaleId) {
    var debts = Payments.openDebts(customerId, exceptSaleId).map(Payments.debtView);
    var bal = Payments.creditBalance(customerId);
    if (!debts.length && !(bal < 0)) return '';
    return '<div style="background:#fef2f2;border:1px solid #fca5a5;border-radius:8px;padding:12px;margin:12px 0">' +
      '<p style="margin:0 0 6px"><b>יתרות פתוחות נוספות</b></p>' +
      debts.map(function (d) {
        return '<p style="margin:4px 0">' + e(d.saleName || 'מכירה קודמת') + ' (הזמנה ' + e(d.orderRef) + '): <b>' + Util.fmtMoney(d.due) + '</b>' +
          (d.payUrl ? ' – <a href="' + e(Payments.liveUrl(Db.get('Orders', d.orderId))) + '">לתשלום היתרה</a>' : '') + '</p>';
      }).join('') +
      (bal < 0 ? '<p style="margin:4px 0">יתרת חוב בחשבון: <b>' + Util.fmtMoney(-bal) + '</b> – תתווסף לתשלום בהזמנה הבאה.</p>' : '') +
      '</div>';
  }

  /** גבייה מראש: הנוסח שאושר + הסכום לתשלום וכפתור לתשלום. */
  function prepayBlock(order, calc, due) {
    var applied = order.creditApplied || 0;
    return '<div style="background:#fff7ed;border:1px solid #fdba74;border-radius:8px;padding:12px;margin:12px 0">' +
      '<p style="margin:0 0 6px"><b>לתשומת לבכם – אופן התשלום במכירה זו</b></p>' +
      '<p style="margin:0">בשלב זה התשלום נגבה מיד עם אישור ההזמנה, לפי המשקל המרבי של כל קרטון. ' +
      'לאחר קבלת הקרטונים יש להזין באזור האישי את המשקל בפועל, והסכום הסופי יחושב לפיו:</p>' +
      '<ul style="margin:6px 0;padding-right:20px">' +
      '<li><b>משקל נמוך מהמרבי</b> – ההפרש יירשם לזכותכם ויקוזז אוטומטית מההזמנה הבאה.</li>' +
      '<li><b>לא הוזן משקל עד המועד שנקבע</b> – ההזמנה תיסגר לפי המשקל המרבי.</li>' +
      '<li><b>משקל גבוה מהמרבי</b> (למשל 15.5 ק"ג כשהמרבי 15 ק"ג – חצי קילו יותר) – יישלח אליכם קישור לתשלום ההפרש, ואפשר לשלם אותו מיד, בלי להמתין למכירה הבאה.</li>' +
      '<li><b>נותרה יתרה שלא שולמה</b> – היא תתווסף לתשלום בהזמנה הבאה.</li></ul>' +
      '<p style="margin:0">יתרת הזיכוי או החוב שלכם מוצגת תמיד באזור האישי. ' +
      'אנו פועלים לכך שבמכירות הבאות יישמרו פרטי האשראי, והחיוב יתבצע רק לאחר הזנת המשקל בפועל. תודה על הסבלנות וההבנה.</p></div>' +
      '<p>סכום לפי משקל מרבי: <b>' + Util.fmtMoney(calc.maxTotal) + '</b>' +
      (applied > 0 ? '<br>זיכוי מהזמנה קודמת: <b>−' + Util.fmtMoney(applied) + '</b>' : '') +
      (applied < 0 ? '<br>יתרה לתשלום ממכירה קודמת: <b>+' + Util.fmtMoney(-applied) + '</b>' : '') +
      (due > 0 ? '<br><b>לתשלום עכשיו: ' + Util.fmtMoney(due) + '</b>' : '<br><b>לא נדרש תשלום נוסף.</b>') + '</p>' +
      (due > 0 && Unpaid.hasDeadline(order) && Unpaid.isUnpaid(order) ? '<p><b>יש לשלם עד ' + e(Time.fmtLong(Unpaid.deadlineOf(order, Sales.get(order.saleId)))) + '.</b> הזמנה שלא תשולם עד מועד זה תבוטל.</p>' : '') +
      (due > 0 ? '<p>התשלום מתבצע בדף המאובטח של נדרים פלוס. הסכום כבר ממולא.</p>' + payButton(order, 'לתשלום מאובטח') : '');
  }

  return {
    link: link,
    creditEarned: function (c, sale, order, paid, credit, balance) {
      return {
        subject: 'המשקל עודכן – ' + Util.fmtMoney(credit) + ' לזכותך – ' + sale.name,
        html: layout('המשקל של ההזמנה שלך עודכן',
          '<p>שלום ' + e(c.name) + ',</p><p>המשקל של ההזמנה שלך עודכן.</p>' +
          '<p>שילמת: <b>' + Util.fmtMoney(paid) + '</b> · המחיר לפי המשקל בפועל: <b>' + Util.fmtMoney(order.finalAmount) + '</b></p>' +
          '<p style="font-size:17px"><b>' + Util.fmtMoney(credit) + ' נשמרו לזכותך</b> וינוכו אוטומטית מההזמנה הבאה.</p>' +
          (balance > credit + 0.009 ? '<p>יתרת הזיכוי הכוללת שלך: <b>' + Util.fmtMoney(balance) + '</b></p>' : '') +
          button(link('home', {}), 'לאזור האישי'))
      };
    },
    /**
     * תיקון להודעת זיכוי שנשלחה בטעות (התשלום נרשם פעמיים: סימון ידני + ייבוא).
     * x: { paid, finalAmount, credit, balance, weightBasis: ENTERED | MAX | MIXED, wrongAt }
     */
    creditCorrection: function (c, sale, x) {
      var basis = x.weightBasis === 'MAX' ? 'לפי המשקל המרבי (המשקל לא עודכן עד נעילת ההזמנה)'
        : x.weightBasis === 'MIXED' ? 'לפי המשקל שעדכנת, ולקרטונים שלא עודכנו – לפי המשקל המרבי'
          : 'לפי המשקל שעדכנת';
      return {
        subject: 'תיקון: לא נגבה ממך תשלום כפול – ' + sale.name,
        html: layout('תיקון להודעה הקודמת על הזיכוי',
          '<p>שלום ' + e(c.name) + ',</p>' +
          '<p>בהודעה ששלחנו לך' + (x.wrongAt ? ' ב-' + e(Time.fmt(x.wrongAt)) : '') + ' על הזמנתך במכירה "' + e(sale.name) + '" נראה כאילו שילמת פעמיים, ולכן נכתב שם זיכוי גבוה מהנכון.</p>' +
          '<p><b>זו הייתה טעות ברישום אצלנו: התשלום נגבה ממך פעם אחת בלבד.</b> לא נגבה ממך שום סכום נוסף.</p>' +
          '<p>שילמת: <b>' + Util.fmtMoney(x.paid) + '</b> · המחיר ' + basis + ': <b>' + Util.fmtMoney(x.finalAmount) + '</b></p>' +
          (x.credit > 0
            ? '<p style="font-size:17px"><b>הזיכוי הנכון שלך: ' + Util.fmtMoney(x.credit) + '</b>, והוא ינוכה אוטומטית מההזמנה הבאה.</p>'
            : '<p style="font-size:17px"><b>לא נשאר זיכוי מההזמנה הזו</b> – שילמת בדיוק לפי המחיר.</p>') +
          (x.balance > x.credit + 0.009 ? '<p>יתרת הזיכוי הכוללת שלך: <b>' + Util.fmtMoney(x.balance) + '</b></p>' : '') +
          '<p>אנחנו מתנצלים על הבלבול.</p>' +
          button(link('home', {}), 'לאזור האישי'))
      };
    },
    orderConfirmed: function (c, sale, calc, isUpdate, order) {
      var prepay = Payments.prepayMode() && order && !Payments.noPrepay(order);
      var due = prepay ? Payments.dueOf(order) : 0;
      return {
        subject: (isUpdate ? 'עדכון הזמנה – ' : 'אישור הזמנה – ') + sale.name,
        html: layout(isUpdate ? 'ההזמנה שלך עודכנה' : 'ההזמנה שלך אושרה',
          '<p>שלום ' + e(c.name) + ',</p><p>' + (isUpdate ? 'השינויים בהזמנה נשמרו.' : 'הזמנתך במכירה "' + e(sale.name) + '" אושרה.') + '</p>' +
          linesTable(calc) +
          (Cards.isCard(sale) ? '<p>סכום משוער: <b>' + Util.fmtMoney(calc.estTotal) + '</b>. <b>עדיין לא חויבת.</b> אחרי השקילה נשלח לך את המשקלים לאישור, ורק אחר כך ' +
              (Cards.saved(c.id) ? 'יחויב הכרטיס השמור, בסכום המדויק.' : 'יישלח קישור לתשלום הסכום המדויק.') + '</p>'
            : prepay ? prepayBlock(order, calc, due)
            : Payments.linkMode()
            ? '<p>סכום משוער: <b>' + Util.fmtMoney(calc.estTotal) + '</b>. <b>התשלום ייגבה לאחר עדכון המשקלים</b>, לפי המשקל בפועל – לאחר העדכון יישלח אליך קישור לתשלום מאובטח.</p>'
            : '<p>מסגרת אשראי שנתפסה (לפי המשקל המרבי לכל קרטון): <b>' + Util.fmtMoney(calc.maxTotal) + '</b></p>') +
          '<p>ניתן לערוך או לבטל את ההזמנה עד ' + e(Time.fmtLong(sale.closeAt)) + '.</p>' +
          stationLine(sale, order) +
          distLine(sale, order) +
          button(link('sale', { sale: sale.id }), 'לאזור האישי'))
      };
    },
    /** station – { name, min }: ההזמנה בוטלה כי התחנה לא הגיעה למינימום הקרטונים. */
    orderCancelled: function (c, sale, credited, unpaidDeadline, station) {
      if (station) {
        return {
          subject: 'ההזמנה בוטלה – אין חלוקה בתחנה ' + station.name + ' – ' + sale.name,
          html: layout('ההזמנה בוטלה', '<p>שלום ' + e(c.name) + ',</p><p>בתחנה <b>' + e(station.name) + '</b> לא הושלם המינימום של ' + station.min +
            ' קרטונים, ולכן לא תתקיים בה חלוקה במכירה "' + e(sale.name) + '", וההזמנה שלך בוטלה.</p>' +
            (credited > 0 ? '<p><b>' + Util.fmtMoney(credited) + ' נשמרו לזכותך</b> וינוכו אוטומטית מההזמנה הבאה. להחזר כספי במקום זיכוי – אפשר להשיב למייל זה.</p>' :
              Payments.linkMode() ? '<p>אם כבר שילמת והתשלום עוד לא נקלט אצלנו – הסכום יירשם לזכותך כשייקלט.</p>' : '') +
            (Sales.phase(sale) === 'open' ? '<p><b>אפשר להזמין שוב בתחנה אחרת</b> עד ' + e(Time.fmtLong(sale.closeAt)) + '. אם התחנה קבועה בפרטים האישיים שלך, יש להחליף אותה קודם ב«הפרופיל שלי».</p>' +
              button(link('sale', { sale: sale.id }), 'להזמנה בתחנה אחרת') : '') +
            '<p>מתנצלים על אי הנוחות.</p>')
        };
      }
      return {
        subject: 'ביטול הזמנה – ' + sale.name,
        html: layout('ההזמנה בוטלה', '<p>שלום ' + e(c.name) + ',</p><p>הזמנתך במכירה "' + e(sale.name) +
          '" בוטלה' + (unpaidDeadline ? ', כי לא התקבל עליה תשלום עד ' + e(Time.fmtLong(unpaidDeadline)) + '.' : Payments.linkMode() ? '.' : ' ותפיסת המסגרת בכרטיס האשראי שוחררה.') + '</p>' +
          (unpaidDeadline && Sales.phase(sale) === 'open' ? '<p>המכירה עדיין פתוחה – אפשר להזמין שוב ולשלם מיד באזור האישי.</p>' + button(link('sale', { sale: sale.id }), 'לאזור האישי') : '') +
          (unpaidDeadline ? '<p>אם כבר שילמת – אנא השב/י למייל זה ונבדוק.</p>' : '') +
          (credited > 0 ? '<p><b>' + Util.fmtMoney(credited) + ' נשמרו לזכותך</b> וינוכו אוטומטית מההזמנה הבאה.</p>' : ''))
      };
    },
    priceChange: function (c, sale, calc) {
      return {
        subject: 'עדכון מחירים – ' + sale.name,
        html: layout('עודכנו מחירים במכירה',
          '<p>שלום ' + e(c.name) + ',</p><p>עודכנו מחירים של מוצרים במכירה "' + e(sale.name) + '". להלן ההזמנה שלך לפי המחירים המעודכנים:</p>' +
          linesTable(calc) +
          '<p><b>ההזמנה הקיימת שלך נשארת פעילה.</b> מי שמעוניין לשנות או לבטל את ההזמנה מתבקש להיכנס לאזור האישי עד ' +
          e(Time.fmtLong(sale.closeAt)) + '.</p>' + button(link('sale', { sale: sale.id }), 'לאזור האישי'))
      };
    },
    /** פתיחת מכירה: מועדים, קישור להזמנה, ויתרת הזיכוי או החוב של הלקוח. debts – הזמנות קודמות שנותרה בהן יתרה לתשלום. */
    saleOpened: function (c, sale, balance, debts, distAt, stationName, images) {
      distAt = distAt || sale.distributionAt;
      var href = link('sale', { sale: sale.id });
      var box = function (bg, border, inner) { return '<div style="background:' + bg + ';border:1px solid ' + border + ';border-radius:8px;padding:12px;margin:12px 0">' + inner + '</div>'; };
      var card = Cards.isCard(sale), money = card ? box('#fbf7f1', '#e7d4bb', '<b>התשלום במכירה הזו: רק אחרי השקילה.</b> בהזמנה שומרים כרטיס אשראי, בלי חיוב. אחרי השקילה נשלח את המשקלים לאישור, ורק אז יחויב הכרטיס, בסכום המדויק.') : '';
      if (balance > 0) {
        money += box('#ecfdf5', '#6ee7b7', '<b>יש לזכותך ' + Util.fmtMoney(balance) + '.</b> הזיכוי יקוזז אוטומטית מהתשלום בהזמנה במכירה זו.');
      } else if (balance < 0) {
        money += box('#fef2f2', '#fca5a5', '<b>יתרה לתשלום ממכירה קודמת: ' + Util.fmtMoney(-balance) + '.</b>' + (card ? '' : ' היא תתווסף לתשלום בהזמנה במכירה זו.'));
      }
      (debts || []).forEach(function (d) {
        money += box('#fef2f2', '#fca5a5', '<b>יתרה לתשלום מהמכירה "' + e(d.saleName) + '": ' + Util.fmtMoney(d.due) + '</b> (הזמנה ' + e(d.orderRef) + ').<br>' +
          'אפשר לשלם אותה עכשיו בקישור.' + (card ? '' : ' אם לא תשולם – היא תתווסף לתשלום בהזמנה במכירה זו.') +
          (d.payUrl ? payButton(Db.get('Orders', d.orderId), 'לתשלום היתרה עכשיו') : ''));
      });
      return {
        subject: 'המכירה נפתחה – ' + sale.name,
        html: openLayout(sale,
          '<p style="margin:0 0 6px;font-size:17px"><b>שלום ' + e(c.name) + ',</b></p><p style="margin:0 0 18px">המכירה נפתחה, ואפשר להזמין כבר עכשיו.</p>' +
          '<table role="presentation" dir="rtl" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#fbf7f1;border:1px solid #e7d4bb">' +
          openRow('הזמנות עד', Time.fmtLong(sale.closeAt), 'עד אז אפשר גם לשנות או לבטל', !distAt) +
          (distAt ? openRow('החלוקה' + (stationName ? ' בתחנה ' + e(stationName) : ''), Time.fmtLong(distAt), '', true) : '') + '</table>' +
          openButton(href) + money +
          (images || []).map(function (src) {
            return '<a href="' + e(href) + '" style="display:block;margin:18px 0 0"><img src="' + e(src) + '" width="560" alt="' + e('המודעה של ' + sale.name) + '" style="display:block;width:100%;max-width:560px;height:auto;margin:0 auto;border:1px solid #e7d4bb"></a>';
          }).join('') + (images && images.length ? openButton(href) : ''))
      };
    },
    draftReminder: function (c, sale) {
      return {
        subject: 'תזכורת: הסל שלך עדיין לא אושר – ' + sale.name,
        html: layout('הסל שלך ממתין לאישור',
          '<p>שלום ' + e(c.name) + ',</p><p>שמרת סל במכירה "' + e(sale.name) + '" אך הוא עדיין <b>לא אושר</b>. ' +
          'טיוטה אינה הזמנה ולא תטופל או תחויב.</p><p>המכירה תיסגר ב-' + e(Time.fmtLong(sale.closeAt)) + '.</p>' +
          button(link('sale', { sale: sale.id }), 'להשלמת ההזמנה'))
      };
    },
    closingReminder: function (c, sale, hasConfirmed) {
      return {
        subject: 'המכירה נסגרת בקרוב – ' + sale.name,
        html: layout('המכירה נסגרת בקרוב',
          '<p>שלום ' + e(c.name) + ',</p><p>המכירה "' + e(sale.name) + '" תיסגר ב-' + e(Time.fmtLong(sale.closeAt)) + '.</p>' +
          (hasConfirmed ? '<p>ניתן לערוך או לבטל את ההזמנה עד מועד זה. לאחר הסגירה ניתן יהיה רק לצפות בה.</p>'
            : '<p>יש לך סל שטרם אושר. רק הזמנה שאושרה תטופל.</p>') +
          button(link('sale', { sale: sale.id }), 'לאזור האישי'))
      };
    },
    /** חיוב אחרי השקילה: המשקלים מוכנים. n = 0 הודעה ראשונה, אחרת תזכורת. */
    cardApprove: function (c, sale, order, cartons, total, until, n) {
      return {
        subject: (n ? 'תזכורת: ' : '') + 'נא לאשר את המשקל, ' + Util.fmtMoney(total) + ' – ' + sale.name,
        html: layout('המשקלים מוכנים, נא לאשר', '<p>שלום ' + e(c.name) + ',</p><p>אלה המשקלים של ההזמנה שלך:</p><ul>' +
          cartons.filter(function (x) { return !x.unit; }).map(function (x) { return '<li>' + e(x.productName) + ' (קרטון ' + x.seq + '): <b>' + (x.finalWeightKg != null ? x.finalWeightKg : x.weightKg) + ' ק"ג</b></li>'; }).join('') + '</ul>' +
          '<p style="font-size:17px">סה"כ: <b>' + Util.fmtMoney(total) + '</b></p>' +
          '<p><b>תואם?</b> יש להיכנס ולאשר. ' + (Cards.saved(order.customerId) ? 'הכרטיס השמור יחויב רק אחרי האישור שלך והבדיקה שלנו.' : 'אחרי האישור יישלח קישור לתשלום.') + '<br><b>לא תואם?</b> יש ללחוץ שם «לא תואם», ולא יהיה חיוב עד שנבדוק.</p>' +
          '<p>אם לא נקבל תשובה עד ' + e(Time.fmtLong(until)) + ', נוכל לאשר את הסכום הזה במקומך.</p>' +
          button(link('weights', { order: order.id }), 'לבדיקה ולאישור'))
      };
    },
    cardDeclined: function (c, sale, order, amount) {
      return {
        subject: 'הכרטיס לא חויב, נדרש טיפול – ' + sale.name,
        html: layout('הכרטיס לא חויב', '<p>שלום ' + e(c.name) + ',</p><p>חברת האשראי לא אישרה את החיוב של <b>' + Util.fmtMoney(amount) + '</b> על ההזמנה שלך.</p>' +
          '<p>אפשר לשמור כרטיס אחר, או לשלם בקישור. <b>יש לבחור רק באחד מהם.</b></p>' +
          button(link('weights', { order: order.id }), 'לטיפול בתשלום'))
      };
    },
    weightsOpened: function (c, sale, deadline) {
      if (Cards.isCard(sale)) return {
        subject: 'נפתחה טבלת המשקלים – ' + sale.name,
        html: layout('טבלת המשקלים נפתחה', '<p>שלום ' + e(c.name) + ',</p><p>אפשר להזין את המשקל של כל קרטון, או לחכות שנרשום אותו עבורך. כשכל המשקלים יהיו רשומים נשלח לך מייל לאישור.</p>' +
          '<p><b>אין חיוב לפני שהמשקל מאושר.</b></p>' + button(link('home', {}), 'לטבלת המשקלים'))
      };
      return {
        subject: 'נפתחה טבלת המשקלים – ' + sale.name,
        html: layout('אפשר להזין משקלים',
          '<p>שלום ' + e(c.name) + ',</p><p>נפתחה טבלת המשקלים האישית שלך. יש להזין את המשקל בפועל של כל קרטון וללחוץ «אישור, סיימתי להזין את כל המשקלים».</p>' +
          '<p>קרטון שלא יוזן לו משקל עד ' + e(Time.fmtLong(deadline)) + ' יחויב לפי המשקל המרבי שלו.</p>' +
          button(link('home', {}), 'לטבלת המשקלים'))
      };
    },
    /** אזהרה: בתחנה חסרים קרטונים למינימום. x – { station, cartons, min, missing }; until – מתי בודקים. */
    stationMinWarning: function (c, sale, x, until) {
      return {
        subject: 'חסרים קרטונים בתחנה ' + x.station.name + ' – ' + sale.name,
        html: layout('בתחנה שלך חסרים עדיין קרטונים', '<p>שלום ' + e(c.name) + ',</p><p>בתחנה <b>' + e(x.station.name) + '</b> הוזמנו עד עכשיו <b>' + x.cartons + '</b> קרטונים, והמינימום לחלוקה בתחנה הוא <b>' + x.min + '</b>.</p>' +
          '<p><b>אם המינימום לא יושלם עד ' + e(Time.fmtLong(until)) + ', ההזמנות בתחנה עלולות להתבטל.</b> מה ששולם יישמר לזכותך.</p>' +
          '<p>מה אפשר לעשות:<br>• להוסיף קרטונים, או לספר לשכנים ולחברים שיזמינו בתחנה.<br>• לעבור לתחנה אחרת ב«הפרופיל שלי» – ההזמנה תעבור איתך.</p>' +
          button(link('sale', { sale: sale.id }), 'להזמנה שלי'))
      };
    },
    /** הודעה לפני ביטול, עם מועד שהמנהל בחר. last – כבר נשלחה להזמנה הזו הודעה כזו עם מועד קודם. */
    /** «העופות הגיעו» / «הכבד הגיע»: items = [{ name, qty, unit }], x = { title, unit, when, note, later }. */
    orderArrived: function (c, sale, st, items, x) {
      var at = (/^תחנ/.test(st.name) ? '' : 'תחנת ') + st.name;
      return {
        subject: x.title + ' ל' + at + ' – ' + sale.name,
        html: layout(x.title + '!',
          '<p>שלום ' + e(c.name) + ',</p><p style="font-size:17px"><b>ההזמנה שלך מחכה ב' + e(at) + '.</b>' + (st.address ? '<br>' + e(st.address) : '') + '</p>' +
          '<p>אפשר לבוא לקחת: <b>' + e(x.when) + '</b></p>' +
          '<p>מה מחכה לך:</p><ul>' + items.map(function (i) { return '<li>' + e(i.name) + ' – ' + (i.unit ? i.qty + ' × ' + e(i.unit) : i.qty === 1 ? 'קרטון אחד' : i.qty + ' קרטונים') + '</li>'; }).join('') + '</ul>' +
          (x.unit ? '<p>על כל אריזה כתוב שם. נא לקחת <b>רק</b> אריזה שעליה השם שלך.</p>' : '<p>על כל קרטון כתוב שם. נא לקחת <b>רק</b> קרטון שעליו השם שלך.</p>') +
          (x.later.length ? '<p><b>שימו לב:</b> ' + e(x.later.join(', ')) + ' – בחלוקה נפרדת, במועד אחר.</p>' : '') +
          (x.note ? '<p>' + e(x.note).replace(/\n/g, '<br>') + '</p>' : ''))
      };
    },
    payNotice: function (c, sale, order, due, until, last) {
      var t = e(Time.fmtLong(until));
      return {
        subject: (last ? 'הודעה אחרונה: ' : '') + 'יש לשלם עד ' + Time.format(until, 'HH:mm') + ' – אחרת ההזמנה תבוטל – ' + sale.name,
        html: layout(last ? 'הודעה אחרונה לפני ביטול ההזמנה' : 'ההזמנה שלך עדיין לא שולמה',
          '<p>שלום ' + e(c.name) + ',</p><p>' + (last ? 'גם אחרי ההודעה הקודמת, עדיין לא מופיע אצלנו תשלום' : 'עדיין לא מופיע אצלנו תשלום') + ' על הזמנתך במכירה "' + e(sale.name) + '".</p>' +
          '<p style="font-size:17px"><b>אם התשלום לא יתקבל עד ' + t + ', ההזמנה תבוטל.</b></p>' +
          (sale.closeAt <= until ? '<p>המכירה ' + (sale.closeAt <= Time.now() ? 'כבר נסגרה' : 'תהיה אז סגורה') + ', ולכן אחרי ביטול לא יהיה אפשר להזמין מחדש.</p>' : '') +
          '<p>לתשלום: <b>' + Util.fmtMoney(due) + '</b>. התשלום בדף המאובטח של נדרים פלוס, והסכום כבר ממולא.</p>' +
          payButton(order, 'לתשלום מאובטח') +
          '<p><b>כבר שילמת?</b> כדי שההזמנה לא תבוטל בטעות, אנא השב/י למייל זה עם מספר האישור או צילום של אישור התשלום.</p>')
      };
    },
    /** המנהל החליט לא לבטל: ההזמנה נקלטה אף שלא שולמה, והלקוח מתבקש לשלם בהקדם ולעדכן במייל. */
    orderKept: function (c, sale, order, due) {
      return {
        subject: 'ההזמנה שלך נקלטה – נא להשלים את התשלום',
        html: layout('ההזמנה שלך נקלטה',
          '<p>שלום ' + e(c.name) + ',</p><p>היות שהאתר עדיין בהרצה, באופן חד־פעמי גם הזמנות שעדיין לא שולמו נקלטו. ' +
          '<b>ההזמנה שלך נקלטה ולא תבוטל</b>, גם אם קיבלת מאיתנו הודעה קודמת על ביטול.</p>' +
          '<p>עדיין לא מופיע אצלנו תשלום על ההזמנה. נא לשלם בהקדם: <b>' + Util.fmtMoney(due) + '</b>.</p>' +
          button(Payments.liveUrl(order), 'לתשלום מאובטח') +
          '<p><b>אחרי התשלום, נא להשיב למייל הזה ולעדכן ששילמת.</b> אם כבר שילמת, נא להשיב עם מספר האישור או צילום של אישור התשלום.</p>')
      };
    },
    payDeadlineReminder: function (c, sale, order, due, deadline) {
      return {
        subject: 'תזכורת: תשלום ההזמנה – ' + sale.name,
        html: layout('ההזמנה שלך עדיין לא שולמה',
          '<p>שלום ' + e(c.name) + ',</p><p>הזמנתך במכירה "' + e(sale.name) + '" אושרה, אבל עדיין לא התקבל עליה תשלום.</p>' +
          '<p><b>יש לשלם עד ' + e(Time.fmtLong(deadline)) + '.</b> הזמנה שלא תשולם עד מועד זה תבוטל.</p>' +
          '<p>לתשלום: <b>' + Util.fmtMoney(due) + '</b>. התשלום בדף המאובטח של נדרים פלוס, והסכום כבר ממולא.</p>' +
          button(Payments.liveUrl(order), 'לתשלום מאובטח') +
          '<p style="font-size:13px;color:#666">אם כבר שילמת – אין צורך לעשות דבר. אם שילמת לפני יותר מכמה שעות וההזמנה עדיין מופיעה כלא משולמת, אנא השב/י למייל זה.</p>')
      };
    },
    weightsReminder: function (c, sale, deadline) {
      if (Cards.isCard(sale)) return {
        subject: 'תזכורת: אישור המשקלים – ' + sale.name,
        html: layout('עוד לא אישרת את המשקלים', '<p>שלום ' + e(c.name) + ',</p><p>יש להיכנס לטבלת המשקלים, להשלים משקל שחסר ולאשר. אין חיוב לפני שהמשקל מאושר.</p>' + button(link('home', {}), 'לטבלת המשקלים'))
      };
      return {
        subject: 'תזכורת: השלמת עדכון משקלים – ' + sale.name,
        html: layout('טרם השלמת את עדכון המשקלים',
          '<p>שלום ' + e(c.name) + ',</p><p>עדיין לא אישרת את המשקלים בהזמנה שלך.</p>' +
          '<p>ב-' + e(Time.fmtLong(deadline)) + ' יבוצע חיוב אוטומטי: קרטון שהוזן לו משקל יחויב לפי המשקל שהוזן, וקרטון ללא משקל – לפי המשקל המרבי.</p>' +
          button(link('home', {}), 'לטבלת המשקלים'))
      };
    },
    weightsReady: function (c, sale, order, cartons, deadline) {
      return {
        subject: 'המשקלים שלך נרשמו, נא לבדוק – ' + sale.name,
        html: layout('נא לבדוק את המשקלים', '<p>שלום ' + e(c.name) + ',</p><p>רשמנו עבורך את המשקלים שנמדדו:</p><ul>' +
          cartons.filter(function (x) { return !x.unit; }).map(function (x) { return '<li>' + e(x.productName) + ' (קרטון ' + x.seq + '): <b>' + x.weightKg + ' ק"ג</b></li>'; }).join('') + '</ul>' +
          '<p><b>תואם למה שקיבלת?</b> יש להיכנס לטבלת המשקלים ולאשר.<br><b>לא תואם?</b> יש ללחוץ שם «לא תואם» ליד הקרטון ולרשום את המשקל שקיבלת, ונבדוק.</p>' +
          (deadline ? '<p>אם לא נקבל תשובה עד ' + e(Time.fmtLong(deadline)) + ', ההזמנה תיסגר לפי המשקלים האלה.</p>' : '') +
          button(link('weights', { order: order.id }), 'לבדיקת המשקלים'))
      };
    },
    chargeReceipt: function (c, sale, order, cartons) {
      var rows = cartonRows(cartons);
      return {
        subject: 'סיכום חיוב – ' + sale.name,
        html: layout('סיכום חיוב סופי', '<p>שלום ' + e(c.name) + ',</p>' +
          '<table style="border-collapse:collapse;width:100%">' + rows + '</table>' +
          (order.orderFee ? '<div>דמי הזמנה: ' + Util.fmtMoney(order.orderFee) + '</div>' : '') +
          (Payments.linkMode()
            ? '<p><b>התשלום התקבל. סה"כ: ' + Util.fmtMoney(order.finalAmount) + '</b></p><p>תודה!</p>'
            : '<p><b>סה"כ חויב: ' + Util.fmtMoney(order.finalAmount) + '</b></p><p>יתרת תפיסת המסגרת שלא נוצלה שוחררה.</p>'))
      };
    },
    paymentRequest: function (c, sale, order, cartons, due, url) {
      var rows = cartonRows(cartons);
      // גבייה מראש לפי משקל מרבי, והמשקל בפועל יצא גבוה יותר – נגבה רק ההפרש
      var paidAhead = Util.money(Payments.chargedTotal(order.id) + (order.creditApplied || 0));
      var added = (cartons || []).some(function (x) { return x.addedAfterLock; });
      var diff = !added && paidAhead > 0 && (cartons || []).some(function (x) { return !x.unit && x.finalWeightKg > x.maxWeightKg; });
      return {
        subject: (added ? 'נוספו פריטים להזמנה – לתשלום: ' : diff ? 'הפרש משקל לתשלום: ' : 'לתשלום: ') + Util.fmtMoney(due) + ' – ' + sale.name,
        html: layout(added ? 'נוספו פריטים להזמנה – לתשלום' : diff ? 'המשקלים אושרו – הפרש לתשלום' : 'המשקלים אושרו – לתשלום', '<p>שלום ' + e(c.name) + ',</p>' +
          (added ? '<p>נוספו פריטים להזמנה שלך' + (paidAhead > 0 ? '. נותר לתשלום רק הסכום על מה שנוסף.' : '.') + '</p>' : '') +
          (diff ? '<p>העופות שהגיעו היו גדולים מהמשקל המרבי שלפיו שילמת מראש, ולכן נותר הפרש קטן לתשלום. ' +
            'זה <b>לא</b> תשלום כפול – נגבה רק ההפרש בין מה ששולם לבין המשקל בפועל.</p>' : '') +
          '<table style="border-collapse:collapse;width:100%">' + rows + '</table>' +
          (order.orderFee ? '<div>דמי הזמנה: ' + Util.fmtMoney(order.orderFee) + '</div>' : '') +
          (paidAhead > 0 ? '<div>סכום לפי המשקל בפועל: ' + Util.fmtMoney(order.finalAmount) + '</div><div>שולם מראש: ' + Util.fmtMoney(paidAhead) + '</div>' : '') +
          '<p><b>' + (diff ? 'נותר לתשלום (ההפרש): ' : 'סכום לתשלום: ') + Util.fmtMoney(due) + '</b></p>' +
          (url ? '<p>התשלום מתבצע בדף המאובטח של נדרים פלוס. הסכום כבר ממולא.</p>' + payButton(order, 'לתשלום מאובטח')
            : '<p>קישור לתשלום יישלח בהמשך.</p>') +
          (Payments.prepayMode() ? '<p>אפשר לשלם עכשיו, בלי להמתין למכירה הבאה. אם היתרה לא תשולם, היא תתווסף לתשלום בהזמנה הבאה.</p>' : '') +
          otherDebtsBlock(order.customerId, order.saleId) +
          '<p class="small">אפשר לשלם גם מהאזור האישי באתר.</p>' + button(link('home', {}), 'לאזור האישי'))
      };
    },
    /** תזכורת על יתרות לתשלום (ממסך «חובות פתוחים»): items – [{saleName, orderRef, due, payUrl, beforeWeighing}]. */
    debtReminder: function (c, items, balance) {
      var total = Util.money(items.reduce(function (a, x) { return a + x.due; }, 0));
      return {
        subject: 'תזכורת: יתרה לתשלום ' + Util.fmtMoney(total),
        html: layout('תזכורת – יתרה לתשלום', '<p>שלום ' + e(c.name) + ',</p>' +
          '<p>' + (items.length > 1 ? 'רצינו להזכיר שנותרו יתרות לתשלום בהזמנות שלך:' : 'רצינו להזכיר שנותרה יתרה לתשלום בהזמנה שלך:') + '</p>' +
          items.map(function (x) {
            return '<div style="border:1px solid #e5e7eb;border-radius:8px;padding:10px 12px;margin:8px 0">' +
              '<div>' + e(x.saleName) + ' (הזמנה ' + e(x.orderRef) + ')' + (x.weighed ? ' – לפי המשקל בפועל' : x.beforeWeighing ? ' – תשלום מראש לפי משקל מרבי' : '') + '</div>' +
              '<div style="font-size:17px"><b>לתשלום: ' + Util.fmtMoney(x.due) + '</b></div>' +
              (x.weighed ? '<div>המשקלים כבר עודכנו. יש לאשר אותם באזור האישי, ואז לשלם.</div>' : '') +
              (x.payUrl ? button(x.payUrl, x.weighed ? 'לאישור המשקלים ולתשלום' : 'לתשלום מאובטח') : '') + '</div>';
          }).join('') +
          (items.length > 1 ? '<p><b>סה"כ: ' + Util.fmtMoney(total) + '</b></p>' : '') +
          (balance < 0 ? '<p>בנוסף, יתרת חוב בחשבון: <b>' + Util.fmtMoney(-balance) + '</b> – תתווסף לתשלום בהזמנה הבאה.</p>' : '') +
          '<p>התשלום מתבצע בדף המאובטח של נדרים פלוס' + (Payments.maxInstallments() > 1 ? ', ואפשר לחלק לתשלומים' : '') + '. הקישור מציג תמיד את הסכום המעודכן. אם כבר שילמת – תודה, ואפשר להתעלם מהודעה זו.</p>' +
          button(link('home', {}), 'לאזור האישי'))
      };
    },
    /** תיקון המשקל המרבי: lines – [{productName, newKg}] (קרטון לכל שורה); url – קישור לתשלום ההפרש, אם יש יתרה עכשיו. */
    weightFix: function (c, sale, order, lines, deadline, url) {
      var by = {}, list = [];
      lines.forEach(function (l) {
        var k = l.productName + '|' + l.newKg;
        if (!by[k]) { by[k] = { name: l.productName, kg: l.newKg, n: 0 }; list.push(by[k]); }
        by[k].n++;
      });
      var what = list.map(function (x) { return '<li>' + e(x.name) + ' – <b>' + x.kg + ' ק"ג</b> לקרטון (' + (x.n === 1 ? 'קרטון אחד' : x.n + ' קרטונים') + ')</li>'; }).join('');
      var biz = Settings.get('businessName') || APP.NAME;
      return {
        subject: 'עדכון חשוב לגבי משקל הקרטונים והחיוב',
        html: layout('עדכון משקל הקרטונים',
          '<p>שלום ' + e(c.name) + ',</p>' +
          '<p>לאחר בדיקה גילינו שמשקל ברירת המחדל לחיוב של חלק מהקרטונים נקבע נמוך מדי. עדכנו את המשקל המרבי:</p><ul>' + what + '</ul>' +
          '<p>אפשר לעדכן את המשקל בפועל של הקרטונים שלך עד <b>' + e(Time.fmtLong(deadline)) + '</b> בקישור הבא:</p>' +
          button(link('weights', { order: order.id }), 'לעדכון המשקלים') +
          '<p>אם לא יוזן משקל עד המועד, החיוב יחושב לפי המשקל המעודכן שלמעלה. לאחר העדכון, הסכום יחושב מחדש.</p>' +
          (url ? '<p>אם נדרש תשלום נוסף, אפשר לשלם אותו כאן' + (Payments.dueOf(order) > 0 ? ' (כרגע: <b>' + Util.fmtMoney(Payments.dueOf(order)) + '</b>)' : '') + ':</p>' + button(url, 'לתשלום ההפרש') +
            '<p class="small">אם תעדכנו משקל, הסכום בקישור יתעדכן מעצמו.</p>'
            : '<p>אם יידרש תשלום נוסף, קישור לתשלום ההפרש יופיע בטבלת המשקלים באתר וגם יישלח אליך.</p>') +
          '<p>מתנצלים על הטעות ועל אי הנוחות.</p><p>בברכה,<br>' + e(biz) + '</p>')
      };
    },
    chargeFailed: function (c, sale, order, due, isRetry) {
      return {
        subject: 'נדרש עדכון אמצעי תשלום – ' + sale.name,
        html: layout('החיוב לא הצליח',
          '<p>שלום ' + e(c.name) + ',</p><p>' + (isRetry ? 'ניסיון החיוב לאחר עדכון אמצעי התשלום לא הצליח.' : 'החיוב עבור הזמנתך לא הצליח.') + '</p>' +
          '<p>סכום לתשלום: <b>' + Util.fmtMoney(due) + '</b></p>' +
          '<p>יש לעדכן אמצעי תשלום בקישור המאובטח (נדרשת התחברות). לאחר העדכון יבוצע ניסיון חיוב אוטומטי אחד.</p>' +
          button(link('payupdate', { order: order.id }), 'עדכון אמצעי תשלום'))
      };
    },
    passwordReset: function (code, minutes) {
      return {
        subject: 'קוד לשחזור סיסמה',
        html: layout('שחזור סיסמה', '<p>הקוד החד-פעמי שלך:</p><p style="font-size:26px;letter-spacing:6px;font-weight:bold">' + e(code) + '</p>' +
          '<p>הקוד בתוקף ל-' + minutes + ' דקות. אם לא ביקשת לשחזר סיסמה – אפשר להתעלם מהודעה זו.</p>')
      };
    },
    adminAlert: function (alert) {
      return {
        subject: '[התראה] ' + alert.kind + ' – ' + String(alert.message).slice(0, 80),
        html: layout('התראת מערכת', '<p><b>' + e(alert.kind) + '</b></p><p>' + e(alert.message) + '</p>' +
          '<p>רשומה: ' + e(alert.entity) + ' ' + e(alert.entityId) + '</p><p>מועד: ' + e(Time.fmt(alert.ts)) + '</p>' +
          '<pre dir="ltr" style="background:#f3f4f6;padding:8px;font-size:12px;white-space:pre-wrap">' + e(JSON.stringify(alert.details || {}, null, 1)) + '</pre>' +
          button(link('admin', {}), 'לממשק הניהול'))
      };
    }
  };
})();

/** שליחת הודעות עסקיות (דרך התור). */
var Notify = (function () {
  function customer(id) { return Db.get('Customers', id); }

  return {
    orderConfirmed: function (order, sale, calc, isUpdate) {
      var c = customer(order.customerId); if (!c) return;
      Email.enqueue(isUpdate ? 'ORDER_UPDATED' : 'ORDER_CONFIRMED', c.email, Templates.orderConfirmed(c, sale, calc, isUpdate, order), { sendNow: true });
    },
    orderCancelled: function (order, sale, credited, unpaidDeadline, station) {
      var c = customer(order.customerId); if (!c) return;
      Email.enqueue('ORDER_CANCELLED', c.email, Templates.orderCancelled(c, sale, credited, unpaidDeadline, station), { sendNow: true });
    },
    stationMinWarning: function (order, sale, x, until) {
      var c = customer(order.customerId); if (!c) return;
      Email.enqueue('STATION_MIN_WARNING', c.email, Templates.stationMinWarning(c, sale, x, until), { dedupeKey: 'stmin:' + order.id + ':' + sale.closeAt });
    },
    payNotice: function (order, sale, until, last) {
      var c = customer(order.customerId); if (!c || !Util.isEmail(c.email)) return null;
      return Email.enqueue('PAY_DEADLINE_REMINDER', c.email, Templates.payNotice(c, sale, order, Payments.dueOf(order), until, last), { dedupeKey: 'paynotice:' + order.id + ':' + until });
    },
    orderKept: function (order, sale, at) {
      var c = customer(order.customerId); if (!c || !Util.isEmail(c.email)) return null;
      return Email.enqueue('ORDER_KEPT_UNPAID', c.email, Templates.orderKept(c, sale, order, Payments.dueOf(order)), { dedupeKey: 'paykeep:' + order.id + ':' + at });
    },
    payDeadlineReminder: function (order, sale, deadline) {
      var c = customer(order.customerId); if (!c) return;
      Email.enqueue('PAY_DEADLINE_REMINDER', c.email, Templates.payDeadlineReminder(c, sale, order, Payments.dueOf(order), deadline), { dedupeKey: 'payrem:' + order.id + ':' + deadline });
    },
    creditEarned: function (order, sale, paid, credit, balance) {
      var c = customer(order.customerId); if (!c) return;
      Email.enqueue('CREDIT_EARNED', c.email, Templates.creditEarned(c, sale, order, paid, credit, balance), { dedupeKey: 'credit:' + order.id + ':' + Math.round((order.creditEarned || credit) * 100), sendNow: true });
    },
    creditCorrection: function (order, sale, x) {
      var c = customer(order.customerId); if (!c) return null;
      return Email.enqueue('CREDIT_CORRECTION', c.email, Templates.creditCorrection(c, sale, x), { dedupeKey: 'creditfix:' + order.id, sendNow: true });
    },
    /** מצרף שינויי מחיר רצופים להודעה אחת (המתנה של 10 דקות). */
    priceChanged: function (sale, productIds) {
      var cat = Orders.catalog(sale.id);
      Db.where('Orders', function (o) { return o.saleId === sale.id && (o.status === 'CONFIRMED' || o.status === 'DRAFT'); })
        .forEach(function (o) {
          var items = o.draftItems || o.items || [];
          var hit = items.some(function (i) { return productIds.indexOf(i.saleProductId) >= 0; });
          if (!hit || !items.length) return;
          var c = customer(o.customerId); if (!c) return;
          Email.enqueue('PRICE_CHANGE', c.email, Templates.priceChange(c, sale, Orders.calc(sale, items, cat)), {
            dedupeKey: 'price:' + sale.id + ':' + o.customerId, replacePending: true, dueAt: Time.now() + 10 * 60000
          });
        });
    },
    /**
     * פתיחת מכירה: מייל לכל לקוח פעיל (לא מנהל, לא חסום). נכנס לתור ונשלח בהדרגה, מחוץ לשעות השקט.
     * מזהה ייחודי לכל לקוח ומכירה – לא יישלח פעמיים גם אם המכירה נפתחת שוב.
     */
    saleOpened: function (sale) {
      if (!Settings.emailEnabled('SALE_OPENED')) return 0;
      var prepay = Payments.prepayMode(), n = 0, images = OpenMail.urls(sale);
      Db.where('Customers', function (c) { return c.role !== 'admin' && c.status !== 'BLOCKED' && !!c.email; }).forEach(function (c) {
        var balance = prepay ? Payments.creditBalance(c.id) : 0;
        var debts = prepay ? Payments.openDebts(c.id, sale.id).map(Payments.debtView) : [];
        var ss = Orders.saleStationFor(sale.id, c);
        if (Email.enqueue('SALE_OPENED', c.email, Templates.saleOpened(c, sale, balance, debts, Sales.stationDistributionAt(sale, ss), ss ? ss.name : '', images), { dedupeKey: 'saleopen:' + sale.id + ':' + c.id })) n++;
      });
      return n;
    },
    draftReminder: function (order, sale, pauseKey) {
      var c = customer(order.customerId); if (!c) return;
      // תזכורת בסיום חסימת אישור – מפתח משלה, כדי שתצא גם אם תזכורת הבוקר כבר נשלחה היום
      var key = pauseKey ? 'draft:' + order.id + ':pause:' + pauseKey : 'draft:' + order.id + ':' + Time.dayKey(Time.now());
      Email.enqueue('DRAFT_REMINDER', c.email, Templates.draftReminder(c, sale), { dedupeKey: key });
    },
    closingReminder: function (order, sale) {
      var c = customer(order.customerId); if (!c) return;
      Email.enqueue('CLOSING_REMINDER', c.email, Templates.closingReminder(c, sale, order.status === 'CONFIRMED'), { dedupeKey: 'closing:' + order.id + ':' + sale.closeAt });
    },
    cardApprove: function (order, sale, total, until, n) {
      var c = customer(order.customerId); if (!c) return;
      Email.enqueue('CARD_APPROVE', c.email, Templates.cardApprove(c, sale, order, Weights.cartons(order.id), total, until, n), { dedupeKey: 'cardask:' + order.id + ':' + order.cardAskAt + ':' + n });
    },
    cardDeclined: function (order, sale, amount, opId) {
      var c = customer(order.customerId); if (!c) return;
      Email.enqueue('CARD_DECLINED', c.email, Templates.cardDeclined(c, sale, order, amount), { dedupeKey: 'carddec:' + opId, sendNow: true });
    },
    weightsOpened: function (order, sale) {
      var c = customer(order.customerId); if (!c) return;
      Email.enqueue('WEIGHTS_OPENED', c.email, Templates.weightsOpened(c, sale, sale.defaultChargeAt), { dedupeKey: 'wopen:' + order.id });
    },
    weightsReminder: function (order, sale) {
      var c = customer(order.customerId); if (!c) return;
      Email.enqueue('WEIGHTS_REMINDER', c.email, Templates.weightsReminder(c, sale, Weights.defaultChargeAt(sale)), { dedupeKey: 'wrem:' + order.id });
    },
    weightsReady: function (order, sale) {
      if (Cards.isCard(sale)) return;   // Cards.tick שולח את בקשת האישור
      var c = customer(order.customerId); if (!c) return;
      Email.enqueue('WEIGHTS_READY', c.email, Templates.weightsReady(c, sale, order, Weights.cartons(order.id), Weights.defaultChargeAt(sale)), { dedupeKey: 'wready:' + order.id });
    },
    chargeReceipt: function (order, sale, cartons) {
      var c = customer(order.customerId); if (!c) return;
      Email.enqueue('CHARGE_RECEIPT', c.email, Templates.chargeReceipt(c, sale, order, cartons), { dedupeKey: 'receipt:' + order.id, sendNow: true });
    },
    /** resend – בקשה חדשה כשהיתרה השתנתה (למשל אחרי שנרשם תשלום מראש): מזהה נפרד לפי הסכום. */
    paymentRequest: function (order, sale, due, url, resend, tag) {
      var c = customer(order.customerId); if (!c) return;
      Email.enqueue('PAYMENT_REQUEST', c.email, Templates.paymentRequest(c, sale, order, Weights.cartons(order.id), due, url),
        { dedupeKey: 'payreq:' + order.id + (resend ? ':' + Math.round(due * 100) : '') + (tag ? ':' + tag : ''), sendNow: true });
    },
    weightFix: function (order, sale, lines, deadline, url, key) {
      var c = customer(order.customerId); if (!c) return;
      Email.enqueue('WEIGHT_FIX', c.email, Templates.weightFix(c, sale, order, lines, deadline, url), { dedupeKey: 'wfix:' + order.id + ':' + key });   // דרך התור – שליחה מרוכזת, לא בתוך הבקשה
    },
    chargeFailed: function (order, sale, due, isRetry) {
      var c = customer(order.customerId); if (!c) return;
      Email.enqueue('CHARGE_FAILED', c.email, Templates.chargeFailed(c, sale, order, due, isRetry), { dedupeKey: 'chgfail:' + order.id + ':r' + order.chargeRound, sendNow: true });
    }
  };
})();
