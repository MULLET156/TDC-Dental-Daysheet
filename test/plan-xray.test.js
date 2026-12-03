'use strict';
// Plan BWX / FMX (CONTRACT §4, TDC-Office-Plan #285): the Daysheet's one write, through the
// gateway's plan_xray action. Invented people; the action is a fake here.
const test = require('node:test');
const assert = require('node:assert');
const { startFakeGateway, startModule, call, close, TODAY } = require('./helpers');

let gw; let mod; let plain; const done = [];
test.before(async () => {
  gw = await startFakeGateway();
  mod = await startModule({
    gateway: gw,
    wrapClient: (c) => ({
      ...c,
      async action(name, body) {
        done.push({ name, body });
        if (body.code === 'D9999') throw Object.assign(new Error('not allowed'), { status: 403 });
        if (body.code === 'D0272') throw Object.assign(new Error('already planned'), { status: 409 });
        return { ProcNum: 1, AptNum: body.AptNum, procCode: body.code };
      },
    }),
  });
  plain = await startModule({ gateway: gw }); // core without gateway actions: no buttons
});
test.after(async () => { await close(mod.app); await close(plain.app); await close(gw); });

const form = (extra = {}) => ({ patient: '9002', apt: '502', date: TODAY, code: 'D0274', back: `/day?date=${TODAY}`, ...extra });

test('Plan buttons show for x-rays to add on a scheduled appointment, on the panel and the huddle', async () => {
  const d = await call(mod.port, 'GET', `/day?date=${TODAY}`);
  assert.match(d.text, /<form method="post" action="\/m\/daysheet\/plan-xray" class="tdc-noprint" data-confirm="Plan BWX for B. Sampleton on the 9:30 am appointment/);
  assert.match(d.text, /<option value="D0274">4 BWX \(D0274\)<\/option><option value="D0272">2 BWX \(D0272\)<\/option>/, 'adults: 4 BWX first');
  assert.doesNotMatch(d.text, /name="apt" value="501"/, 'no button for a finished visit');
  const h = await call(mod.port, 'GET', `/huddle?date=${TODAY}`);
  assert.match(h.text, /name="back" value="\/huddle\?date=2026-11-16"/);
  const old = await call(plain.port, 'GET', `/day?date=${TODAY}`);
  assert.doesNotMatch(old.text, /plan-xray/, 'hidden until the gateway client has actions');
});

test('no JavaScript: first post asks to confirm, and changes nothing', async () => {
  const before = done.length;
  const r = await call(mod.port, 'POST', '/plan-xray', { form: form() });
  assert.equal(r.status, 200);
  assert.match(r.text, /Plan D0274\?/);
  assert.match(r.text, /B\. Sampleton/);
  assert.match(r.text, /name="confirm" value="yes"/);
  assert.equal(done.length, before);
});

test('confirmed: calls plan_xray once and returns to the page with a notice', async () => {
  const before = done.length;
  const r = await call(mod.port, 'POST', '/plan-xray', { form: form({ confirm: 'yes' }) });
  assert.equal(r.status, 303);
  assert.equal(r.headers.location, `/m/daysheet/day?date=${TODAY}&planned=D0274`);
  assert.deepEqual(done.slice(before), [{ name: 'plan_xray', body: { PatNum: 9002, AptNum: 502, code: 'D0274' } }]);
  const back = await call(mod.port, 'GET', `/day?date=${TODAY}&planned=D0274`);
  assert.match(back.text, /<strong>Planned D0274\.<\/strong>/);
  assert.ok(mod.logs.some((l) => /"event":"plan_xray","ok":true/.test(l)));
  assert.ok(!mod.logs.some((l) => /9002|Sampleton/.test(l)), 'no PatNum or name in the logs');
});

test('the gateway says no: forbidden and already planned come back as plain notices', async () => {
  let r = await call(mod.port, 'POST', '/plan-xray', { form: form({ code: 'D9999', confirm: 'yes' }) });
  assert.match(r.headers.location, /plan_error=forbidden$/);
  r = await call(mod.port, 'POST', '/plan-xray', { form: form({ code: 'D0272', confirm: 'yes' }) });
  assert.match(r.headers.location, /plan_error=conflict$/);
  const back = await call(mod.port, 'GET', `/day?date=${TODAY}&plan_error=conflict`);
  assert.match(back.text, /already planned for this patient\. Nothing was changed\./);
});

test('bad input and odd back links are refused; other writes stay 405', async () => {
  let r = await call(mod.port, 'POST', '/plan-xray', { form: form({ code: 'drop table', confirm: 'yes' }) });
  assert.match(r.headers.location, /plan_error=bad_input$/);
  r = await call(mod.port, 'POST', '/plan-xray', { form: form({ back: '//evil.example/x', confirm: 'yes' }) });
  assert.equal(r.headers.location, '/m/daysheet/?planned=D0274', 'back link must stay inside the module');
  r = await call(mod.port, 'POST', '/day', { form: {} });
  assert.equal(r.status, 405);
  const old = await call(plain.port, 'POST', '/plan-xray', { form: form({ confirm: 'yes' }) });
  assert.match(old.headers.location, /plan_error=not_available$/);
});

test('unsigned posts are refused', async () => {
  const r = await call(mod.port, 'POST', '/plan-xray', { form: form({ confirm: 'yes' }), sign: false });
  assert.ok(r.status === 401 || r.status === 403, String(r.status));
});
