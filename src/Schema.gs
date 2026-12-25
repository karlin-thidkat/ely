/**
 * מבנה הנתונים ב-Google Sheets. כל טבלה = גיליון בקובץ ה-DB הראשי.
 * העמודה הראשונה היא המפתח. סיומת טיפוס: n=מספר, b=בוליאני, j=JSON, ללא=טקסט.
 * זמנים נשמרים כ-epoch ms (מספר).
 *
 * שכבת הנתונים (Db.gs) היא היחידה שמכירה את Sheets – כדי שבעתיד ניתן יהיה
 * להחליף לבסיס נתונים מנוהל בלי לשכתב את הלוגיקה העסקית.
 */
var SCHEMA = {
  Settings: ['key', 'value:j', 'updatedAt:n', 'updatedBy'],

  Customers: ['id', 'email', 'name', 'phone', 'role', 'passwordHash', 'passwordSalt', 'googleSub',
    'status', 'createdAt:n', 'updatedAt:n', 'lastLoginAt:n', 'firstName', 'lastName', 'city', 'street', 'phone2',
    // firstName = שם הבעל, phone = טלפון הבעל, wifeName/phone2 = שם וטלפון האישה (רשות), stationId = תחנת חלוקה מהקטלוג
    'wifeName', 'stationId',
    'noPrepay:b', 'nameChecked:b'],   // nameChecked – המנהל בדק/תיקן את השם. noPrepay – לקוח קבוע שהמנהל פטר מתשלום מראש – משלם אחרי השקילה
  Sessions: ['id', 'tokenHash', 'customerId', 'createdAt:n', 'expiresAt:n', 'revoked:b'],
  PasswordResets: ['id', 'email', 'codeHash', 'createdAt:n', 'expiresAt:n', 'attempts:n', 'used:b'],

  CartonTypes: ['id', 'name', 'maxWeightKg:n', 'estWeightKg:n', 'active:b', 'createdAt:n', 'updatedAt:n'],
  Products: ['id', 'name', 'description', 'category', 'icon', 'cartonTypeId', 'pricePerKg:n', 'active:b', 'sortOrder:n', 'createdAt:n', 'updatedAt:n',
    'soldBy', 'unitPrice:n', 'unitLabel'],
  // distDelayDays/distTime – חלוקה בתחנה מאוחרת מהמועד הכללי (למשל טבריה: יומיים אחרי, 19:00); ריק = המועד הכללי של המכירה
  Stations: ['id', 'name', 'address', 'notes', 'active:b', 'createdAt:n', 'updatedAt:n', 'shape', 'distDelayDays:n', 'distTime', 'minCartons:n', 'minClosedAt:n', 'number', 'city'],

  Sales: ['id', 'name', 'status', 'openAt:n', 'closeAt:n', 'distributionAt:n', 'orderFee:n', 'priceVersion:n',
    'closedAt:n', 'closedBy', 'weightsOpenAt:n', 'weightsOpenedAt:n', 'weightsReminderAt:n', 'defaultChargeAt:n',
    'closingReminderDone:b', 'weightsReminderDone:b', 'defaultChargeDone:b',
    'reportFileId', 'reportDirty:b', 'reportBuiltAt:n', 'copiedFromSaleId', 'notes', 'createdAt:n', 'updatedAt:n',
    'supplier:j', 'expenses:j', 'stationWarnDone:b', 'stationCheckDone:b', 'todoMarks:j', 'openMail:j',
    'payMode'],   // קובץ הספק (משלוחים מהחברה) לסיכום הכספי – ראו Finance.gs
  SaleCartonTypes: ['id', 'saleId', 'cartonTypeId', 'name', 'maxWeightKg:n', 'estWeightKg:n', 'active:b', 'createdAt:n', 'updatedAt:n'],
  SaleProducts: ['id', 'saleId', 'productId', 'name', 'description', 'category', 'icon', 'saleCartonTypeId', 'pricePerKg:n', 'active:b',
    'sortOrder:n', 'createdAt:n', 'updatedAt:n', 'soldBy', 'unitPrice:n', 'unitLabel', 'maxWeightFixKg:n',
    'stockQty:n'],   // מלאי ביד (ק"ג / יחידות); ריק = לא עוקבים
  SaleStations: ['id', 'saleId', 'stationId', 'name', 'address', 'notes', 'active:b', 'createdAt:n', 'updatedAt:n', 'shape', 'distDelayDays:n', 'distTime', 'minCartons:n', 'minClosedAt:n', 'number'],

  Orders: ['id', 'saleId', 'customerId', 'customerName', 'status', 'stationId', 'items:j', 'draftItems:j', 'draftStationId',
    'pendingOpId', 'orderFee:n', 'estimatedTotal:n', 'maxTotal:n', 'holdTotal:n', 'confirmedAt:n', 'cancelledAt:n',
    'weightsStatus', 'weightsFinishedAt:n', 'finalAmount:n', 'chargedAmount:n', 'refundedAmount:n', 'paymentStatus',
    'chargeRound:n', 'retryAllowance:n', 'adminNotes', 'createdAt:n', 'updatedAt:n', 'updatedBy',
    'creditApplied:n', 'creditEarned:n', 'payStartedAt:n', 'payStartedDue:n', 'payBeforeWeights', 'weightsFixUntil:n',
    'weightFixAt:n', 'weightFixExtra:n', 'weightFixLocked:b','weightFixPaidBefore:n',
    'debtCarriedTo', 'debtRemindedAt:n',
    'payClockAt:n', 'payRemindedAt:n', 'payNoticeAt:n', 'payNoticeUntil:n', 'payKeepAt:n',
    'cardExempt:b', 'cardOkAmount:n', 'cardAskAt:n', 'cardAskKey',   // חיוב אחרי השקילה (Cards.gs): בלי כרטיס באישור המנהל, הסכום שאושר, ומתי נשאל הלקוח
    'noPrepay:b'],   // המנהל פטר את ההזמנה מתשלום מראש – משלמים אחרי השקילה, בלי מועד אחרון   // מועד אחרון לתשלום מראש: ממתי סופרים (אישור ראשון / אישור מחדש אחרי ביטול), ומתי נשלחה התזכורת   // יתרה שלא שולמה הועברה לתשלום בהזמנה זו (מזהה ההזמנה החדשה)
  OrderCartons: ['id', 'orderId', 'saleId', 'customerId', 'saleProductId', 'productName', 'cartonTypeName', 'seq:n',
    'maxWeightKg:n', 'status', 'weightKg:n', 'weightEnteredAt:n', 'finalWeightKg:n', 'weightSource', 'pricePerKg:n',
    'finalAmount:n', 'lockedAt:n', 'createdAt:n', 'updatedAt:n', 'unit:b', 'unitPrice:n', 'weightBy',
    'disputeKg:n', 'disputeNote', 'disputeState', 'disputeAt:n',   // הלקוח דיווח שהמשקל לא תואם: OPEN / FIXED / REJECTED
    'addedAfterLock:b'],   // נוסף ע"י המנהל אחרי שהמשקלים אושרו
  WeightUpdates: ['id', 'cartonId', 'orderId', 'customerId', 'weightKg:n', 'kind', 'actorId', 'ts:n'],

  // נתוני תשלום רגישים – רק אסימון Cardcom, ללא מספר כרטיס וללא CVV.
  PaymentMethods: ['id', 'customerId', 'token', 'tokenExpiryMMYY', 'last4', 'active:b', 'sourceOpId', 'createdAt:n', 'updatedAt:n', 'consentAt:n'],
  Holds: ['id', 'orderId', 'customerId', 'saleId', 'paymentMethodId', 'amount:n', 'used:n', 'released:n', 'status',
    'approvalNumber', 'transactionId', 'opId', 'createdAt:n', 'updatedAt:n'],
  Payments: ['id', 'orderId', 'customerId', 'saleId', 'type', 'amount:n', 'status', 'holdId', 'paymentMethodId',
    'lowProfileId', 'transactionId', 'approvalNumber', 'responseCode', 'responseText', 'payload:j', 'actorId',
    'createdAt:n', 'updatedAt:n'],
  // יתרת זיכוי ללקוח (גבייה מראש לפי משקל מרבי): כל שורה = תנועה; היתרה = סכום התנועות.
  //   kind: EARNED (הפרש משקל) | CANCELLED (הזמנה ששולמה ובוטלה) | APPLIED (נוצל בהזמנה, שלילי) | RETURNED (ניצול שבוטל) | ADJUST (תיקון ידני)
  Credits: ['id', 'customerId', 'amount:n', 'kind', 'orderId', 'saleId', 'note', 'actorId', 'createdAt:n', 'updatedAt:n'],

  // קופה – עסקאות מכירה מזדמנות (לא חלק מהזמנה). התשלום בנדרים פלוס; ללא פרטי אשראי.
  PosSales: ['id', 'opKey', 'saleId', 'status', 'items:j', 'total:n', 'customerId', 'customerName', 'customerPhone', 'note', 'createdBy',
    'paidAmount:n', 'paidAt:n', 'paidBy', 'confirmation', 'transactionId', 'paymentSource', 'extraPayments:j',
    'cancelledAt:n', 'cancelledBy', 'cancelReason', 'createdAt:n', 'updatedAt:n', 'customerFirstName', 'customerLastName', 'fee:n', 'stockReturned:b'],

  EmailQueue: ['id', 'type', 'to', 'subject', 'html', 'dueAt:n', 'status', 'attempts:n', 'lastError', 'dedupeKey',
    'createdAt:n', 'sentAt:n', 'outboxId:n'],   // outboxId – מספר ההודעה בתיבת היוצא (Cloudflare), למעקב אחרי השליחה בפועל
  AuditLog: ['id', 'ts:n', 'actorId', 'actorRole', 'action', 'entity', 'entityId', 'saleId', 'opId', 'details:j'],
  Alerts: ['id', 'ts:n', 'kind', 'message', 'entity', 'entityId', 'saleId', 'details:j', 'acknowledged:b', 'ackBy', 'ackAt:n'],

  // מודעות שהמנהל כותב; body = הטקסט והבחירות (ראו Notices.gs). kind: ריק = «מודעות», REMIND = «תזכורות»
  Notices: ['id', 'name', 'body:j', 'createdAt:n', 'updatedAt:n', 'updatedBy', 'kind'],
  NoticeImages: ['id', 'saleId', 'data', 'createdAt:n'],   // תמונת המודעה במייל הפתיחה (JPEG, base64) – OpenMail.gs

  // סימולטור Cardcom לסביבת פיתוח בלבד (CARDCOM_MODE=mock)
  MockCardcom: ['id', 'kind', 'opKey', 'amount:n', 'status', 'token', 'last4', 'approvalNumber', 'transactionId',
    'successUrl', 'failedUrl', 'jType', 'createdAt:n', 'updatedAt:n']
};

var ID_PREFIX = {
  Customers: 'cus', Sessions: 'ses', PasswordResets: 'pwr', CartonTypes: 'ctp', Products: 'prd', Stations: 'stn',
  Sales: 'sal', SaleCartonTypes: 'sct', SaleProducts: 'spr', SaleStations: 'sst', Orders: 'ord', OrderCartons: 'crt',
  WeightUpdates: 'wgt', PaymentMethods: 'pmt', Holds: 'hld', Payments: 'pay', EmailQueue: 'eml', AuditLog: 'aud',
  Alerts: 'alr', MockCardcom: 'mck', Credits: 'crd', PosSales: 'pos', Notices: 'ntc', NoticeImages: 'nim'
};
