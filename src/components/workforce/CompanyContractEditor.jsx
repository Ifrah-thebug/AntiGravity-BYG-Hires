import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  AlignCenter, AlignJustify, AlignLeft, ArrowDown, ArrowUp, Bold, Indent, Italic,
  ListPlus, Outdent, Pencil, Plus, Redo2, Trash2, Underline, Undo2,
} from 'lucide-react';
import { fetchCompanyContractDocument, saveCompanyContractDocument } from '../../lib/workforceApi';
import { renumberClauses } from '../../lib/contractNumbering';
import { BusyLabel, Field, btn, inputClass } from './WorkforceUi';

const PARTS = ['header', 'body', 'footer'];
const BLANK = /_{4,}(?:\s*\[[^\]]*\]\s*_{2,})?|[—–-]{6,}|\[[^\]]{2,60}\]/g;
const EDITING_CSS = `
.cc-editing [contenteditable]{outline:none}
.cc-editing [data-field]{background:#fff1b8;border-radius:2px}
.cc-editing [data-empty]{background:#ffe0e0;cursor:pointer}
.cc-editing [data-sign]{display:inline-block;border:1px dashed #6b7280;border-radius:6px;background:#f3f4f6;color:#374151;padding:2px 10px;font:600 10pt/1.6 Arial,sans-serif;text-indent:0}
.cc-editing .cc-foot .cc-cell:empty::before{content:'Footer (optional)';color:#aaa;font-size:9pt}
`;

// In the editor, placeholders are shown as labelled boxes that are typed around, not into.
const EMPTY = /^\s*(\{\{\w+\}\}|_{4,})\s*$/;
const escapeText = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const signText = (name) =>
  ({
    client_signature: '✍ Company signs here',
    talent_signature: '✍ Talent signs here',
    client_signed_date: 'Added when the company signs',
    talent_signed_date: 'Added when the talent signs',
  })[name] || name;
const signBox = (name) => `<span data-sign="${name}" contenteditable="false">${signText(name)}</span>`;

function markEmpty(el, fields) {
  el.setAttribute('data-empty', '');
  el.setAttribute('contenteditable', 'false');
  el.textContent = fields[el.dataset.field] || el.dataset.field;
}

function toEditorHtml(html, fields, signFields) {
  const box = document.createElement('template');
  // Tokens in text only: skip any that sit inside a tag.
  box.innerHTML = String(html || '').replace(/\{\{(\w+)\}\}(?![^<>]*>)/g, (all, name) => (signFields[name] ? signBox(name) : all));
  box.content.querySelectorAll('[data-field]').forEach((el) => {
    if (EMPTY.test(el.textContent)) markEmpty(el, fields);
  });
  return box.innerHTML;
}

function fromEditorHtml(html) {
  const box = document.createElement('template');
  box.innerHTML = html;
  box.content.querySelectorAll('[data-sign]').forEach((el) => el.replaceWith(`{{${el.dataset.sign}}}`));
  box.content.querySelectorAll('[data-empty]').forEach((el) => {
    el.textContent = `{{${el.dataset.field}}}`;
    el.removeAttribute('data-empty');
    el.removeAttribute('contenteditable');
  });
  return box.innerHTML;
}

const Tool = ({ icon: Icon, label, onClick, text = false }) => (
  <button
    type="button"
    title={label}
    aria-label={label}
    // Keep the cursor in the document.
    onMouseDown={(e) => e.preventDefault()}
    onClick={onClick}
    className="inline-flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-lg px-2 text-[11px] font-bold text-gray-700 hover:bg-gray-100 hover:text-black"
  >
    <Icon size={14} />
    {text ? <span className="whitespace-nowrap">{label}</span> : null}
  </button>
);

/** Every word, clause, heading and the letterhead can be changed. Read it with ref.getDocument(). */
const CompanyContractEditor = forwardRef(function CompanyContractEditor(
  { value, open = true, onOpen = null, templateMode = false, talentName = '', hireHint = '' },
  ref
) {
  const refs = { header: useRef(null), body: useRef(null), footer: useRef(null) };
  const range = useRef(null);
  const history = useRef({ stack: [], at: -1, timer: null });
  const [blanks, setBlanks] = useState(0);
  // Fields used in this document, with what they say now ('' = not filled in).
  const [details, setDetails] = useState({});
  const form = useRef(null);
  const hireFields = value.hireFields || [];
  const blankAt = useRef(-1);
  const layout = value.document.layout;

  const read = () => Object.fromEntries(PARTS.map((k) => [k, refs[k].current.innerHTML]));

  const refresh = useCallback(() => {
    renumberClauses(refs.body.current);
    setBlanks((refs.body.current.textContent.match(BLANK) || []).length);
    const found = {};
    PARTS.forEach((k) =>
      refs[k].current.querySelectorAll('[data-field]').forEach((el) => {
        const text = 'empty' in el.dataset ? '' : el.textContent;
        if (!found[el.dataset.field]) found[el.dataset.field] = text;
      })
    );
    setDetails(found);
  }, []);

  const record = useCallback(() => {
    const h = history.current;
    clearTimeout(h.timer);
    h.timer = null;
    const now = read();
    const last = h.stack[h.at];
    if (last && PARTS.every((k) => last[k] === now[k])) return;
    h.stack = [...h.stack.slice(0, h.at + 1), now].slice(-60);
    h.at = h.stack.length - 1;
  }, []);

  useEffect(() => {
    PARTS.forEach((k) => {
      refs[k].current.innerHTML = toEditorHtml(value.document[k], value.fields, value.signFields);
    });
    refresh();
    history.current = { stack: [read()], at: 0, timer: null };
    try {
      document.execCommand('defaultParagraphSeparator', false, 'p');
      document.execCommand('styleWithCSS', false, true);
    } catch {
      /* older browsers keep their default */
    }
    return () => clearTimeout(history.current.timer);
  }, [value]);

  // Remember the cursor, so the field menu can insert where the user was typing.
  useEffect(() => {
    const onSelect = () => {
      const s = window.getSelection();
      if (s.rangeCount && PARTS.some((k) => refs[k].current?.contains(s.anchorNode))) range.current = s.getRangeAt(0).cloneRange();
    };
    document.addEventListener('selectionchange', onSelect);
    return () => document.removeEventListener('selectionchange', onSelect);
  }, []);

  /** Write details into every place they appear. Everything else in the document is left alone. */
  const setFields = (values) => {
    PARTS.forEach((k) =>
      refs[k].current.querySelectorAll('[data-field]').forEach((el) => {
        const text = values[el.dataset.field];
        if (text == null) return;
        if (text === '') return markEmpty(el, value.fields);
        el.removeAttribute('data-empty');
        el.removeAttribute('contenteditable');
        if (el.textContent !== text) el.textContent = text;
      })
    );
    onInput();
  };

  useImperativeHandle(ref, () => ({
    getDocument: () => ({ ...Object.fromEntries(PARTS.map((k) => [k, fromEditorHtml(refs[k].current.innerHTML)])), layout }),
    /** Follow the hire form: pay, position, dates. */
    setHireValues: (values) => {
      setFields(Object.fromEntries(hireFields.filter((n) => values[n]).map((n) => [n, String(values[n])])));
    },
  }));

  const onInput = () => {
    refresh();
    const h = history.current;
    clearTimeout(h.timer);
    h.timer = setTimeout(record, 400);
  };

  const travel = (step) => {
    record();
    const h = history.current;
    const target = h.stack[h.at + step];
    if (!target) return;
    h.at += step;
    PARTS.forEach((k) => {
      refs[k].current.innerHTML = target[k];
    });
    range.current = null;
    refresh();
  };

  const select = (el, collapse = false) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    if (collapse) r.collapse(false);
    refs.body.current.focus({ preventScroll: true });
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  const restore = () => {
    if (!range.current) return false;
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(range.current);
    return true;
  };

  const format = (command, arg) => {
    if (!restore()) return;
    record();
    document.execCommand(command, false, arg);
    refresh();
    record();
  };

  /** Top-level paragraph holding the cursor (the last one when nothing is selected). */
  const currentBlock = () => {
    const body = refs.body.current;
    let node = range.current?.startContainer;
    if (!node || node === body || !body.contains(node)) return body.lastElementChild;
    while (node.parentNode !== body) node = node.parentNode;
    return node.nodeType === 1 ? node : node.nextElementSibling || body.lastElementChild;
  };

  const isTop = (el) => el?.dataset?.list && (el.dataset.level || '0') === '0';
  /** Last paragraph of the clause that `block` belongs to. */
  const clauseEnd = (block) => {
    let end = block;
    for (let n = block.nextElementSibling; n; n = n.nextElementSibling) {
      const bold = !n.dataset.list && n.textContent.trim() && n.querySelector('strong,b')?.textContent.trim() === n.textContent.trim();
      if ((isTop(n) && n.dataset.list === mainList()) || bold || n.querySelector('[data-sign$="_signature"]')) break;
      end = n;
    }
    return end;
  };
  /** The list that numbers the clauses, i.e. the first numbered paragraph's. */
  const mainList = () => refs.body.current.querySelector('[data-list]')?.dataset.list;
  const sample = (level) =>
    [...refs.body.current.children].filter((el) => el.dataset.list === mainList() && (el.dataset.level || '0') === String(level));

  const makeLike = (el, text, bold) => {
    const p = el ? el.cloneNode(false) : document.createElement('p');
    p.removeAttribute('data-label');
    const inner = document.createElement(bold ? 'strong' : 'span');
    inner.textContent = text;
    p.append(inner);
    return p;
  };

  const change = (fn) => {
    record();
    const focus = fn();
    refresh();
    record();
    if (focus) select(focus);
  };

  const addClause = () =>
    change(() => {
      const block = currentBlock();
      const [top] = sample(0);
      const title = makeLike(top, 'NEW CLAUSE TITLE', true);
      const text = makeLike(sample(1)[0] || (top ? null : block), 'Write the clause here.', false);
      if (block) clauseEnd(block).after(title, text);
      else refs.body.current.append(title, text);
      return title.firstChild;
    });

  const addParagraph = () =>
    change(() => {
      const block = currentBlock();
      // Below a clause title, the new paragraph is its first sub-clause (1.1).
      const like = isTop(block) && block.dataset.list === mainList() ? sample(1)[0] || block : block;
      const p = makeLike(like, 'New text', false);
      if (block) block.after(p);
      else refs.body.current.append(p);
      return p.firstChild;
    });

  const removeBlock = () =>
    change(() => {
      const block = currentBlock();
      const next = block?.nextElementSibling || block?.previousElementSibling;
      block?.remove();
      range.current = null;
      if (next) select(next, true);
      return null;
    });

  const move = (dir) =>
    change(() => {
      const block = currentBlock();
      if (!block) return null;
      // Moving a clause title takes its sub-clauses along.
      const whole = isTop(block) && block.dataset.list === mainList();
      const group = [block];
      if (whole) for (let n = block, end = clauseEnd(block); n !== end; n = n.nextElementSibling) group.push(n.nextElementSibling);
      if (dir < 0) {
        let before = block.previousElementSibling;
        while (whole && before && !isTop(before)) before = before.previousElementSibling;
        if (before) before.before(...group);
      } else {
        const after = group[group.length - 1].nextElementSibling;
        if (after && (!whole || isTop(after))) (whole ? clauseEnd(after) : after).after(...group);
      }
      select(block, true);
      return null;
    });

  const shiftLevel = (dir) =>
    change(() => {
      const block = currentBlock();
      if (!block?.dataset.list) return null;
      const level = (parseInt(block.dataset.level, 10) || 0) + dir;
      const like = [...refs.body.current.children].find(
        (el) => el.dataset.list === block.dataset.list && parseInt(el.dataset.level, 10) === level
      );
      if (!like) return null; // the document has no style for that level
      [...like.attributes].forEach((a) => block.setAttribute(a.name, a.value));
      select(block, true);
      return null;
    });

  const nextBlank = () => {
    const walker = document.createTreeWalker(refs.body.current, NodeFilter.SHOW_TEXT);
    const hits = [];
    while (walker.nextNode()) for (const m of walker.currentNode.data.matchAll(BLANK)) hits.push([walker.currentNode, m]);
    if (!hits.length) return;
    blankAt.current = (blankAt.current + 1) % hits.length;
    const [node, m] = hits[blankAt.current];
    refs.body.current.focus({ preventScroll: true });
    const r = document.createRange();
    r.setStart(node, m.index);
    r.setEnd(node, m.index + m[0].length);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    node.parentElement.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  const insertField = (name) => {
    if (!name || !range.current) return;
    const inner = value.fields[name]
      ? `<span data-field="${name}" data-empty="" contenteditable="false">${escapeText(value.fields[name])}</span>`
      : signBox(name);
    format('insertHTML', `${inner}&nbsp;`);
  };

  const missing = templateMode ? [] : Object.keys(details).filter((n) => !details[n]);
  const editableDetails = Object.keys(details).filter((n) => !hireFields.includes(n) && n !== 'contract_date');

  const focusDetail = (name) => {
    const input = form.current?.querySelector(`[name="${name}"]`);
    input?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    input?.focus({ preventScroll: true });
  };
  const onClick = (e) => {
    const field = e.target.closest('[data-empty]')?.dataset.field;
    if (field && !templateMode) focusDetail(field);
  };

  const onPaste = (e) => {
    // Plain text keeps the contract's own fonts and numbering.
    e.preventDefault();
    document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
  };

  const onKeyDown = (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k !== 'z' && k !== 'y') return;
    e.preventDefault();
    travel(k === 'y' || e.shiftKey ? 1 : -1);
  };

  const cell = (part) => (
    <div className="cc-row">
      <div
        ref={refs[part]}
        className="cc-cell"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={`Contract ${part}`}
        onInput={onInput}
        onClick={onClick}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
      />
    </div>
  );
  const toggle = (
    <button type="button" onClick={() => onOpen(!open)} className={btn.small}>
      {open ? 'Close' : 'Read & edit'}
    </button>
  );
  const divider = <span className="mx-1 h-5 w-px bg-gray-200" />;

  return (
    <div className="rounded-2xl border border-gray-200 bg-white">
      <style>{value.styles}</style>
      <style>{EDITING_CSS}</style>
      {!templateMode && editableDetails.length ? (
        <div ref={form} className={`p-4 ${open ? 'border-b border-gray-200' : ''}`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-black text-black">{onOpen ? 'Your company contract' : 'Details'}</p>
              <p className="text-[11px] font-medium text-gray-500">
                {talentName ? `This copy is only for ${talentName}. ` : ''}
                {hireHint}
              </p>
            </div>
            {onOpen ? toggle : null}
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {editableDetails.map((name) => (
              <Field key={name} label={value.fields[name] || name}>
                <input
                  name={name}
                  className={inputClass}
                  value={details[name]}
                  maxLength={200}
                  placeholder="Not filled in"
                  onChange={(e) => setFields({ [name]: e.target.value })}
                />
              </Field>
            ))}
          </div>
          <p className="mt-4 text-xs font-medium text-gray-600">
            {[
              ['Position', details.role_title],
              ['Talent receives', details.salary_amount && `${details.currency || ''} ${details.salary_amount} per ${details.cadence || 'period'}`],
              ['During probation', details.probation_salary && `${details.currency || ''} ${details.probation_salary}`],
              ['Probation', details.probation_length],
              ['Starts', details.start_date],
            ]
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <span key={k} className="mr-4 inline-block">
                  {k}: <strong className="text-black">{v}</strong>
                </span>
              ))}
          </p>
        </div>
      ) : onOpen ? (
        <div className="flex items-center justify-between gap-3 p-4">
          <p className="text-sm font-black text-black">Your company contract</p>
          {toggle}
        </div>
      ) : null}
      {/* Stays mounted while closed: the document lives in here. */}
      <div className={open ? '' : 'hidden'}>
      <div className="flex flex-wrap items-center gap-0.5 border-b border-gray-200 p-2">
        <Tool icon={Undo2} label="Undo" onClick={() => travel(-1)} />
        <Tool icon={Redo2} label="Redo" onClick={() => travel(1)} />
        {divider}
        <Tool icon={Bold} label="Bold" onClick={() => format('bold')} />
        <Tool icon={Italic} label="Italic" onClick={() => format('italic')} />
        <Tool icon={Underline} label="Underline" onClick={() => format('underline')} />
        <Tool icon={AlignLeft} label="Align left" onClick={() => format('justifyLeft')} />
        <Tool icon={AlignCenter} label="Centre" onClick={() => format('justifyCenter')} />
        <Tool icon={AlignJustify} label="Justify" onClick={() => format('justifyFull')} />
        {divider}
        <Tool icon={ListPlus} label="Add clause" text onClick={addClause} />
        <Tool icon={Plus} label="Add paragraph" text onClick={addParagraph} />
        <Tool icon={ArrowUp} label="Move up" onClick={() => move(-1)} />
        <Tool icon={ArrowDown} label="Move down" onClick={() => move(1)} />
        <Tool icon={Outdent} label="Raise clause level" onClick={() => shiftLevel(-1)} />
        <Tool icon={Indent} label="Lower clause level" onClick={() => shiftLevel(1)} />
        <Tool icon={Trash2} label="Delete paragraph" onClick={removeBlock} />
        {divider}
        <select
          aria-label="Insert field"
          value=""
          onChange={(e) => insertField(e.target.value)}
          className="h-8 rounded-lg border border-gray-200 bg-white px-2 text-[11px] font-bold text-gray-700"
        >
          <option value="">Insert field…</option>
          {Object.entries({ ...(templateMode ? value.fields : {}), ...value.signFields }).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 bg-gray-50 px-4 py-2 text-[11px] font-medium text-gray-600">
        <span>
          Click any text to edit it.{' '}
          {templateMode ? 'Coloured boxes are filled in for each hire.' : 'Yellow text comes from the details of this hire.'} The dashed boxes fill
          themselves when each person signs online.
        </span>
        {missing.length ? (
          <button type="button" onClick={() => focusDetail(missing[0])} className="font-black text-red hover:text-black">
            {missing.length} detail{missing.length > 1 ? 's' : ''} not filled in — show
          </button>
        ) : null}
        {blanks > 0 ? (
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={nextBlank} className="font-black text-red hover:text-black">
            {blanks} blank{blanks > 1 ? 's' : ''} {templateMode ? 'to fill per hire' : 'still empty'} — show next
          </button>
        ) : null}
      </div>
      <div className="cc-editing max-h-[75vh] overflow-auto bg-gray-100 p-3 md:p-6">
        <div
          className="cc-doc shadow-sm"
          style={{
            '--cc-w': `${layout.width}in`,
            '--cc-l': `${layout.left}in`,
            '--cc-r': `${layout.right}in`,
            '--cc-t': `${layout.top}in`,
            '--cc-b': '.6in',
          }}
        >
          <div className="cc-head">{cell('header')}</div>
          <div className="cc-main">{cell('body')}</div>
          <div className="cc-foot">{cell('footer')}</div>
        </div>
      </div>
      </div>
    </div>
  );
});

export default CompanyContractEditor;

/** "Edit contract" for one hire's company contract, available until it is fully signed. */
export function EditCompanyContract({ contract, talentName = '', onSaved, onError }) {
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(null);
  const editor = useRef(null);
  const signed = (contract.signatures || []).filter((s) => s.signedAt).length;

  if (['signed', 'void'].includes(contract.status)) return null;

  const attempt = async (key, fn) => {
    setBusy(key);
    onError('');
    try {
      await fn();
    } catch (err) {
      onError(err.message);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setBusy(null);
    }
  };

  if (!draft) {
    return (
      <button
        type="button"
        disabled={!!busy}
        onClick={() => attempt('open', async () => setDraft(await fetchCompanyContractDocument(contract.id)))}
        className={btn.small}
      >
        <BusyLabel busy={busy === 'open'} busyText="Opening…">
          <Pencil size={12} /> {talentName ? `Edit ${talentName.split(' ')[0]}’s contract` : 'Edit contract'}
        </BusyLabel>
      </button>
    );
  }

  return (
    <div className="w-full space-y-3">
      <p className="rounded-xl border border-red/20 bg-red/5 px-3 py-2.5 text-[11px] font-semibold leading-relaxed text-red">
        Changes apply to this talent only. Saving emails them the new version to review and sign.
        {signed > 0 ? ' Signatures already on this contract will be cleared.' : ''}
      </p>
      <CompanyContractEditor
        ref={editor}
        value={draft}
        talentName={talentName}
        hireHint="To change pay, probation, position or start date, use “Edit terms”."
      />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!!busy}
          onClick={() =>
            attempt('save', async () => {
              const res = await saveCompanyContractDocument(contract.id, editor.current.getDocument(), draft.documentHash);
              setDraft(null);
              await onSaved(res);
            })
          }
          className={btn.smallDark}
        >
          <BusyLabel busy={busy === 'save'} busyText="Saving…">
            Save & email talent
          </BusyLabel>
        </button>
        <button type="button" disabled={!!busy} onClick={() => setDraft(null)} className={btn.small}>
          Cancel
        </button>
      </div>
    </div>
  );
}
