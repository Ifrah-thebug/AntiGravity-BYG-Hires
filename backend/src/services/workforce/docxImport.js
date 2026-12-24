/**
 * Word (.docx) → editable contract document.
 *
 * Returns { header, body, footer, layout } HTML fragments plus warnings. Unlike generic
 * converters this keeps the letterhead (page header images), fonts and legal numbering.
 * Output is NOT trusted: callers must pass it through sanitizeDocument().
 */
const JSZip = require('jszip');
const { DOMParser } = require('@xmldom/xmldom');
const sharp = require('sharp');

const MAX_UNZIPPED = 60 * 1024 * 1024;
const PX_PER_TWIP = 96 / 1440;
const EMU_PER_PX = 9525;
/** Natural line height of common fonts, so Word "1.15 lines" looks the same in CSS. */
const LINE_FACTOR = { 'Open Sans': 1.362, Arial: 1.15, 'Times New Roman': 1.15, Calibri: 1.22, Cambria: 1.17, Roboto: 1.172 };

function fail(message) {
  const err = new Error(message);
  err.code = 'INVALID_DOCX';
  throw err;
}

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const round = (n, d = 2) => Number(Number(n).toFixed(d));

// ─── XML helpers ────────────────────────────────────────────────────────────
const kids = (node, name) => {
  const out = [];
  for (let c = node?.firstChild; c; c = c.nextSibling) if (c.nodeType === 1 && (!name || c.nodeName === name)) out.push(c);
  return out;
};
const kid = (node, name) => kids(node, name)[0] || null;
const path = (node, ...names) => names.reduce((n, name) => (n ? kid(n, name) : null), node);
const attr = (node, name) => (node && node.hasAttribute(name) ? node.getAttribute(name) : null);
const val = (node, name) => attr(kid(node, name), 'w:val');
const num = (v, fallback = 0) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : fallback);
const all = (node, name) => (node ? Array.from(node.getElementsByTagName(name)) : []);

function parseXml(text) {
  if (/<!DOCTYPE/i.test(text)) fail('This Word file contains unsupported content.');
  return new DOMParser({ onError: () => {} }).parseFromString(text, 'text/xml');
}

function toggle(rPr, name) {
  const el = kid(rPr, name);
  if (!el) return undefined;
  return !['0', 'false', 'off'].includes(attr(el, 'w:val') || '1');
}

function readRunProps(rPr) {
  if (!rPr) return {};
  const fonts = kid(rPr, 'w:rFonts');
  const out = {
    font: attr(fonts, 'w:ascii') || attr(fonts, 'w:hAnsi') || undefined,
    size: val(rPr, 'w:sz') ? num(val(rPr, 'w:sz')) / 2 : undefined,
    bold: toggle(rPr, 'w:b'),
    italic: toggle(rPr, 'w:i'),
    strike: toggle(rPr, 'w:strike'),
    caps: toggle(rPr, 'w:caps'),
    vert: val(rPr, 'w:vertAlign') || undefined,
  };
  const u = val(rPr, 'w:u');
  if (u) out.underline = u !== 'none';
  const color = val(rPr, 'w:color');
  if (color) out.color = /^[0-9a-f]{6}$/i.test(color) ? `#${color}` : '#000000';
  const fill = attr(kid(rPr, 'w:shd'), 'w:fill');
  if (/^[0-9a-f]{6}$/i.test(fill || '')) out.background = `#${fill}`;
  if (val(rPr, 'w:highlight') === 'yellow') out.background = '#ffff00';
  return out;
}

function readParaProps(pPr) {
  if (!pPr) return {};
  const out = {};
  const ind = kid(pPr, 'w:ind');
  const set = (key, ...names) => {
    for (const n of names) if (attr(ind, n) != null) return void (out[key] = num(attr(ind, n)));
  };
  set('left', 'w:left', 'w:start');
  set('right', 'w:right', 'w:end');
  if (attr(ind, 'w:hanging') != null) out.firstLine = -num(attr(ind, 'w:hanging'));
  else set('firstLine', 'w:firstLine');
  const sp = kid(pPr, 'w:spacing');
  if (attr(sp, 'w:before') != null) out.before = num(attr(sp, 'w:before'));
  if (attr(sp, 'w:after') != null) out.after = num(attr(sp, 'w:after'));
  if (attr(sp, 'w:line') != null) {
    out.line = num(attr(sp, 'w:line'), 240);
    out.lineRule = attr(sp, 'w:lineRule') || 'auto';
  }
  if (val(pPr, 'w:jc')) out.align = val(pPr, 'w:jc');
  const numPr = kid(pPr, 'w:numPr');
  if (numPr) {
    if (val(numPr, 'w:numId') != null) out.numId = val(numPr, 'w:numId');
    if (val(numPr, 'w:ilvl') != null) out.level = num(val(numPr, 'w:ilvl'));
  }
  if (toggle(pPr, 'w:pageBreakBefore')) out.pageBreak = true;
  return out;
}

const merge = (...objs) => {
  const out = {};
  for (const o of objs) for (const [k, v] of Object.entries(o || {})) if (v !== undefined) out[k] = v;
  return out;
};

function readStyles(doc) {
  const styles = new Map();
  const root = doc?.documentElement;
  const defaults = kid(root, 'w:docDefaults');
  const base = {
    run: readRunProps(path(defaults, 'w:rPrDefault', 'w:rPr')),
    para: readParaProps(path(defaults, 'w:pPrDefault', 'w:pPr')),
  };
  let normal = null;
  for (const s of kids(root, 'w:style')) {
    const id = attr(s, 'w:styleId');
    styles.set(id, { basedOn: val(s, 'w:basedOn'), run: readRunProps(kid(s, 'w:rPr')), para: readParaProps(kid(s, 'w:pPr')) });
    if (attr(s, 'w:type') === 'paragraph' && attr(s, 'w:default') === '1') normal = id;
  }
  const resolve = (id, depth = 0) => {
    const s = styles.get(id);
    if (!s || depth > 12) return { run: {}, para: {} };
    const parent = s.basedOn ? resolve(s.basedOn, depth + 1) : { run: {}, para: {} };
    return { run: merge(parent.run, s.run), para: merge(parent.para, s.para) };
  };
  return {
    paragraph: (id) => {
      const s = resolve(id || normal);
      return { run: merge(base.run, s.run), para: merge(base.para, s.para) };
    },
    character: (id) => (id ? resolve(id).run : {}),
  };
}

function readNumbering(doc) {
  const root = doc?.documentElement;
  const abstracts = new Map();
  const readLevel = (lvl) => ({
    start: num(val(lvl, 'w:start'), 1),
    fmt: val(lvl, 'w:numFmt') || 'decimal',
    text: val(lvl, 'w:lvlText') ?? '',
    bold: readRunProps(kid(lvl, 'w:rPr')).bold === true,
    alignRight: val(lvl, 'w:lvlJc') === 'right',
    para: readParaProps(kid(lvl, 'w:pPr')),
  });
  for (const a of kids(root, 'w:abstractNum')) {
    const levels = {};
    for (const lvl of kids(a, 'w:lvl')) levels[num(attr(lvl, 'w:ilvl'))] = readLevel(lvl);
    abstracts.set(attr(a, 'w:abstractNumId'), levels);
  }
  const nums = new Map();
  for (const n of kids(root, 'w:num')) {
    const abstractId = val(n, 'w:abstractNumId');
    const levels = { ...(abstracts.get(abstractId) || {}) };
    let list = `a${abstractId}`;
    for (const o of kids(n, 'w:lvlOverride')) {
      const i = num(attr(o, 'w:ilvl'));
      const own = kid(o, 'w:lvl');
      if (own) levels[i] = readLevel(own);
      if (val(o, 'w:startOverride') != null) {
        levels[i] = { ...levels[i], start: num(val(o, 'w:startOverride'), 1) };
        list = `n${attr(n, 'w:numId')}`; // restarts → its own counter
      }
    }
    nums.set(attr(n, 'w:numId'), { list, levels });
  }
  return nums;
}

// ─── Blanks → fields ────────────────────────────────────────────────────────
const BLANK = /_{4,}(?:\s*\[[^\]]*\]\s*_{2,})?|[—–-]{6,}|\[[^\]]{2,60}\]/g;

/** Which hire detail belongs in a blank, judged from the words around it. */
function fieldForBlank(blank, before, after) {
  const b = before.slice(-80).toLowerCase();
  const inner = blank.toLowerCase();
  if (/line\s*manager|supervisor/.test(inner)) return 'reports_to';
  if (/cnic|passport|id\s*(no|number)/.test(inner)) return 'id_number';
  if (/(employee|contractor|consultant|candidate|talent)[’'`s]*\s*(full\s*)?name/.test(inner)) return 'talent_name';
  if (/(job|role|position)\s*title|designation/.test(inner)) return 'role_title';
  if (/(start|commencement|joining)\s*date/.test(inner)) return 'start_date';
  if (inner.startsWith('[')) return null;
  if (/(made|entered into|dated|executed)[^.]*\b(on|as of|this|dated)\s*(this)?\s*$/.test(b)) return 'contract_date';
  if (/(commenc\w*|start\w*|join\w*|effective)\s*(date)?\s*(on|from|is|:)?\s*$/.test(b)) return 'start_date';
  if (/(engaged|employed|appointed|hired)\s+as\s*(an?|the)?\s*$|(position|designation|job title)\s*(of|is|:)\s*$/.test(b)) return 'role_title';
  if (/(cnic|passport|national id|id card)[^.]*(no|number|#)?\.?\s*:?\s*$/.test(b)) return 'id_number';
  if (/(reports?|reporting) (directly )?to\s*:?\s*$/.test(b)) return 'reports_to';
  if (/\band\s*$/.test(b) && /^[\s,]*(holder|holding|bearing|cnic|passport|\(hereinafter)/i.test(after)) return 'talent_name';
  if (/(employee|contractor)\s*(full\s*)?name\s*:?\s*$/.test(b)) return 'talent_name';
  return null;
}

// "PKR 50,000 per month", when the words before it say it is the salary.
const PAY = /(?:PKR|USD|AED|SAR|KWD|BHD|QAR|OMR|EGP|EUR|GBP|INR|Rs\.?|US\$|[$€£])\s?\d[\d,]*(?:\.\d+)?(?:\/-)?\s*(?:per|a|\/)\s*(?:calendar\s+)?(?:month|week)\b/gi;

/** The first probation amount and the first regular amount become fields; other figures stay as written. */
function payHits(text, found) {
  const hits = [];
  for (const m of text.matchAll(PAY)) {
    const sentence = text.slice(0, m.index).split(/[.;]\s/).pop();
    if (!/salary|remuneration|wage|compensation|receive|be paid/i.test(sentence)) continue;
    if (/allowance|bonus|commission|incentive|deduct|penalt|fine\b/i.test(sentence.slice(-60))) continue;
    const field = /\b(during|throughout|in|for)\s+(the\s+|his\s+|her\s+|their\s+)?probation/i.test(sentence) ? 'probation_salary' : 'salary_amount';
    if (found.has(field)) continue;
    found.add(field);
    hits.push({ start: m.index, end: m.index + m[0].length, text: `{{currency}} {{${field}}} per {{cadence}}` });
  }
  return hits;
}

/** "a probationary period of three (3) months" → the length follows the hire. Extensions stay as written. */
function probationLengthHit(text, found) {
  if (found.has('probation_length')) return [];
  const m = /probation(?:ary)?(?:\s+period)?\s+(?:shall\s+be|will\s+be|is|of|for|lasts?)\s+(?:a\s+period\s+of\s+)?((?:[a-z]+\s*\(\s*\d{1,2}\s*\)|\d{1,2}|one|two|three|four|five|six|nine|twelve)[\s-]+months?)\b/i.exec(text);
  if (!m) return [];
  found.add('probation_length');
  const end = m.index + m[0].length;
  return [{ start: end - m[1].length, end, text: '{{probation_length}}' }];
}

const paraText = (p) => all(p, 'w:t').map((t) => t.textContent).join('');

function replaceInParagraph(p, start, end, replacement) {
  let pos = 0;
  let placed = false;
  for (const t of all(p, 'w:t')) {
    const text = t.textContent;
    const from = Math.max(start - pos, 0);
    const to = Math.min(end - pos, text.length);
    if (from < text.length && to > 0 && from < to) {
      t.textContent = text.slice(0, from) + (placed ? '' : replacement) + text.slice(to);
      placed = true;
    }
    pos += text.length;
  }
}

function markFields(paragraphs) {
  const found = new Set();
  // Signature blocks: a line of underscores, the signer's details, then an optional "Date: ____".
  const handled = new Set();
  paragraphs.forEach((p, i) => {
    if (!/^\s*_{8,}\s*$/.test(paraText(p))) return;
    const block = [];
    for (let j = i + 1; j < paragraphs.length && block.length < 6; j += 1) {
      if (/^\s*_{8,}\s*$/.test(paraText(paragraphs[j]))) break;
      block.push(paragraphs[j]);
      if (/^\s*date\b/i.test(paraText(paragraphs[j]))) break;
    }
    const who = /employee|contractor|consultant|talent|candidate/i.test(block.map(paraText).join(' ')) ? 'talent' : 'client';
    if (found.has(`${who}_signature`)) return;
    replaceInParagraph(p, 0, paraText(p).length, `{{${who}_signature}}`);
    found.add(`${who}_signature`);
    handled.add(p);
    const date = block.find((x) => /^\s*date\b.*_{4,}/i.test(paraText(x)));
    if (date) {
      const m = /_{4,}/.exec(paraText(date));
      replaceInParagraph(date, m.index, m.index + m[0].length, `{{${who}_signed_date}}`);
      handled.add(date);
    }
  });
  for (const p of paragraphs) {
    if (handled.has(p)) continue;
    const text = paraText(p);
    const hits = [...text.matchAll(BLANK)]
      .map((m) => ({ start: m.index, end: m.index + m[0].length, field: fieldForBlank(m[0], text.slice(0, m.index), text.slice(m.index + m[0].length)) }))
      .filter((h) => h.field)
      .map((h) => {
        found.add(h.field);
        return { ...h, text: `${/\w$/.test(text.slice(0, h.start)) ? ' ' : ''}{{${h.field}}}` };
      });
    // Right to left, so earlier positions stay valid.
    for (const h of [...hits, ...payHits(text, found), ...probationLengthHit(text, found)].sort((a, b) => b.start - a.start)) {
      replaceInParagraph(p, h.start, h.end, h.text);
    }
  }
  return [...found];
}

// ─── Converter ──────────────────────────────────────────────────────────────
class Part {
  constructor(ctx, rels) {
    this.ctx = ctx;
    this.rels = rels;
  }

  async image(drawing) {
    const container = kid(drawing, 'wp:inline') || kid(drawing, 'wp:anchor');
    const blip = all(drawing, 'a:blip')[0];
    const rel = this.rels.get(attr(blip, 'r:embed'));
    if (!container || !rel) return null;
    const ext = kid(container, 'wp:extent');
    const width = num(attr(ext, 'cx')) / EMU_PER_PX;
    const height = num(attr(ext, 'cy')) / EMU_PER_PX;
    if (width < 1 || height < 1) return null;
    const data = await this.ctx.read(rel, 'nodebuffer');
    if (!data) return null;
    try {
      const img = sharp(data, { limitInputPixels: 50_000_000 });
      const meta = await img.metadata();
      const src = all(drawing, 'a:srcRect')[0];
      const pct = (n) => Math.min(Math.max(num(attr(src, n)) / 100000, 0), 0.95);
      const left = Math.round(meta.width * pct('l'));
      const top = Math.round(meta.height * pct('t'));
      const w = meta.width - left - Math.round(meta.width * pct('r'));
      const h = meta.height - top - Math.round(meta.height * pct('b'));
      if (w < 1 || h < 1) return null;
      const out = img
        .extract({ left, top, width: w, height: h })
        .resize({ width: Math.max(1, Math.min(w, Math.round(width * 2))) });
      const photo = meta.format === 'jpeg';
      const buf = photo ? await out.jpeg({ quality: 82 }).toBuffer() : await out.png({ palette: true, quality: 95 }).toBuffer();
      return { container, width, height, src: `data:image/${photo ? 'jpeg' : 'png'};base64,${buf.toString('base64')}` };
    } catch (_e) {
      this.ctx.warn('An image in the file uses a format we cannot show (for example EMF). Add it again as PNG or JPG in Word.');
      return null;
    }
  }

  runStyle(rp, base) {
    const css = [];
    if (rp.font && rp.font !== base.font) css.push(...this.fontCss(rp.font));
    if (rp.size && rp.size !== base.size) css.push(`font-size:${rp.size}pt`);
    if (rp.color && rp.color !== '#000000') css.push(`color:${rp.color}`);
    if (rp.background) css.push(`background-color:${rp.background}`);
    if (rp.caps) css.push('text-transform:uppercase');
    return css.join(';');
  }

  fontCss(font) {
    const clean = String(font).replace(/[^\w \-]/g, '').trim() || 'Arial';
    const light = / Light$/i.test(clean);
    const css = [`font-family:${light ? clean.replace(/ Light$/i, '') : clean}, Arial, sans-serif`];
    if (light) css.push('font-weight:300');
    return css;
  }

  async runs(node, base, styleRun) {
    let html = '';
    for (const c of kids(node)) {
      if (['w:ins', 'w:smartTag', 'w:fldSimple', 'w:moveTo'].includes(c.nodeName)) html += await this.runs(c, base, styleRun);
      else if (c.nodeName === 'w:sdt') html += await this.runs(kid(c, 'w:sdtContent'), base, styleRun);
      else if (c.nodeName === 'w:hyperlink') {
        const href = this.rels.get(attr(c, 'r:id'));
        const inner = await this.runs(c, base, styleRun);
        html += /^(https?:|mailto:)/i.test(href || '') ? `<a href="${esc(href)}">${inner}</a>` : inner;
      } else if (c.nodeName === 'w:r') html += await this.run(c, base, styleRun);
    }
    return html;
  }

  async run(r, base, styleRun) {
    const rPr = kid(r, 'w:rPr');
    if (toggle(rPr, 'w:vanish')) return '';
    const rp = merge(styleRun, this.ctx.styles.character(val(rPr, 'w:rStyle')), readRunProps(rPr));
    let html = '';
    const drawings = [];
    for (const c of kids(r)) {
      if (c.nodeName === 'w:t') html += esc(c.textContent);
      else if (c.nodeName === 'w:tab') html += '&emsp;';
      else if (c.nodeName === 'w:noBreakHyphen') html += '‑';
      else if (c.nodeName === 'w:br' || c.nodeName === 'w:cr') html += '<br>';
      else if (c.nodeName === 'w:drawing') drawings.push(c);
      else if (c.nodeName === 'mc:AlternateContent') drawings.push(...all(kid(c, 'mc:Choice'), 'w:drawing'));
      else if (c.nodeName === 'w:pict' || c.nodeName === 'w:object') this.ctx.warn('Some shapes or embedded objects could not be imported.');
    }
    if (html) {
      const css = this.runStyle(rp, base);
      if (css) html = `<span style="${css}">${html}</span>`;
      if (rp.vert === 'superscript') html = `<sup>${html}</sup>`;
      if (rp.vert === 'subscript') html = `<sub>${html}</sub>`;
      if (rp.strike) html = `<s>${html}</s>`;
      if (rp.underline) html = `<u>${html}</u>`;
      if (rp.italic) html = `<em>${html}</em>`;
      if (rp.bold) html = `<strong>${html}</strong>`;
    }
    for (const d of drawings) {
      if (this.onAnchor && kid(d, 'wp:anchor')) {
        await this.onAnchor(d);
        continue;
      }
      const img = await this.image(d);
      if (img) html += `<img src="${img.src}" alt="" style="width:${round(img.width)}px;max-width:100%;height:auto">`;
    }
    return html;
  }

  async paragraph(p) {
    const pPr = kid(p, 'w:pPr');
    const style = this.ctx.styles.paragraph(val(pPr, 'w:pStyle'));
    const direct = readParaProps(pPr);
    const numId = direct.numId ?? style.para.numId;
    const level = direct.level ?? style.para.level ?? 0;
    const numbering = numId && numId !== '0' ? this.ctx.numbering.get(numId) : null;
    const lvl = numbering?.levels[level];
    const pp = merge(style.para, lvl?.para, direct);
    const firstRun = all(p, 'w:r')[0];
    const base = merge({ font: 'Arial', size: 11 }, style.run, firstRun ? readRunProps(kid(firstRun, 'w:rPr')) : readRunProps(kid(pPr, 'w:rPr')));
    const html = (await this.runs(p, base, style.run)).trim();

    const css = [...this.fontCss(base.font), `font-size:${base.size}pt`];
    const factor = LINE_FACTOR[String(base.font).replace(/ Light$/, '')] || 1.2;
    if (pp.line && pp.lineRule !== 'auto') css.push(`line-height:${round(pp.line / 20)}pt`);
    else css.push(`line-height:${round(((pp.line || 240) / 240) * factor, 3)}`);
    if (pp.before) css.push(`margin-top:${round(pp.before / 20)}pt`);
    if (pp.after) css.push(`margin-bottom:${round(pp.after / 20)}pt`);
    const align = { center: 'center', right: 'right', end: 'right', both: 'justify' }[pp.align];
    if (align) css.push(`text-align:${align}`);
    const left = (pp.left || 0) - this.offsetLeft;
    const right = (pp.right || 0) - this.offsetRight;
    if (left > 0) css.push(`margin-left:${round(left * PX_PER_TWIP)}px`);
    if (right > 0) css.push(`margin-right:${round(right * PX_PER_TWIP)}px`);
    if (pp.firstLine) css.push(`text-indent:${round(pp.firstLine * PX_PER_TWIP)}px`);
    if (pp.pageBreak || all(p, 'w:br').some((b) => attr(b, 'w:type') === 'page')) css.push('break-before:page');

    let data = '';
    if (lvl && lvl.fmt !== 'none') {
      const levels = [];
      for (let i = 0; i <= level; i += 1) levels.push(numbering.levels[i] || { fmt: 'decimal', start: 1 });
      data =
        ` data-list="${esc(numbering.list)}" data-level="${level}" data-fmts="${levels.map((l) => esc(l.fmt)).join(',')}"` +
        ` data-starts="${levels.map((l) => l.start).join(',')}" data-lvltext="${esc(lvl.fmt === 'bullet' ? '•' : lvl.text)}"` +
        (lvl.bold || base.bold ? ' data-lb="1"' : '') +
        (lvl.alignRight ? ' data-lr="1"' : '');
    }
    return `<p${data} style="${css.join(';')}">${html || '<br>'}</p>`;
  }

  async table(tbl) {
    const borders = path(tbl, 'w:tblPr', 'w:tblBorders');
    const bordered = kids(borders).some((b) => !['nil', 'none'].includes(attr(b, 'w:val'))) || Boolean(val(kid(tbl, 'w:tblPr'), 'w:tblStyle'));
    const rows = kids(tbl, 'w:tr').map((tr) => {
      let col = 0;
      return kids(tr, 'w:tc').map((tc) => {
        const pr = kid(tc, 'w:tcPr');
        const span = num(val(pr, 'w:gridSpan'), 1);
        const vm = kid(pr, 'w:vMerge');
        const cell = { tc, pr, span, col, merge: vm ? attr(vm, 'w:val') || 'continue' : null, rows: 1 };
        col += span;
        return cell;
      });
    });
    rows.forEach((row, i) =>
      row.forEach((cell) => {
        if (cell.merge !== 'restart') return;
        for (let j = i + 1; j < rows.length && rows[j].some((c) => c.col === cell.col && c.merge === 'continue'); j += 1) cell.rows += 1;
      })
    );
    let html = '<table style="width:100%;border-collapse:collapse"><tbody>';
    for (const row of rows) {
      html += '<tr>';
      for (const c of row) {
        if (c.merge === 'continue') continue;
        const css = ['padding:4pt 6pt', 'vertical-align:top'];
        const tcB = kid(c.pr, 'w:tcBorders');
        if (bordered || kids(tcB).some((b) => !['nil', 'none'].includes(attr(b, 'w:val')))) css.push('border:1px solid #000000');
        const fill = attr(kid(c.pr, 'w:shd'), 'w:fill');
        if (/^[0-9a-f]{6}$/i.test(fill || '')) css.push(`background-color:#${fill}`);
        html += `<td${c.span > 1 ? ` colspan="${c.span}"` : ''}${c.rows > 1 ? ` rowspan="${c.rows}"` : ''} style="${css.join(';')}">${await this.blocks(c.tc, true)}</td>`;
      }
      html += '</tr>';
    }
    return `${html}</tbody></table>`;
  }

  async blocks(root, inTable = false) {
    const saved = [this.offsetLeft, this.offsetRight];
    if (inTable) [this.offsetLeft, this.offsetRight] = [0, 0];
    let html = '';
    for (const c of kids(root)) {
      if (c.nodeName === 'w:p') html += await this.paragraph(c);
      else if (c.nodeName === 'w:tbl') html += await this.table(c);
      else if (c.nodeName === 'w:sdt') html += await this.blocks(kid(c, 'w:sdtContent'), inTable);
      else if (c.nodeName === 'w:ins') html += await this.blocks(c, inTable);
    }
    [this.offsetLeft, this.offsetRight] = saved;
    return html;
  }
}

/** Letterhead: anchored images keep their page position (as % so they scale on phones). */
async function convertHeader(ctx, partPath, page) {
  const doc = await ctx.xml(partPath);
  if (!doc) return '';
  const part = new Part(ctx, await ctx.relsFor(partPath));
  part.offsetLeft = 0;
  part.offsetRight = 0;
  const placed = [];
  let flow = 0;
  let text = '';
  for (const p of kids(doc.documentElement, 'w:p')) {
    const y = flow;
    part.onAnchor = async (d) => {
      const img = await part.image(d);
      if (!img) return;
      const offset = (axis) => {
        const pos = kid(img.container, axis);
        const px = num(kid(pos, 'wp:posOffset')?.textContent) / EMU_PER_PX;
        const align = kid(pos, 'wp:align')?.textContent;
        return { px, align, from: attr(pos, 'relativeFrom') };
      };
      const h = offset('wp:positionH');
      const v = offset('wp:positionV');
      const inner = page.width - page.left - page.right;
      const origin = h.from === 'page' ? 0 : page.left;
      const room = h.from === 'page' ? page.width : inner;
      const x = h.align === 'center' ? origin + (room - img.width) / 2 : h.align === 'right' ? origin + room - img.width : origin + h.px;
      const top = v.from === 'page' ? v.px : v.from === 'margin' ? page.top + v.px : page.header + y + v.px;
      placed.push({ x, y: top, img });
    };
    const html = await part.paragraph(p);
    const pPr = kid(p, 'w:pPr');
    const rp = merge({ font: 'Arial', size: 11 }, ctx.styles.paragraph(val(pPr, 'w:pStyle')).run, readRunProps(path(pPr, 'w:rPr')));
    flow += rp.size * (96 / 72) * (LINE_FACTOR[rp.font] || 1.2) * 1.15;
    if (html.replace(/<(?!img)[^>]*>|&emsp;|\s/g, '')) text += html;
  }
  if (!placed.length && !text) return '';
  if (!placed.length) return `<div style="padding:${round(page.header)}px ${round(page.right)}px 12px ${round(page.left)}px">${text}</div>`;
  const height = Math.max(page.top, page.header + flow, ...placed.map((i) => i.y + i.img.height + 8));
  const images = placed
    .map(
      ({ x, y, img }) =>
        `<img src="${img.src}" alt="" style="position:absolute;left:${round((x / page.width) * 100, 3)}%;top:${round((y / height) * 100, 3)}%;` +
        `width:${round((img.width / page.width) * 100, 3)}%;height:${round((img.height / height) * 100, 3)}%;max-width:none">`
    )
    .join('');
  const words = text ? `<div style="padding:${round(page.header)}px ${round(page.right)}px 0 ${round(page.left)}px">${text}</div>` : '';
  return `<div style="position:relative;overflow:hidden;width:100%;aspect-ratio:${round(page.width)} / ${round(height)}">${images}${words}</div>`;
}

async function importDocx(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50) {
    fail('That is not a Word .docx file. In Word choose File → Save As → Word Document (.docx).');
  }
  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch (_e) {
    fail('We could not open that Word file — it may be damaged or password protected.');
  }
  const declared = Object.values(zip.files).reduce((n, f) => n + (f._data?.uncompressedSize || 0), 0);
  if (declared > MAX_UNZIPPED) fail('That Word file is too large once opened. Compress its images and try again.');

  const warnings = new Set();
  const ctx = {
    warn: (m) => warnings.add(m),
    read: async (name, type = 'string') => (zip.file(name) ? zip.file(name).async(type) : null),
    xml: async (name) => {
      const text = await ctx.read(name);
      return text ? parseXml(text) : null;
    },
    relsFor: async (name) => {
      const i = name.lastIndexOf('/');
      const dir = name.slice(0, i);
      const doc = await ctx.xml(`${dir}/_rels/${name.slice(i + 1)}.rels`);
      const map = new Map();
      for (const r of kids(doc?.documentElement)) {
        const target = attr(r, 'Target') || '';
        const internal = target.startsWith('/') ? target.slice(1) : `${dir}/${target}`;
        map.set(attr(r, 'Id'), attr(r, 'TargetMode') === 'External' ? target : internal);
      }
      return map;
    },
  };

  const doc = await ctx.xml('word/document.xml');
  const body = kid(doc?.documentElement, 'w:body');
  if (!body) fail('We could not find any contract text in that Word file.');
  ctx.styles = readStyles(await ctx.xml('word/styles.xml'));
  ctx.numbering = readNumbering(await ctx.xml('word/numbering.xml'));
  if (all(body, 'w:ins').length || all(body, 'w:del').length) {
    ctx.warn('This file has tracked changes. We imported it as if every change was accepted — please check the wording.');
  }

  const paragraphs = all(body, 'w:p');
  const fields = markFields(paragraphs);

  const sect = kid(body, 'w:sectPr') || all(body, 'w:sectPr').pop();
  const size = kid(sect, 'w:pgSz');
  const margin = kid(sect, 'w:pgMar');
  const px = (node, name, fallback) => num(attr(node, name), fallback) * PX_PER_TWIP;
  const page = {
    width: px(size, 'w:w', 12240),
    height: px(size, 'w:h', 15840),
    left: px(margin, 'w:left', 1440),
    right: px(margin, 'w:right', 1440),
    top: px(margin, 'w:top', 1440),
    bottom: px(margin, 'w:bottom', 1440),
    header: px(margin, 'w:header', 720),
  };

  // Contracts often use negative indents to widen the text; fold those into the page margin.
  let minLeft = 0;
  let minRight = 0;
  for (const p of kids(body, 'w:p')) {
    const ind = readParaProps(kid(p, 'w:pPr'));
    minLeft = Math.min(minLeft, ind.left || 0);
    minRight = Math.min(minRight, ind.right || 0);
  }

  const main = new Part(ctx, await ctx.relsFor('word/document.xml'));
  main.offsetLeft = minLeft;
  main.offsetRight = minRight;
  const bodyHtml = await main.blocks(body);

  const refPath = (kind) => {
    const refs = kids(sect, kind);
    const ref = refs.find((r) => attr(r, 'w:type') === 'default') || refs[0];
    return ref ? main.rels.get(attr(ref, 'r:id')) : null;
  };
  const headerPath = refPath('w:headerReference');
  const footerPath = refPath('w:footerReference');
  const header = headerPath ? await convertHeader(ctx, headerPath, page) : '';
  let footer = '';
  const footerDoc = footerPath ? await ctx.xml(footerPath) : null;
  if (footerDoc) {
    const part = new Part(ctx, await ctx.relsFor(footerPath));
    part.offsetLeft = 0;
    part.offsetRight = 0;
    footer = await part.blocks(footerDoc.documentElement);
    if (!footer.replace(/<(?!img)[^>]*>|&emsp;|\s/g, '')) footer = '';
  }

  return {
    document: {
      header,
      body: bodyHtml,
      footer,
      layout: {
        width: round(page.width / 96, 3),
        height: round(page.height / 96, 3),
        left: round(Math.max((page.left + minLeft * PX_PER_TWIP) / 96, 0), 3),
        right: round(Math.max((page.right + minRight * PX_PER_TWIP) / 96, 0), 3),
        top: header ? 0 : round(page.top / 96, 3),
        bottom: round(page.bottom / 96, 3),
      },
    },
    fields,
    warnings: [...warnings],
  };
}

module.exports = { importDocx };
