/**
 * The client's own company contract (uploaded .docx, fully editable).
 *
 * A document is { header, body, footer, layout }. Hire details live in
 * <span data-field="talent_name">…</span>, so they can be filled in, refreshed when
 * terms change, or turned back into placeholders without touching the client's edits.
 */
const crypto = require('crypto');
const cheerio = require('cheerio');
const sanitizeHtml = require('sanitize-html');
const { SIGNATURE_IMAGE, escapeHtml } = require('./bygContractTemplate');

const CONTRACT_MODES = ['byg', 'both', 'client'];
const REQUIRED_ROLES = { byg: ['client', 'talent', 'byg'], client: ['client', 'talent'] };
const MAX_DOCUMENT_CHARS = 3_000_000;

const FIELDS = {
  contract_date: 'Contract date',
  start_date: 'Start date',
  talent_name: 'Talent name',
  talent_email: 'Talent email',
  role_title: 'Position',
  salary_amount: 'Pay amount',
  currency: 'Currency',
  cadence: 'Pay period',
  client_name: 'Company name',
  id_number: 'CNIC / Passport number',
  reports_to: 'Reports to (line manager)',
  probation_salary: 'Pay during probation',
  probation_length: 'Probation length',
};
/** Come from the hire itself; everything else is typed in by the client. */
const HIRE_FIELDS = ['start_date', 'role_title', 'salary_amount', 'currency', 'cadence', 'client_name', 'probation_salary', 'probation_length'];
/** May be sent as a blank line when the client does not know them yet. */
const OPTIONAL_FIELDS = ['id_number', 'reports_to'];
const BLANK_LINE = '____________________';
const SIGN_FIELDS = {
  client_signature: 'Company signature',
  client_signed_date: 'Company signing date',
  talent_signature: 'Talent signature',
  talent_signed_date: 'Talent signing date',
};

/** Accepted by the client when no BYG contract is part of the hire. */
const PLATFORM_TERMS = {
  version: 1,
  text: [
    'BYG Hires is a platform that connects the client and the talent and handles invoicing and payouts. BYG Hires is not a party to the client’s own contract and is not the employer.',
    'The client pays each billing period in advance through BYG Hires. The platform fee shown at the time of hire is included in that amount.',
    'BYG Hires pays the talent after the matching invoice has been paid.',
    'The client is responsible for the content and legality of its own contract, and for any obligations to the talent that it creates.',
    'BYG Hires is not liable for the quality of work or for disputes between the client and the talent, beyond helping both sides reach a fair resolution.',
  ],
};

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  throw err;
}

// ─── Sanitising ─────────────────────────────────────────────────────────────
const LEN = /^-?\d+(\.\d+)?(px|pt|%|em|in)?$/;
const LENS = /^(-?\d+(\.\d+)?(px|pt|%|em|in)?\s*){1,4}$/;
const COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|[a-z]{3,20})$/i;
const STYLES = {
  'font-family': [/^[\w\s,"'\-]{1,120}$/],
  'font-size': [LEN, /^(x-small|small|medium|large|x-large|xx-large|xxx-large)$/],
  'font-weight': [/^(normal|bold|[1-9]00)$/],
  'font-style': [/^(normal|italic)$/],
  'text-decoration': [/^(none|underline|line-through)( (none|underline|line-through))*$/],
  'text-decoration-line': [/^(none|underline|line-through)$/],
  'text-transform': [/^(none|uppercase|lowercase|capitalize)$/],
  'text-align': [/^(left|right|center|justify|start|end)$/],
  'text-indent': [LEN],
  'line-height': [LEN, /^normal$/],
  'vertical-align': [/^(top|middle|bottom|baseline|sub|super)$/],
  color: [COLOR],
  'background-color': [COLOR],
  margin: [LENS],
  'margin-left': [LEN],
  'margin-right': [LEN],
  'margin-top': [LEN],
  'margin-bottom': [LEN],
  padding: [LENS],
  'padding-left': [LEN],
  'padding-right': [LEN],
  'padding-top': [LEN],
  'padding-bottom': [LEN],
  width: [LEN, /^auto$/],
  height: [LEN, /^auto$/],
  'max-width': [LEN, /^none$/],
  'aspect-ratio': [/^\d+(\.\d+)?( ?\/ ?\d+(\.\d+)?)?$/],
  border: [/^[\w\s#.(),]{1,60}$/],
  'border-collapse': [/^(collapse|separate)$/],
  'break-before': [/^(page|auto)$/],
  // Letterhead images only; the page wrapper clips anything outside it.
  position: [/^(relative|absolute)$/],
  overflow: [/^hidden$/],
  left: [LEN],
  top: [LEN],
};
const SANITIZE = {
  allowedTags: [
    'p', 'div', 'span', 'br', 'hr', 'strong', 'b', 'em', 'i', 'u', 's', 'sub', 'sup', 'a', 'img', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'ul', 'ol', 'li', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
  ],
  allowedAttributes: {
    '*': ['style', 'data-list', 'data-level', 'data-fmts', 'data-starts', 'data-lvltext', 'data-lb', 'data-lr', 'data-field'],
    a: ['href'],
    img: ['src', 'alt', 'style'],
    td: ['colspan', 'rowspan', 'style'],
    th: ['colspan', 'rowspan', 'style'],
  },
  allowedStyles: { '*': STYLES },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['data'] },
  allowProtocolRelative: false,
  // Only embedded raster images: remote ones could change after signing or track readers.
  exclusiveFilter: (f) => f.tag === 'img' && !/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(f.attribs.src || ''),
};

const load = (html) => cheerio.load(html, null, false);

function textNodes($, visit) {
  const walk = (node) => {
    for (const c of [...(node.children || [])]) {
      if (c.type === 'text') visit(c);
      else walk(c);
    }
  };
  walk($.root()[0]);
}

/** Replace {{token}} in text only (never inside attributes). */
function replaceTokens($, names, toHtml) {
  textNodes($, (node) => {
    if (!node.data.includes('{{')) return;
    let hit = false;
    const html = node.data
      .split(/(\{\{\w+\}\})/)
      .map((part) => {
        const name = /^\{\{(\w+)\}\}$/.exec(part)?.[1];
        const out = name && names.includes(name) ? toHtml(name, node) : null;
        if (out == null) return escapeHtml(part);
        hit = true;
        return out;
      })
      .join('');
    if (hit) $(node).replaceWith(html);
  });
}

// ─── Legal numbering ("1.", "1.1.", "(i)") ──────────────────────────────────
function roman(n) {
  const map = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
  let out = '';
  for (const [v, s] of map) while (n >= v) { out += s; n -= v; }
  return out;
}

function formatNumber(n, fmt) {
  if (fmt === 'lowerRoman') return roman(n);
  if (fmt === 'upperRoman') return roman(n).toUpperCase();
  if (fmt === 'lowerLetter' || fmt === 'upperLetter') {
    const s = String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1);
    return fmt === 'upperLetter' ? s.toUpperCase() : s;
  }
  if (fmt === 'decimalZero') return String(n).padStart(2, '0');
  return String(n);
}

/** Keep in step with src/lib/contractNumbering.js (live preview in the editor). */
function renumber($) {
  const lists = new Map();
  $('[data-label]').removeAttr('data-label');
  $('[data-list]').each((_, el) => {
    const a = el.attribs;
    const level = Math.min(Math.max(parseInt(a['data-level'], 10) || 0, 0), 8);
    const fmts = String(a['data-fmts'] || 'decimal').split(',');
    const starts = String(a['data-starts'] || '1').split(',').map((s) => parseInt(s, 10) || 1);
    const counters = lists.get(a['data-list']) || [];
    lists.set(a['data-list'], counters);
    for (let i = 0; i < level; i += 1) if (counters[i] == null) counters[i] = starts[i] ?? 1;
    counters[level] = counters[level] == null ? starts[level] ?? 1 : counters[level] + 1;
    counters.length = level + 1;
    const label = String(a['data-lvltext'] || '').slice(0, 40).replace(/%(\d)/g, (_m, d) => formatNumber(counters[d - 1] ?? 1, fmts[d - 1]));
    if (label) $(el).attr('data-label', label);
  });
}

const clampNum = (v, min, max, fallback) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.min(Math.max(Number(v), min), max) : fallback);

/** Every document that is stored or shown goes through here. */
function sanitizeDocument(input) {
  if (!input || typeof input !== 'object') fail('INVALID_DOCUMENT', 'The contract document is missing');
  const raw = ['header', 'body', 'footer'].map((k) => (typeof input[k] === 'string' ? input[k] : ''));
  if (raw.reduce((n, s) => n + s.length, 0) > MAX_DOCUMENT_CHARS) {
    fail('DOCUMENT_TOO_LARGE', 'This contract is too large. Use smaller images in the Word file and try again.');
  }
  const clean = (html, numbered) => {
    const $ = load(sanitizeHtml(html, SANITIZE));
    $('[data-field]').each((_, el) => {
      if (!FIELDS[el.attribs['data-field']]) $(el).removeAttr('data-field');
    });
    replaceTokens($, Object.keys(FIELDS), (name, node) =>
      $(node).closest('[data-field]').length ? null : `<span data-field="${name}">{{${name}}}</span>`
    );
    if (numbered) renumber($);
    return $.html();
  };
  const l = input.layout || {};
  const doc = {
    header: clean(raw[0], false),
    body: clean(raw[1], true),
    footer: clean(raw[2], false),
    layout: {
      width: clampNum(l.width, 4, 20, 8.5),
      height: clampNum(l.height, 4, 30, 11),
      left: clampNum(l.left, 0, 3, 1),
      right: clampNum(l.right, 0, 3, 1),
      top: clampNum(l.top, 0, 3, 1),
      bottom: clampNum(l.bottom, 0, 3, 1),
    },
  };
  if (load(doc.body).text().replace(/\s+/g, ' ').trim().length < 40) {
    fail('EMPTY_DOCUMENT', 'The contract has almost no text — please check the document');
  }
  return doc;
}

// ─── Hire details ───────────────────────────────────────────────────────────
const longDate = (iso) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? String(iso || '') : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
};

const NUMBER_WORDS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const money = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 }) : '');

/** Same input as the BYG contract's fields, formatted for prose. */
function documentFields(filled, { contractDate = null } = {}) {
  const out = {
    start_date: filled.start_date ? longDate(filled.start_date) : '',
    talent_name: filled.talent_name,
    talent_email: filled.talent_email,
    role_title: filled.role_title,
    salary_amount: money(filled.salary_amount),
    // Without a lower probation rate, the normal pay applies from day one.
    probation_salary: money(filled.probation_salary || filled.salary_amount),
    probation_length: filled.probation_months
      ? `${NUMBER_WORDS[filled.probation_months]} (${filled.probation_months}) month${Number(filled.probation_months) === 1 ? '' : 's'}`
      : '',
    currency: filled.currency,
    cadence: { monthly: 'month', biweekly: 'two weeks', weekly: 'week' }[filled.cadence] || filled.cadence,
    client_name: filled.client_name,
  };
  if (contractDate) out.contract_date = longDate(contractDate);
  return out;
}

function mapParts(document, fn) {
  return { ...document, header: fn(document.header), body: fn(document.body), footer: fn(document.footer) };
}

/** Write values into the field spans. `changed` tells the caller whether the text really moved. */
function applyFields(document, fields, { onlyEmpty = false } = {}) {
  let changed = false;
  const next = mapParts(document, (html) => {
    const $ = load(html);
    $('[data-field]').each((_, el) => {
      const value = fields[el.attribs['data-field']];
      if (value == null || value === '' || $(el).text() === String(value)) return;
      if (onlyEmpty && !/^\s*\{\{\w+\}\}\s*$/.test($(el).text())) return;
      $(el).text(String(value));
      changed = true;
    });
    return $.html();
  });
  return { document: next, changed };
}

/** Fill a document for one hire. The contract date is only set once, so re-filling keeps it. */
function fillForHire(document, filled, contractDate) {
  const { contract_date: date, ...rest } = documentFields(filled, { contractDate });
  return applyFields(applyFields(document, rest).document, { contract_date: date }, { onlyEmpty: true }).document;
}

/** Turn one hire's document back into a reusable template. */
function toTemplateDocument(document) {
  return mapParts(document, (html) => {
    const $ = load(html);
    $('[data-field]').each((_, el) => $(el).text(`{{${el.attribs['data-field']}}}`));
    return $.html();
  });
}

// ─── Rendering ──────────────────────────────────────────────────────────────
const DOCUMENT_CSS = `
@import url('https://fonts.googleapis.com/css2?family=Open+Sans:ital,wght@0,300;0,400;0,700;1,300;1,400;1,700&display=swap');
.cc-doc{display:table;table-layout:fixed;width:100%;max-width:var(--cc-w,8.5in);margin:0 auto;background:#fff;color:#000;font-family:'Open Sans',Arial,sans-serif;font-size:11pt;border-collapse:collapse}
.cc-head,.cc-foot{break-inside:avoid}.cc-head{display:table-header-group}.cc-main{display:table-row-group}.cc-foot{display:table-footer-group}
.cc-row{display:table-row}.cc-cell{display:table-cell;position:relative;overflow:hidden;overflow-wrap:break-word}
.cc-main .cc-cell{padding:var(--cc-t,0) var(--cc-r,1in) .4in var(--cc-l,1in)}
.cc-foot .cc-cell{padding:0 var(--cc-r,1in);height:var(--cc-b,.6in);vertical-align:top}
.cc-doc p{margin-top:0;margin-bottom:0}.cc-doc img{display:inline-block}
.cc-doc ul{list-style:disc;padding-left:1.5em}.cc-doc ol{list-style:decimal;padding-left:1.5em}
.cc-doc [data-label]::before{content:attr(data-label);display:inline-block;min-width:1.6em;margin-right:.5em;text-indent:0}
.cc-doc [data-lr]::before{width:3.4em;margin-left:-3.4em;margin-right:1.15em;text-align:right;white-space:nowrap}
.cc-doc [data-lb]::before{font-weight:700}
.cc-sign{display:inline-block;min-width:14em;border-bottom:1px solid #000;text-indent:0;line-height:1.3;vertical-align:bottom}
.cc-sign img{height:56px;max-width:16em;object-fit:contain}
.cc-sign i{font-family:Georgia,serif;font-size:20px}
.cc-meta{display:block;font-size:8pt;color:#555;text-indent:0;font-weight:400;font-style:normal}
.cc-sigs{margin-top:28px;padding-top:14px;border-top:1px solid #000;break-inside:avoid}
.cc-sigs div{display:inline-block;width:47%;margin-right:2%;vertical-align:top}
@media screen and (max-width:640px){.cc-main .cc-cell{padding-left:1rem;padding-right:1rem}.cc-doc p{text-indent:0!important}.cc-doc [data-lr]::before{width:auto;margin-left:0;margin-right:.5em}}
@media print{.cc-doc{max-width:none}}
`.trim();

const ROLE_LABEL = { client: 'For the company', talent: 'Talent' };

function signatureHtml(sig) {
  if (!sig) return '<span class="cc-sign">&nbsp;</span>';
  const data = String(sig.signatureData || '');
  const mark = SIGNATURE_IMAGE.test(data) ? `<img src="${data}" alt="Signature">` : `<i>${escapeHtml(data)}</i>`;
  const when = String(sig.signedAt || '').slice(0, 19).replace('T', ' ');
  return `<span class="cc-sign">${mark}</span><span class="cc-meta">Signed electronically by ${escapeHtml(sig.signerEmail)} · ${escapeHtml(when)} UTC</span>`;
}

/** Full contract HTML, with signatures placed on the document's own signature lines. */
function renderDocument(document, signatures = []) {
  const by = (role) => signatures.find((s) => s.role === role && s.signedAt) || null;
  const placed = new Set();
  const part = (html) => {
    const $ = load(html || '');
    replaceTokens($, Object.keys(SIGN_FIELDS), (name) => {
      const role = name.startsWith('client') ? 'client' : 'talent';
      if (name.endsWith('_signature')) {
        placed.add(role);
        return signatureHtml(by(role));
      }
      const sig = by(role);
      return sig ? escapeHtml(longDate(String(sig.signedAt).slice(0, 10))) : '_____________________';
    });
    return $.html();
  };
  const header = part(document.header);
  let body = part(document.body);
  const footer = part(document.footer);
  const missing = REQUIRED_ROLES.client.filter((r) => !placed.has(r));
  if (missing.length) {
    body += `<div class="cc-sigs">${missing.map((r) => `<div><p>${ROLE_LABEL[r]}</p>${signatureHtml(by(r))}</div>`).join('')}</div>`;
  }
  const l = document.layout;
  const vars = `--cc-w:${l.width}in;--cc-l:${l.left}in;--cc-r:${l.right}in;--cc-t:${l.top}in;--cc-b:${Math.min(l.bottom, 0.8)}in`;
  const row = (cls, html) => `<div class="${cls}"><div class="cc-row"><div class="cc-cell">${html}</div></div></div>`;
  return (
    `<style>${DOCUMENT_CSS}\n@page{size:${l.width}in ${l.height}in;margin:0}</style>` +
    `<article class="cc-doc" style="${vars}">${header ? row('cc-head', header) : ''}${row('cc-main', body)}${row('cc-foot', footer)}</article>`
  );
}

/** Fingerprint of exactly what is signed: every word, image and the page layout. */
function documentHash(document) {
  const { header, body, footer, layout } = document;
  const l = ['width', 'height', 'left', 'right', 'top', 'bottom'].map((k) => layout?.[k]);
  return crypto.createHash('sha256').update(JSON.stringify([header, body, footer, l])).digest('hex');
}

/** Placeholders that would reach the talent unfilled. */
function unfilledFields(document) {
  const text = load(`${document.header}${document.body}${document.footer}`).text();
  return [...new Set([...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).filter((n) => !SIGN_FIELDS[n]))];
}

/** Clean + check a document that is about to be sent for signing. */
function prepareForSigning(input) {
  const blanks = Object.fromEntries(OPTIONAL_FIELDS.map((n) => [n, BLANK_LINE]));
  const { document } = applyFields(sanitizeDocument(input), blanks, { onlyEmpty: true });
  const left = unfilledFields(document);
  if (left.length) {
    fail('UNFILLED_FIELDS', `Fill in or remove these placeholders first: ${left.map((n) => FIELDS[n] || `{{${n}}}`).join(', ')}`);
  }
  return document;
}

/**
 * Pay, role or dates changed on the hire: carry them into the company contract(s) too.
 * Throws when a fully signed one already states the old terms.
 */
function planTermSync(contracts, changedFilled) {
  return contracts
    .filter((c) => c.kind === 'client' && c.status !== 'void')
    .map((contract) => {
      const old = contract.filledFields || {};
      const fields = documentFields(changedFilled);
      if ('salary_amount' in changedFilled || 'probation_salary' in changedFilled) {
        fields.probation_salary = money(
          (changedFilled.probation_salary ?? old.probation_salary) || changedFilled.salary_amount || old.salary_amount
        );
      }
      return { contract, ...applyFields(contract.document, fields) };
    })
    .filter(({ contract, changed }) => {
      if (contract.status !== 'signed') return true;
      if (changed) fail('CONTRACT_LOCKED', 'The company contract for this hire is already fully signed with the current terms, so they cannot be changed');
      return false;
    });
}

/** Invoices follow the hire details, so the contract may not state a different pay in its pay fields. */
function assertPayMatches(document, filled) {
  const want = documentFields(filled);
  const squash = (s) => String(s).replace(/[\s,]+/g, '');
  const $ = load(`${document.header || ''}${document.body || ''}${document.footer || ''}`);
  $('[data-field]').each((_, el) => {
    const name = el.attribs['data-field'];
    const text = $(el).text();
    if (!['salary_amount', 'probation_salary', 'currency'].includes(name) || !want[name] || !text.trim() || text.includes('{{')) return;
    if (squash(text) !== squash(want[name])) {
      fail(
        'PAY_MISMATCH',
        `“${FIELDS[name]}” says ${text.trim().slice(0, 40)} in your contract, but the hire details say ${want[name]}. Invoices follow the hire details, so change the pay there instead.`
      );
    }
  });
}

/** The signer must be signing the version they were shown. */
function assertSameDocument(contract, documentHashSeen) {
  if (!documentHashSeen || documentHashSeen !== contract.docHash) {
    fail('CONTRACT_CHANGED', 'This contract was changed after you opened it. Reload the page and read it again before signing.');
  }
}

/** What leaves the API: the editable source stays server-side. */
function publicContract(contract) {
  if (!contract) return contract;
  const { document, ...rest } = contract;
  return { ...rest, kind: contract.kind || 'byg' };
}

/**
 * A hire goes active only when each contract that was sent is fully signed.
 * Signed contracts of the same kind supersede one another (renewals).
 */
function hireIsFullySigned(contractMode, contracts) {
  const live = contracts.filter((c) => c.status !== 'void');
  const kinds = new Set(live.map((c) => c.kind || 'byg'));
  if (contractMode === 'both') ['byg', 'client'].forEach((k) => kinds.add(k));
  if (contractMode === 'client') kinds.add('client');
  return kinds.size > 0 && [...kinds].every((k) => live.some((c) => (c.kind || 'byg') === k && c.status === 'signed'));
}

module.exports = {
  CONTRACT_MODES,
  REQUIRED_ROLES,
  FIELDS,
  HIRE_FIELDS,
  SIGN_FIELDS,
  PLATFORM_TERMS,
  DOCUMENT_CSS,
  sanitizeDocument,
  documentFields,
  applyFields,
  fillForHire,
  toTemplateDocument,
  planTermSync,
  assertPayMatches,
  assertSameDocument,
  publicContract,
  renderDocument,
  documentHash,
  unfilledFields,
  prepareForSigning,
  hireIsFullySigned,
};
