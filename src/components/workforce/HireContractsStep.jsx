import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { draftCompanyContract, saveCompanyTemplate } from '../../lib/workforceApi';
import CompanyContractEditor from './CompanyContractEditor';
import CompanyContractPanel from './CompanyContractPanel';
import { BusyLabel, btn } from './WorkforceUi';

const OPTIONS = [
  ['both', 'Both contracts', 'Recommended. The talent signs the BYG Hires agreement and your company contract.'],
  ['byg', 'BYG Hires contract only', 'You, the talent and BYG Hires sign one agreement.'],
  ['client', 'My company contract only', 'You and the talent sign your contract. You accept the BYG platform terms instead.'],
];

/**
 * Choose which contracts go out with a hire, and tailor the company contract to this talent.
 * ref.getChoice() → fields for the hire request; ref.keepEdits() before unmounting.
 */
const HireContractsStep = forwardRef(function HireContractsStep(
  { mode, onMode, template, onTemplate, terms, termsReady, draft, onDraft, platformTerms, accepted, onAccepted, talentName, onError },
  ref
) {
  const editor = useRef(null);
  const [busy, setBusy] = useState(null);
  const [saved, setSaved] = useState(false);
  const termsKey = JSON.stringify(terms);
  const stale = draft && draft.termsKey !== termsKey;

  const current = () => editor.current?.getDocument() || draft?.value.document;

  useImperativeHandle(ref, () => ({
    getChoice: () =>
      mode === 'byg'
        ? { contractMode: 'byg' }
        : {
            contractMode: mode,
            clientDocument: current(),
            ...(mode === 'client' ? { acceptPlatformTerms: accepted, platformTermsVersion: platformTerms?.version } : {}),
          },
    keepEdits: () => {
      if (draft) onDraft({ ...draft, value: { ...draft.value, document: current() } });
    },
  }));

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

  // The contract follows the hire form by itself: created once, then only its yellow text is updated.
  const wanted = mode !== 'byg' && termsReady && (template || draft) && (!draft || stale);
  const [failedKey, setFailedKey] = useState(null);
  useEffect(() => {
    if (!wanted || failedKey === termsKey) return undefined;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const value = await draftCompanyContract(terms);
        if (cancelled) return;
        if (draft) {
          editor.current.setHireValues(value.values);
          onDraft({ ...draft, termsKey });
        } else onDraft({ value, termsKey });
        onError('');
        setSaved(false);
      } catch (err) {
        if (cancelled) return;
        setFailedKey(termsKey);
        onError(err.message);
      }
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [wanted, termsKey, failedKey]);

  return (
    <div className="mt-8 border-t border-gray-100 pt-6">
      <p className="text-[10px] font-black uppercase tracking-widest text-gray-500">Contracts to send</p>
      <div className="mt-3 grid gap-2" role="radiogroup" aria-label="Contracts to send">
        {OPTIONS.map(([id, label, hint]) => (
          <label
            key={id}
            className={`flex cursor-pointer items-start gap-3 rounded-2xl border px-4 py-3 ${mode === id ? 'border-black bg-gray-50' : 'border-gray-200 hover:border-gray-400'}`}
          >
            <input type="radio" name="contract-mode" className="mt-1 accent-[#ff3d3d]" checked={mode === id} onChange={() => onMode(id)} />
            <span>
              <span className="block text-sm font-black text-black">{label}</span>
              <span className="block text-[11px] font-medium text-gray-500">{hint}</span>
            </span>
          </label>
        ))}
      </div>

      <div className={mode === 'byg' ? 'hidden' : 'mt-5 space-y-4'}>
        {!template && !draft ? <CompanyContractPanel template={null} onChange={onTemplate} onError={onError} /> : null}
        {wanted && failedKey === termsKey ? (
          <button type="button" onClick={() => setFailedKey(null)} className={btn.smallDark}>
            <RefreshCw size={12} /> Try again
          </button>
        ) : template && !draft ? (
          <p className="rounded-xl bg-gray-50 px-4 py-3 text-xs font-semibold text-gray-600">
            {termsReady
              ? 'Preparing the contract…'
              : `Enter the pay, position and start date above. ${talentName || 'This talent'}’s copy of ${template.name} then opens here, ready to edit.`}
          </p>
        ) : null}
        {draft ? (
          <>
            <p className="text-xs font-medium text-gray-600">
              This copy is only for <strong>{talentName || 'this talent'}</strong>. Your saved template does not change.
            </p>
            <CompanyContractEditor ref={editor} value={draft.value} talentName={talentName} />
            <button
              type="button"
              disabled={!!busy}
              onClick={() =>
                attempt('template', async () => {
                  const res = await saveCompanyTemplate({ name: template?.name, fileName: template?.fileName, document: current() });
                  onTemplate(res.template);
                  setSaved(true);
                })
              }
              className={btn.small}
            >
              <BusyLabel busy={busy === 'template'} busyText="Saving…">
                {saved ? 'Saved to my template' : 'Also save these changes to my template'}
              </BusyLabel>
            </button>
            <p className="text-[11px] font-medium text-gray-500">
              The details from step 1 become blanks again in the template. Anything personal you typed into a clause is saved as typed.
            </p>
          </>
        ) : null}

        {mode === 'client' && platformTerms ? (
          <div className="rounded-2xl border border-gray-200 bg-gray-50 p-5">
            <p className="text-[10px] font-black uppercase tracking-widest text-gray-500">BYG Hires platform terms</p>
            <ol className="mt-3 list-decimal space-y-1.5 pl-4 text-xs font-medium text-gray-700">
              {platformTerms.text.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ol>
            <label className="mt-4 flex items-start gap-3 text-xs font-bold text-black">
              <input type="checkbox" className="mt-0.5 accent-[#ff3d3d]" checked={accepted} onChange={(e) => onAccepted(e.target.checked)} />
              <span>I accept the BYG Hires platform terms for this hire.</span>
            </label>
          </div>
        ) : null}
      </div>
    </div>
  );
});

export default HireContractsStep;
