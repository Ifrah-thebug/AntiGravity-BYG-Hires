/**
 * The client's own company contract, end to end over HTTP. Runs against both the
 * in-memory store and the Supabase store (on a fake client) so they cannot drift apart.
 */
process.env.WORKFORCE_DEFAULT_FEE_PERCENT = '10';

const { createFakeSupabase } = require('./helpers/fakeSupabase');
const { contractDocx } = require('./helpers/docxFixture');

jest.mock('../src/middleware/requireUser', () => ({
  requireUser: (req, res, next) => {
    const email = req.headers['x-test-user'];
    if (!email) return res.status(401).json({ error: 'Authorization required.' });
    req.user = { id: `user-${email}`, email };
    return next();
  },
}));
jest.mock('../src/middleware/requireAdmin', () => ({
  supabaseAdmin: new Proxy({}, { get: (_, key) => global.__fakeDb?.[key] }),
  requireAdmin: (req, res, next) => {
    req.adminUser = { email: 'ops@byghires.com' };
    next();
  },
}));
jest.mock('../src/services/workforce/notify');
jest.mock('express-rate-limit', () => () => (req, res, next) => next()); // many hires per minute here

const express = require('express');
const request = require('supertest');
const workforce = require('../src/services/workforceService');
const notify = require('../src/services/workforce/notify');
const cc = require('../src/services/workforce/clientContract');
const { createMemoryStore } = require('../src/services/workforce/engine');
const { BYG_CONTRACT_HTML, BYG_CONTRACT_REQUIRED_FIELDS } = require('../src/services/workforce/bygContractTemplate');
const { importDocx } = require('../src/services/workforce/docxImport');

const CLIENT = 'ceo@acme.com';
const RIVAL = 'boss@rival.com';
const TALENT = 'alex@example.com';
const as = (email) => ({ 'x-test-user': email });

function useMemory() {
  process.env.NODE_ENV = 'test';
  const store = createMemoryStore();
  store.talentProfiles.push({ id: 'p-alex', userId: 'u-alex', email: TALENT, name: 'Alex Khan', jobTitle: 'Support lead' });
  for (const email of [CLIENT, RIVAL]) store.clients.push({ id: `c-${email}`, userId: `user-${email}`, email, name: `Co ${email}`, activated: true });
  workforce.resetMemoryStore(store);
}

function useSupabase() {
  process.env.NODE_ENV = 'development'; // selects db.js
  global.__fakeDb = createFakeSupabase({
    tables: {
      profiles: [{ id: 'p-alex', user_id: 'u-alex', email: TALENT, name: 'Alex Khan', job_title: 'Support lead', directory_status: 'approved' }],
      clients: [CLIENT, RIVAL].map((email) => ({ id: `c-${email}`, user_id: `user-${email}`, email, name: `Co ${email}`, account_confirmed_at: '2026-01-01' })),
      wf_contract_templates: [{ id: 't1', active: true, version: 2, body_html: BYG_CONTRACT_HTML, required_fields: BYG_CONTRACT_REQUIRED_FIELDS }],
    },
  });
}

describe('importing a Word contract', () => {
  let doc;
  let result;
  beforeAll(async () => {
    result = await importDocx(await contractDocx());
    doc = cc.sanitizeDocument(result.document);
  });

  test('keeps the letterhead, numbering and formatting', () => {
    expect(doc.header).toMatch(/<img src="data:image\/png;base64,/);
    expect(doc.header).toContain('position:absolute');
    expect([...doc.body.matchAll(/data-label="([^"]+)"/g)].map((m) => m[1])).toEqual(['1.', '1.1.', '2.', '2.1.', '(i)', '(ii)', '2.2.', '2.3.']);
    expect(doc.body).toMatch(/font-size:17pt[^>]*text-align:center/);
  });

  test('recognises blanks, pay and signature lines', () => {
    expect(result.fields.sort()).toEqual([
      'client_signature', 'contract_date', 'id_number', 'probation_length', 'probation_salary', 'role_title', 'salary_amount', 'start_date', 'talent_name', 'talent_signature',
    ]);
    const text = doc.body.replace(/<[^>]+>/g, '');
    expect(text).toContain('receive {{currency}} {{probation_salary}} per {{cadence}}.');
    expect(text).toContain('probationary period of {{probation_length}}, which may be extended by three (3) months');
    expect(text).toContain('increase to {{currency}} {{salary_amount}} per {{cadence}}, plus a travel allowance of PKR 5,000 per month.');
  });

  test('rejects files that are not Word documents', async () => {
    await expect(importDocx(Buffer.from('%PDF-1.7 hello'))).rejects.toMatchObject({ code: 'INVALID_DOCX' });
  });
});

describe('document safety', () => {
  const long = 'This is a contract clause with enough words to count as real text.';
  const clean = (body) => cc.sanitizeDocument({ body: `<p>${long}</p>${body}` }).body;

  test('strips scripts, handlers, remote images and page-covering styles', () => {
    const out = clean(
      '<script>x()</script><img src=x onerror=alert(1)><img src="https://evil.com/t.png"><img src="data:image/svg+xml;base64,AAAA">' +
        '<p style="position:fixed;background-image:url(//evil.com);color:red" onclick="x()">hi</p><a href="javascript:x()">a</a><style>*{display:none}</style><iframe src="//e"></iframe>'
    );
    expect(out).not.toMatch(/script|onerror|onclick|evil|svg|fixed|url\(|<style|iframe|<img/);
    expect(out).toContain('color:red');
  });

  test('hire values are escaped, and signatures never land inside an attribute', () => {
    const doc = cc.sanitizeDocument({ body: `<p>${long} {{talent_name}}</p><p data-lvltext="{{talent_signature}}">{{talent_signature}}</p>` });
    const { document } = cc.applyFields(doc, { talent_name: '<img src=x onerror=1>' });
    expect(document.body).toContain('&lt;img src=x');
    const html = cc.renderDocument(document, [{ role: 'talent', signedAt: '2026-01-01T00:00:00Z', signatureData: '"><script>', signerEmail: TALENT }]);
    expect(html).not.toContain('<script>');
    expect(html).toContain('data-lvltext="{{talent_signature}}"');
  });

  test('refreshing terms keeps manual edits', () => {
    const doc = cc.sanitizeDocument({ body: `<p>${long} Role: {{role_title}}.</p>` });
    const first = cc.fillForHire(doc, { role_title: 'Agent' }, '2026-01-01');
    const edited = { ...first, body: `${first.body}<p>My new clause.</p>` };
    const again = cc.fillForHire(edited, { role_title: 'Lead' }, '2026-01-01');
    expect(again.body).toContain('>Lead</span>');
    expect(again.body).toContain('My new clause.');
    expect(cc.toTemplateDocument(again).body).toContain('{{role_title}}');
  });
});

describe.each([['memory store', useMemory], ['supabase store', useSupabase]])('company contracts on the %s', (_name, setup) => {
  let server;
  let docx;

  beforeAll(async () => {
    docx = await contractDocx();
  });
  beforeEach(() => {
    setup();
    server = express();
    server.use(express.json({ limit: '4mb' }));
    server.use('/api/workforce', require('../src/routes/workforce'));
  });
  afterAll(() => {
    process.env.NODE_ENV = 'test';
  });

  const call = (method, path, who, body) => request(server)[method](`/api/workforce${path}`).set(as(who)).send(body);
  const TERMS = { talentId: 'p-alex', salaryAmount: 3000, startDate: '2026-12-01', roleTitle: 'Support lead' };

  async function saveTemplate() {
    const up = await request(server).post('/api/workforce/me/contract-template/import').set(as(CLIENT)).attach('file', docx, 'Our Contract.docx');
    expect(up.status).toBe(200);
    const saved = await call('put', '/me/contract-template', CLIENT, up.body);
    expect(saved.body.template.name).toBe('Our Contract');
  }

  async function hire(contractMode, { terms = {}, probation = '2,700', ...extra } = {}) {
    await saveTemplate();
    const draft = (await call('post', '/me/contract-draft', CLIENT, { ...TERMS, ...terms })).body.document;
    expect(draft.body).toContain('Alex Khan');
    expect(draft.body).toContain('1 December 2026');
    expect(draft.body.replace(/<[^>]+>/g, '')).toContain('increase to USD 2,700 per month');
    expect(draft.body.replace(/<[^>]+>/g, '')).toContain(`receive USD ${probation} per month`); // same as the salary unless set
    draft.body = draft.body.replace('First duty', 'Answer the hotline').replace(/<p[^>]*>(?=[^<]*COMMENCEMENT|<strong>COMMENCEMENT)/, '<p>Extra clause for Alex.</p>$&');
    return call('post', '/me/hire', CLIENT, { ...TERMS, ...terms, contractMode, clientDocument: draft, ...extra });
  }

  async function mine(who) {
    const { contracts, engagements } = (await call('get', '/me/engagements', who)).body;
    return { engagement: engagements[0], byg: contracts.find((c) => c.kind === 'byg'), own: contracts.find((c) => c.kind === 'client') };
  }

  const sign = (contract, role, extra = {}) =>
    call('post', `/contracts/${contract.id}/sign`, role === 'client' ? CLIENT : TALENT, {
      role,
      signatureData: `${role} name`,
      consent: true,
      documentHash: contract.docHash,
      ...extra,
    });
  const bygSign = (contract) => request(server).post(`/api/workforce/admin/contracts/${contract.id}/sign`).send({ signatureData: 'BYG Ops', consent: true });

  test('both contracts: active and invoiced once, only after both are fully signed', async () => {
    expect((await hire('both')).status).toBe(201);
    const { byg, own } = await mine(TALENT);
    expect(own.renderedHtml).toContain('Answer the hotline');
    expect(own.renderedHtml).toContain('Extra clause for Alex.');
    expect(own.document).toBeUndefined();
    expect(own.renderedHtml).toContain('____________________</span>'); // ID number not known yet

    await sign(byg, 'client');
    await sign(byg, 'talent');
    const b = await bygSign(byg);
    expect(b.body.contract).toMatchObject({ status: 'signed', activated: false });
    expect(b.body.invoice).toBeNull();
    expect((await mine(CLIENT)).engagement.status).toBe('contracted');
    expect((await request(server).post(`/api/workforce/admin/engagements/${byg.engagementId}/status`).send({ status: 'active' })).body.code).toBe('CONTRACT_REQUIRED');

    await sign(own, 'talent');
    const last = await sign(own, 'client');
    expect(last.body.contract).toMatchObject({ status: 'signed', activated: true });
    expect(last.body.invoice.periodIndex).toBe(0);
    const after = await mine(TALENT);
    expect(after.engagement.status).toBe('active');
    expect(after.own.renderedHtml).toContain('talent name');
    expect((await call('get', '/me/invoices', CLIENT)).body.invoices).toHaveLength(1);
    expect(notify.engagementActive).toHaveBeenCalledTimes(1);
  });

  test('client contract only: needs accepted platform terms, no BYG signature', async () => {
    expect((await hire('client')).body.code).toBe('PLATFORM_TERMS_REQUIRED');
    expect((await mine(CLIENT)).engagement).toBeUndefined();
    const res = await hire('client', { acceptPlatformTerms: true, platformTermsVersion: 1 });
    expect(res.status).toBe(201);
    expect(res.body.engagement.platformTerms).toMatchObject({ version: 1, acceptedBy: CLIENT });
    const { byg, own } = await mine(CLIENT);
    expect(byg).toBeUndefined();
    expect((await bygSign(own)).body.code).toBe('INVALID_ROLE');
    await sign(own, 'client');
    expect((await sign(own, 'talent')).body.contract).toMatchObject({ activated: true });
    expect(notify.awaitingBygSignature).not.toHaveBeenCalled();
  });

  test('client signs while hiring: every contract reaches the talent already signed', async () => {
    const signature = { signatureData: 'Jane Boss', consent: true };
    for (const [bad, code] of [[{ ...signature, consent: false }, 'CONSENT_REQUIRED'], [{ ...signature, signatureData: ' ' }, 'SIGNATURE_REQUIRED']]) {
      expect((await hire('both', bad)).body.code).toBe(code);
    }
    expect((await mine(CLIENT)).engagement).toBeUndefined(); // nothing half-made
    expect(notify.contractReady).not.toHaveBeenCalled();

    const res = await hire('both', signature);
    expect([res.status, res.body.clientSigned]).toEqual([201, true]);
    expect(res.body.clientContract.document).toBeUndefined();
    expect(notify.contractReady).toHaveBeenCalledWith(expect.anything(), { clientSigned: true });
    const { byg, own } = await mine(TALENT);
    for (const c of [byg, own]) {
      expect(c.status).toBe('partially_signed');
      expect(c.renderedHtml).toContain('Jane Boss');
      expect(c.signatures.filter((s) => s.signedAt).map((s) => s.role)).toEqual(['client']);
    }
    await sign(byg, 'talent');
    expect(notify.awaitingBygSignature).toHaveBeenCalledTimes(1);
    await sign(own, 'talent');
    expect((await bygSign(byg)).body.contract.activated).toBe(true);
  });

  test('editing after a signature clears it, and nobody can sign a version they did not see', async () => {
    await hire('both');
    const { byg, own } = await mine(TALENT);
    await sign(byg, 'talent');
    await sign(own, 'talent');
    const open = (await call('get', `/me/contracts/${own.id}/document`, CLIENT)).body;
    const document = { ...open.document, body: `${open.document.body}<p>A brand new clause.</p>` };
    const saved = await call('put', `/me/contracts/${own.id}/document`, CLIENT, { document, documentHash: open.documentHash });
    expect(saved.body).toMatchObject({ changed: true, clearedRoles: ['talent'], contract: { status: 'ready_to_sign' } });
    expect(notify.companyContractUpdated).toHaveBeenCalledTimes(1);

    expect((await sign(own, 'talent')).body.code).toBe('CONTRACT_CHANGED');
    expect((await call('put', `/me/contracts/${own.id}/document`, CLIENT, { document, documentHash: open.documentHash })).body.code).toBe('CONTRACT_CHANGED');
    const now = await mine(TALENT);
    expect(now.own.renderedHtml).toContain('A brand new clause.');
    expect(now.byg.signatures.filter((s) => s.signedAt)).toHaveLength(1); // the BYG signature stands
    await sign(now.own, 'talent');
    await sign(now.own, 'client');
    const locked = await call('put', `/me/contracts/${own.id}/document`, CLIENT, { document, documentHash: now.own.docHash });
    expect(locked.body.code).toBe('CONTRACT_LOCKED');
  });

  test('changed terms on the BYG contract carry into the company contract', async () => {
    await hire('both');
    const { byg, own } = await mine(CLIENT);
    await sign(own, 'talent');
    expect((await call('patch', `/me/contracts/${own.id}/terms`, CLIENT, { roleTitle: 'X' })).body.code).toBe('USE_BYG_CONTRACT');
    const res = await call('patch', `/me/contracts/${byg.id}/terms`, CLIENT, { roleTitle: 'Team manager' });
    expect(res.body.clearedRoles).toEqual(['talent']);
    let now = await mine(CLIENT);
    expect(now.own.renderedHtml).toContain('Team manager');
    expect(now.own.renderedHtml).toContain('Extra clause for Alex.');
    expect(now.byg.renderedHtml).toContain('Team manager');

    await sign(now.own, 'talent');
    await sign(now.own, 'client');
    expect((await call('patch', `/me/contracts/${byg.id}/terms`, CLIENT, { roleTitle: 'Other' })).body.code).toBe('CONTRACT_LOCKED');
    now = await mine(CLIENT);
    expect(now.engagement.roleTitle).toBe('Team manager');
  });

  test('lower probation pay is in both contracts and billed first', async () => {
    const plain = (html) => html.replace(/<[^>]+>/g, '');
    const res = await hire('both', { terms: { probationAmount: 2000, probationMonths: 3 }, probation: '1,800' });
    expect(res.status).toBe(201);
    let { byg, own } = await mine(CLIENT);
    expect(plain(own.renderedHtml)).toContain('probationary period of three (3) months');
    expect(plain(byg.renderedHtml)).toContain('The first 3 months, from 2026-12-01 to 2027-02-28');
    expect(plain(byg.renderedHtml)).toContain('rate is 1800 USD');
    expect(byg.status).toBe('ready_to_sign');

    // Changing it later updates both; a pay change alone keeps the probation pay.
    const terms = (body) => call('patch', `/me/contracts/${byg.id}/terms`, CLIENT, body);
    expect((await terms({ probationAmount: 9000 })).body.code).toBe('INVALID_PROBATION');
    expect((await terms({ salaryAmount: 4000 })).status).toBe(200);
    expect(plain((await mine(CLIENT)).own.renderedHtml)).toContain('receive USD 1,800 per month');
    expect((await terms({ salaryAmount: 3000, probationAmount: 1000, probationMonths: 2 })).status).toBe(200);
    ({ byg, own } = await mine(CLIENT));
    expect(plain(own.renderedHtml)).toContain('period of two (2) months');
    expect(plain(own.renderedHtml)).toContain('receive USD 900 per month');
    expect(plain(byg.renderedHtml)).toContain('rate is 900 USD');

    await sign(byg, 'client');
    await sign(byg, 'talent');
    await bygSign(byg);
    await sign(own, 'client');
    await sign(own, 'talent');
    await workforce.runBilling({ asOf: '2027-02-01', leadDays: 0 });
    const { engagement } = await mine(CLIENT);
    const invoices = await workforce.listInvoices({ engagementId: engagement.id });
    const totals = invoices.sort((a, b) => a.periodIndex - b.periodIndex).map((i) => i.total);
    expect(totals).toEqual([1000, 1000, 3000]);
  });

  test('removing probation pay restores the normal pay in both contracts', async () => {
    await hire('both', { terms: { probationAmount: 2000 }, probation: '1,800' });
    const { byg } = await mine(CLIENT);
    expect((await call('patch', `/me/contracts/${byg.id}/terms`, CLIENT, { probationAmount: '' })).status).toBe(200);
    const now = await mine(CLIENT);
    expect(now.own.renderedHtml.replace(/<[^>]+>/g, '')).toContain('receive USD 2,700 per month');
    expect(now.byg.renderedHtml).not.toContain('Probation.');
    expect(now.byg.status).toBe('ready_to_sign');
  });

  test('a contract that states different pay than the hire is refused', async () => {
    await saveTemplate();
    const { document } = (await call('post', '/me/contract-draft', CLIENT, TERMS)).body;
    document.body = document.body.replace(/(data-field="probation_salary"[^>]*>)2,700/, '$11,500');
    const res = await call('post', '/me/hire', CLIENT, { ...TERMS, contractMode: 'both', clientDocument: document });
    expect(res.body.code).toBe('PAY_MISMATCH');
    expect((await mine(CLIENT)).engagement).toBeUndefined();
  });

  test('one client cannot see or edit another’s contract; talent cannot edit', async () => {
    await hire('both');
    const { own } = await mine(CLIENT);
    expect((await call('get', '/me/contract-template', RIVAL)).body.template).toBeNull();
    expect((await call('get', `/me/contracts/${own.id}/document`, RIVAL)).status).toBe(404);
    expect((await call('put', `/me/contracts/${own.id}/document`, RIVAL, { document: {}, documentHash: own.docHash })).status).toBe(404);
    expect((await call('put', `/me/contracts/${own.id}/document`, TALENT, { document: {}, documentHash: own.docHash })).status).toBe(403);
  });

  test('unfilled placeholders are refused before anyone is emailed', async () => {
    await saveTemplate();
    const t = (await call('get', '/me/contract-template', CLIENT)).body.template;
    const res = await call('post', '/me/hire', CLIENT, { ...TERMS, contractMode: 'both', clientDocument: t.document });
    expect(res.body.code).toBe('UNFILLED_FIELDS');
    expect((await mine(CLIENT)).engagement).toBeUndefined();
    expect(notify.contractReady).not.toHaveBeenCalled();
  });

  test('uploading only previews: nothing is saved until the client saves', async () => {
    const up = await request(server).post('/api/workforce/me/contract-template/import').set(as(CLIENT)).attach('file', docx, 'Our Contract.docx');
    expect(up.body.document.body).toContain('{{talent_name}}');
    expect((await call('get', '/me/contract-template', CLIENT)).body.template).toBeNull();
  });

  test('a plain BYG hire works as before', async () => {
    expect((await call('post', '/me/hire', CLIENT, TERMS)).status).toBe(201);
    const { byg, own } = await mine(CLIENT);
    expect(own).toBeUndefined();
    await sign(byg, 'client');
    await sign(byg, 'talent');
    expect((await bygSign(byg)).body.contract.activated).toBe(true);
  });
});
