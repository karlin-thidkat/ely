'use strict';
/**
 * חיוב אחרי השקילה בכרטיס שמור (Cards.gs): אין תשלום מראש, אין חיוב בלי אישור הלקוח והמנהל, ולעולם לא פעמיים.
 *   node tests/cards.js · RUNTIME=cf node tests/cards.js
 * כל הנתונים סינתטיים, והחיוב מדומה. קרטון עד 10 ק"ג × 40 ₪; דמי הזמנה 15 ₪.
 */
const assert = require('assert');
const CF = process.env.RUNTIME === 'cf';
const { load } = require(CF ? './harness-cf' : './harness');

let passed = 0, failed = 0;
const results = [];
function test(name, fn) {
  try { fn(); passed++; results.push('  ✓ ' + name); }
  catch (e) { failed++; results.push('  ✗ ' + name + '\n      ' + (e && e.stack ? e.stack.split('\n').slice(0, 5).join('\n      ') : e)); }
}
const J = (x) => JSON.parse(JSON.stringify(x));
const ADMIN = 'admin@example.test';
const start = (props) => { const x = load({ props: Object.assign({ CARDCOM_MODE: 'off', ADMIN_EMAILS: ADMIN, WEBAPP_URL: 'https://app.test/exec', FRONTEND_URL: 'https://shop.example.test/' }, props) }); if (!CF) x.setup(); return x; };
const g = start({ ENV: 'dev', CARD_CHARGE_MODE: 'mock' });
const at = (y, m, d, h, mi) => g.Time.fromLocal(y, m, d, h, mi || 0);
const setNow = (ms) => g.Time.setNow(ms);
const call = (a, p, t) => J(g.Api.handle(a, p || {}, t));
function ok(a, p, t) { const r = call(a, p, t); if (!r.ok) throw new Error(a + ' failed: ' + JSON.stringify(r.error)); return r.data; }
function fails(a, p, t, code) {
  const r = call(a, p, t);
  assert.ok(!r.ok, a + ' should fail with ' + code);
  assert.strictEqual(r.error.code, code, a + ': got ' + r.error.code + ' (' + r.error.message + ')');
  return r.error;
}
const rows = (t) => J(g.Db.all(t));
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };

const DAY = 86400000;
let admin, saleId, prod, station, T0;
const cust = {}, ord = {}, uid = {};
const order = (k) => J(g.Db.get('Orders', ord[k]));
const cartons = (k) => J(g.Weights.cartons(ord[k]));
const adminSave = (k, kg) => ok('admin.weights.save', { orderId: ord[k], weights: cartons(k).map((c) => ({ cartonId: c.id, weightKg: kg })) }, admin);
const list = () => ok('admin.cards.list', { saleId }, admin);
const row = (k) => list().rows.filter((r) => r.orderId === ord[k])[0];
const charge = (k, expected) => ok('admin.cards.charge', { orderId: ord[k], expected }, admin);
const noCharge = (k, expected, code) => fails('admin.cards.charge', { orderId: ord[k], expected }, admin, code || 'STATE');
const pays = (k) => rows('Payments').filter((p) => p.orderId === ord[k]);
const paid = (k) => pays(k).filter((p) => p.status === 'SUCCESS').reduce((t, p) => t + p.amount, 0);
const mails = (type, k) => rows('EmailQueue').filter((r) => r.type === type && r.to === k + '@example.test');
const saveCard = (k, demo) => ok('shop.card.save', { consent: true, demo }, cust[k]);
const finish = (k) => ok('weights.finish', { orderId: ord[k] }, cust[k]);

console.log('Running card-after-weighing tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');
setNow(at(2026, 12, 1, 10, 0));

test('setup: a card sale is chosen before opening and locked afterwards', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'כתובת' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15, payMode: 'CARD' }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin); prod = v.products[0].id; station = v.stations[0].id;
  assert.strictEqual(v.sale.payMode, 'CARD');
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  fails('admin.sales.update', { saleId, payMode: '' }, admin, 'LOCKED');
  ['a', 'late', 'dec', 'lost', 'nocard', 'dis', 'hook'].forEach((k, i) => {
    const r = ok('auth.register', { city: 'עיר', street: 'רחוב ' + i, name: 'לקוח ' + k, email: k + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i });
    cust[k] = r.token; uid[k] = rows('Customers').filter((c) => c.email === k + '@example.test')[0].id;
  });
});

test('no card – no order; saving a card needs consent and charges nothing', () => {
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: prod, qty: 2 }], stationId: station }, cust.a);
  fails('shop.confirm', { saleId }, cust.a, 'CARD_REQUIRED');
  fails('shop.card.save', { demo: 'ok' }, cust.a, 'VALIDATION');
  assert.strictEqual(saveCard('a').last4, '1111');
  ord.a = ok('shop.confirm', { saleId }, cust.a).order.id;
  const o = ok('shop.sale', { saleId }, cust.a);
  assert.strictEqual(o.order.payUrl, ''); assert.strictEqual(o.order.paymentStatus, 'PAY_LATER'); assert.strictEqual(o.card.card.last4, '1111');
  assert.ok(!JSON.stringify(o).includes('mock_ok'), 'the token never leaves the server');
  assert.strictEqual(pays('a').length, 0);
  const m = mails('ORDER_CONFIRMED', 'a')[0];
  assert.ok(m && m.html.includes('עדיין לא חויבת') && !m.html.includes('Amount='), 'confirmation mail');
  fails('shop.card.remove', {}, cust.a, 'STATE');
});

test('the others order; without a card only the admin can add an order', () => {
  [['late', 'ok'], ['dec', 'decline'], ['lost', 'lost'], ['dis', 'ok'], ['hook', 'lost']].forEach(([k, demo]) => {
    saveCard(k, demo);
    ok('shop.saveDraft', { saleId, items: [{ saleProductId: prod, qty: 1 }], stationId: station }, cust[k]);
    ord[k] = ok('shop.confirm', { saleId }, cust[k]).order.id;
  });
  ok('admin.orders.create', { saleId, customerId: uid.nocard, items: [{ saleProductId: prod, qty: 1 }], stationId: station }, admin);
  ord.nocard = rows('Orders').filter((o) => o.customerId === uid.nocard)[0].id;
  assert.strictEqual(order('nocard').cardExempt, true);
  assert.strictEqual(order('nocard').paymentStatus, 'PAY_LATER');
  for (let i = 0; i < 6; i++) { setNow(at(2026, 12, 7 + Math.min(i, 2), 9 + i, 0)); tick(); }
  assert.ok(Object.keys(ord).every((k) => order(k).status === 'CONFIRMED'), 'nobody is cancelled for not paying');
  setNow(at(2026, 12, 9, 20, 5)); tick(); setNow(at(2026, 12, 10, 8, 5)); tick();
  assert.strictEqual(order('a').weightsStatus, 'OPEN');
});

test('nothing can be charged before the weights and the approvals', () => {
  assert.strictEqual(row('a').state, 'MISSING');
  noCharge('a', 815);
  adminSave('a', 9); T0 = at(2026, 12, 10, 9, 0); setNow(T0); tick();
  const r = row('a');
  assert.strictEqual(r.state, 'WAIT'); assert.strictEqual(r.total, 735); assert.strictEqual(r.canCharge, false);
  noCharge('a', 735);
  assert.strictEqual(mails('CARD_APPROVE', 'a').length, 1);
  assert.ok(mails('CARD_APPROVE', 'a')[0].html.includes('735'));
  tick(); assert.strictEqual(mails('CARD_APPROVE', 'a').length, 1, 'one message, not one every minute');
  fails('admin.weights.save', { orderId: ord.late, weights: cartons('late').map((c) => ({ cartonId: c.id, weightKg: 9 })), finish: true }, admin, 'STATE');
  assert.ok(cartons('late').every((c) => c.weightKg == null), 'nothing was saved');
  fails('admin.cards.approve', { orderId: ord.a, expected: 735 }, admin, 'STATE');
});

test('customer approves → waits for the admin → charged once, exact amount', () => {
  finish('a');
  assert.strictEqual(order('a').paymentStatus, 'CARD_READY'); assert.strictEqual(paid('a'), 0);
  assert.strictEqual(mails('PAYMENT_REQUEST', 'a').length, 0, 'no payment link');
  tick(); assert.strictEqual(paid('a'), 0, 'the scheduler never charges');
  noCharge('a', 734, 'STALE');
  fails('admin.cards.charge', { orderId: ord.a, expected: 735 }, cust.a, 'FORBIDDEN');
  assert.strictEqual(charge('a', 735).state, 'CHARGED');
  assert.strictEqual(paid('a'), 735); assert.strictEqual(order('a').paymentStatus, 'CHARGED');
  noCharge('a', 735); assert.strictEqual(paid('a'), 735);
  assert.strictEqual(mails('CHARGE_RECEIPT', 'a').length, 1);
});

test('4 days without an answer: reminders, then only the admin may approve; never an automatic charge', () => {
  adminSave('late', 9); tick();
  setNow(T0 + 2 * DAY + 60000); tick(); setNow(T0 + 3 * DAY + 60000); tick();
  assert.strictEqual(mails('CARD_APPROVE', 'late').length, 3);
  assert.strictEqual(row('late').state, 'WAIT');
  fails('admin.cards.approve', { orderId: ord.late, expected: 375 }, admin, 'STATE');
  setNow(T0 + 4 * DAY + 60000); tick();
  assert.strictEqual(order('late').weightsStatus, 'OPEN', 'no automatic lock'); assert.strictEqual(paid('late'), 0);
  assert.strictEqual(row('late').state, 'OVERDUE');
  noCharge('late', 375);
  fails('admin.cards.approve', { orderId: ord.late, expected: 1 }, admin, 'STALE');
  ok('admin.cards.approve', { orderId: ord.late, expected: 375 }, admin);
  assert.strictEqual(paid('late'), 0, 'approving is not charging'); assert.strictEqual(row('late').state, 'READY');
  charge('late', 375); assert.strictEqual(paid('late'), 375);
});

test('open dispute blocks everything; a corrected weight is asked again', () => {
  adminSave('dis', 9); tick();
  ok('weights.report', { cartonId: cartons('dis')[0].id, weightKg: 8 }, cust.dis);
  assert.strictEqual(row('dis').state, 'DISPUTE');
  setNow(T0 + 9 * DAY); tick();
  fails('admin.cards.approve', { orderId: ord.dis, expected: 375 }, admin, 'STATE'); noCharge('dis', 375);
  ok('admin.weights.fix', { cartonId: cartons('dis')[0].id, weightKg: 8, expected: 9 }, admin); tick();
  assert.strictEqual(row('dis').state, 'WAIT', 'the 4 days start again'); assert.strictEqual(row('dis').total, 335);
  finish('dis');
  // תיקון למעלה אחרי האישור: אי אפשר לחייב יותר ממה שהלקוח אישר
  ok('admin.weights.fix', { cartonId: cartons('dis')[0].id, weightKg: 9, expected: 8 }, admin);
  assert.strictEqual(row('dis').state, 'WAIT'); noCharge('dis', 375); noCharge('dis', 335);
  assert.strictEqual(ok('weights.get', { orderId: ord.dis }, cust.dis).order.card.ask, 375);
  fails('shop.card.approve', { orderId: ord.dis, expected: 335 }, cust.dis, 'STALE');
  ok('shop.card.approve', { orderId: ord.dis, expected: 375 }, cust.dis);
  charge('dis', 375); assert.strictEqual(paid('dis'), 375);
});

test('declined: nothing paid, the customer gets a mail and replaces the card; the admin charges again', () => {
  adminSave('dec', 9); finish('dec');
  const r = charge('dec', 375);
  assert.strictEqual(r.state, 'DECLINED'); assert.strictEqual(paid('dec'), 0);
  assert.strictEqual(mails('CARD_DECLINED', 'dec').length, 1);
  const o = ok('shop.sale', { saleId }, cust.dec).order;
  assert.ok(o.payUrl.includes('Amount=375')); assert.strictEqual(o.card.declined, true);
  ok('shop.payStarted', { orderId: ord.dec }, cust.dec);
  noCharge('dec', 375);   // הלקוח בתוך דף התשלום
  setNow(T0 + 9 * DAY + 3600000);
  saveCard('dec', 'ok');
  assert.strictEqual(order('dec').paymentStatus, 'CARD_READY'); assert.strictEqual(paid('dec'), 0, 'a new card is not charged by itself');
  charge('dec', 375); assert.strictEqual(paid('dec'), 375);
});

test('no clear answer: never sent again; the admin checks and decides', () => {
  adminSave('lost', 9); finish('lost');
  assert.strictEqual(charge('lost', 375).state, 'UNSURE');
  assert.ok(rows('Alerts').some((a) => a.kind === 'CARD_UNSURE'));
  noCharge('lost', 375); setNow(T0 + 10 * DAY); tick(); noCharge('lost', 375);
  assert.strictEqual(pays('lost').length, 1); assert.strictEqual(paid('lost'), 0);
  fails('admin.weights.fix', { cartonId: cartons('lost')[0].id, weightKg: 8, expected: 9 }, admin, 'STATE');
  fails('admin.cards.resolve', { orderId: ord.lost }, admin, 'VALIDATION');
  fails('admin.cards.resolve', { orderId: ord.lost, charged: true }, admin, 'VALIDATION');
  ok('admin.cards.resolve', { orderId: ord.lost, charged: false }, admin);
  assert.strictEqual(row('lost').state, 'READY');
  charge('lost', 375);
  ok('admin.cards.resolve', { orderId: ord.lost, charged: true, confirmation: '555123' }, admin);
  assert.strictEqual(paid('lost'), 375); assert.strictEqual(row('lost').state, 'CHARGED');
});

test('unclear charge, then the payment is recorded another way: counted once', () => {
  adminSave('hook', 9); finish('hook'); charge('hook', 375);
  ok('admin.payments.markPaid', { orderId: ord.hook, amount: 375, reference: '777321' }, admin);
  assert.strictEqual(paid('hook'), 375); assert.strictEqual(row('hook').state, 'CHARGED');
  assert.ok(!pays('hook').some((p) => p.status === 'PENDING'));
  fails('admin.cards.resolve', { orderId: ord.hook, charged: true, confirmation: '888' }, admin, 'STATE');
});

test('customer without a card: pays the final amount by link, after approving', () => {
  adminSave('nocard', 9); finish('nocard');
  assert.strictEqual(order('nocard').paymentStatus, 'AWAITING_PAYMENT'); assert.strictEqual(row('nocard').state, 'LINK');
  assert.ok(ok('shop.sale', { saleId }, cust.nocard).order.payUrl.includes('Amount=375'));
  assert.strictEqual(mails('PAYMENT_REQUEST', 'nocard').length, 1);
  noCharge('nocard', 375);
  ok('admin.payments.markPaid', { orderId: ord.nocard, amount: 375 }, admin);
});

test('the sale is completed: the saved cards are deleted', () => {
  assert.ok(rows('PaymentMethods').some((p) => p.token));
  ok('admin.sales.complete', { saleId }, admin); setNow(T0 + 12 * DAY); tick();
  assert.ok(rows('PaymentMethods').every((p) => !p.token && !p.active));
});

test('reading the answers of Nedarim: only an explicit answer counts', () => {
  const p = (j, c) => J(g.NedarimCard.parse(j, c || 200, 375));
  assert.strictEqual(p({ Status: 'OK', TransactionId: 7, Confirmation: '0012345', Amount: '375.00', LastNum: '1234' }).ok, true);
  const no = p({ Status: 'Error', Message: 'סורב' }); assert.ok(!no.ok && !no.uncertain);
  [[null], [{}], [{ Status: 'OK', TransactionId: 7, Confirmation: '', Amount: 375 }], [{ Status: 'OK', TransactionId: 7, Confirmation: '1', Amount: 3 }], [{ Status: 'OK', TransactionId: 7, Confirmation: '1', Amount: 375 }, 502]]
    .forEach((a) => assert.strictEqual(p(...a).uncertain, true, JSON.stringify(a)));
});

test('off by default, and the demo card cannot run in production', () => {
  g.Time.setNow(null);
  [{ ENV: 'dev' }, { ENV: 'prod', CARD_CHARGE_MODE: 'mock' }].forEach((props) => {
    const x = start(props);
    assert.strictEqual(x.Cards.mode(), 'off');
    const t = J(x.Api.handle('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' })).data.token;
    x.Api.handle('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, t);
    const r = J(x.Api.handle('admin.sales.create', { name: 'מכירה', openAt: '2036-12-06T08:00', closeAt: '2036-12-09T20:00', payMode: 'CARD' }, t));
    assert.ok(!r.ok && r.error.message.includes('לא הופעל'), JSON.stringify(r));
    assert.ok(!J(x.Api.handle('shop.card.save', { consent: true }, t)).ok);
  });
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
