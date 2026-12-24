import React, { useEffect, useRef, useState } from 'react';
import { FileText, Pencil, Trash2, Upload } from 'lucide-react';
import { deleteCompanyTemplate, importCompanyContract, saveCompanyTemplate } from '../../lib/workforceApi';
import CompanyContractEditor from './CompanyContractEditor';
import { BusyLabel, EmptyState, btn, formatDate } from './WorkforceUi';

/** Client's reusable company contract: upload a .docx, check it, edit it, save it. */
export default function CompanyContractPanel({ template, onChange, onError, onSuccess = () => {} }) {
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const editor = useRef(null);
  const input = useRef(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const attempt = async (key, fn) => {
    setBusy(key);
    onError('');
    try {
      await fn();
    } catch (err) {
      onError(err.message);
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  const pick = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) attempt('import', async () => setDraft(await importCompanyContract(file)));
  };

  const uploadButton = (label, cls) => (
    <>
      <input
        ref={input}
        type="file"
        accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        className="hidden"
        onChange={pick}
      />
      <button type="button" disabled={!!busy} onClick={() => input.current?.click()} className={cls}>
        <BusyLabel busy={busy === 'import'} busyText="Reading file…">
          <Upload size={13} /> {label}
        </BusyLabel>
      </button>
    </>
  );

  if (draft) {
    return (
      <div className="space-y-4">
        {(draft.warnings || []).map((w) => (
          <p key={w} className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-800">
            {w}
          </p>
        ))}
        <p className="text-sm font-medium text-gray-600">
          Check that everything came across from <strong>{draft.fileName || draft.name}</strong>, change anything you like, then save. This is the
          version each new hire starts from.
        </p>
        <CompanyContractEditor ref={editor} value={draft} templateMode />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!!busy}
            onClick={() =>
              attempt('save', async () => {
                const { template: saved } = await saveCompanyTemplate({
                  name: draft.name,
                  fileName: draft.fileName,
                  document: editor.current.getDocument(),
                });
                setDraft(null);
                onSuccess('Your company contract is saved. You can send it with any hire.');
                onChange(saved);
              })
            }
            className={btn.accent}
          >
            <BusyLabel busy={busy === 'save'} busyText="Saving…">
              Save my contract
            </BusyLabel>
          </button>
          <button type="button" disabled={!!busy} onClick={() => setDraft(null)} className={btn.secondary}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (!template) {
    return (
      <EmptyState icon={FileText} title="No company contract yet" action={uploadButton('Upload Word file', btn.primary)}>
        Upload your contract as a Word (.docx) file. Your letterhead and clause numbering are kept, and you can edit every word for each hire.
      </EmptyState>
    );
  }

  return (
    <div className="space-y-4">
    <div className="flex flex-col gap-4 rounded-2xl border border-gray-200 px-5 py-4 md:flex-row md:items-center md:justify-between">
      <div>
        <p className="text-sm font-black text-black">{template.name}</p>
        <p className="mt-1 text-[11px] font-medium text-gray-500">
          {template.fileName ? `${template.fileName} · ` : ''}updated {formatDate(template.updatedAt)}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={!!busy} onClick={() => setDraft(template)} className={btn.smallDark}>
          <Pencil size={12} /> View & edit
        </button>
        {uploadButton('Replace', btn.small)}
        {confirming ? (
          <>
            <button
              type="button"
              disabled={!!busy}
              onClick={() =>
                attempt('delete', async () => {
                  await deleteCompanyTemplate();
                  setConfirming(false);
                  onSuccess('Company contract removed. Contracts already sent are not affected.');
                  onChange(null);
                })
              }
              className={btn.smallDark}
            >
              Yes, remove
            </button>
            <button type="button" onClick={() => setConfirming(false)} className={btn.small}>
              Keep
            </button>
          </>
        ) : (
          <button type="button" disabled={!!busy} onClick={() => setConfirming(true)} className={btn.small}>
            <Trash2 size={12} /> Remove
          </button>
        )}
      </div>
    </div>
      <p className="text-xs font-medium text-gray-600">
        This is your master copy, not one person&apos;s contract. To write one for a specific person, choose them in the <strong>Hire</strong> tab. After it
        is sent, edit it from the <strong>Contracts</strong> tab until both sides have signed.
      </p>
    </div>
  );
}
