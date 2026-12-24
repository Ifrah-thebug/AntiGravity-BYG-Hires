import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Eye, FileSignature, Search } from 'lucide-react';
import { clientHireTalent, previewWorkforceContract } from '../../lib/workforceApi';
import { splitInclusiveTotal } from '../../lib/workforceFee';
import { BusyLabel, DocumentPreview, Field, Money, btn, inputClass } from './WorkforceUi';
import { DEFAULT_PROBATION_MONTHS, ProbationFields, probationIssue } from './ProbationFields';
import SignatureCapture, { signatureReady } from '../SignatureCapture';
import HireContractsStep from './HireContractsStep';
import TalentHrDetailsCard from './TalentHrDetailsCard';

const today = () => new Date().toISOString().slice(0, 10);
const CADENCE_LABEL = { monthly: 'month', biweekly: '2 weeks', weekly: 'week' };

/**
 * Client hires a specific directory talent. The amount they enter is all-in
 * (platform fee included); BYG fee % is set server-side.
 */
export default function ClientHireWizard({
  talent,
  jobs = [],
  defaultFeePercent = 0,
  currencies = ['USD'],
  initialTalentId = null,
  initialJobId = null,
  companyTemplate = null,
  onTemplateChange,
  platformTerms = null,
  onHired,
  onError,
}) {
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState(initialTalentId);
  const [step, setStep] = useState(initialTalentId ? 2 : 1);
  const [terms, setTerms] = useState({
    jobId: initialJobId || '',
    roleTitle: '',
    salaryAmount: '',
    probationAmount: '',
    probationMonths: String(DEFAULT_PROBATION_MONTHS),
    currency: 'USD',
    cadence: 'monthly',
    startDate: today(),
  });
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(null);
  const [contractMode, setContractMode] = useState(null);
  const [draft, setDraft] = useState(null);
  const [accepted, setAccepted] = useState(false);
  const [signatureData, setSignatureData] = useState('');
  const [consent, setConsent] = useState(false);
  const [companyOpen, setCompanyOpen] = useState(false);
  const [companyRead, setCompanyRead] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const contractsStep = useRef(null);
  // A client who uploaded a contract normally wants both signed.
  const mode = contractMode || (companyTemplate ? 'both' : 'byg');

  const selected = useMemo(() => talent.find((t) => String(t.id) === String(selectedId)) || null, [talent, selectedId]);
  const openJobs = jobs.filter((j) => j.status === 'open' || j.status === 'on_hold');

  useEffect(() => {
    if (!initialTalentId) return;
    setSelectedId(initialTalentId);
    setStep(2);
  }, [initialTalentId]);

  useEffect(() => {
    if (initialJobId) setTerms((t) => ({ ...t, jobId: initialJobId }));
  }, [initialJobId]);

  // Prefill terms from the talent profile / linked job.
  useEffect(() => {
    if (!selected) return;
    const job = openJobs.find((j) => j.id === terms.jobId);
    setTerms((t) => ({
      ...t,
      roleTitle: t.roleTitle || job?.title || selected.jobTitle || 'Remote contractor',
      salaryAmount: t.salaryAmount || (selected.suggestedSalary ? String(selected.suggestedSalary) : ''),
      currency: job?.currency || t.currency,
    }));
  }, [selected?.id, terms.jobId]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? talent.filter((t) => t.name?.toLowerCase().includes(q) || t.jobTitle?.toLowerCase().includes(q))
      : talent;
    return list.slice(0, 40);
  }, [talent, query]);

  const gross = Number(terms.salaryAmount) || 0;
  const { total, fee, contractor } = splitInclusiveTotal(gross, defaultFeePercent);
  const probationError = probationIssue(terms.probationAmount, gross);
  const probation = !probationError && Number(terms.probationAmount) > 0 ? splitInclusiveTotal(Number(terms.probationAmount), defaultFeePercent) : null;
  const termsReady = Boolean(selected && !probationError && gross > 0 && terms.roleTitle.trim() && terms.startDate);

  const takeHome = (pay, receives) =>
    pay > 0 ? (
      <>
        Talent receives{' '}
        <strong className="text-black">
          <Money value={receives} currency={terms.currency} />
        </strong>
        {defaultFeePercent > 0 ? ` after the ${defaultFeePercent}% BYG fee` : ''}
      </>
    ) : null;

  const body = () => ({
    talentId: selected.id,
    jobId: terms.jobId || undefined,
    roleTitle: terms.roleTitle.trim(),
    // All-in total — server splits to contractor net + platform fee.
    salaryAmount: gross,
    probationAmount: probation ? probation.total : undefined,
    probationMonths: Number(terms.probationMonths),
    currency: terms.currency,
    cadence: terms.cadence,
    startDate: terms.startDate,
  });

  const contractsIssue = probationError
    ? probationError
    : !termsReady
    ? 'Enter the pay, position and start date first.'
    : mode === 'byg'
      ? null
      : !draft
        ? companyTemplate
          ? 'Preparing your company contract…'
          : 'Upload your company contract before hiring.'
        : draft.termsKey !== JSON.stringify(body())
          ? 'Updating your company contract…'
          : mode === 'client' && !accepted
            ? 'Accept the BYG platform terms to continue.'
            : null;
  // Nobody signs a contract they were not shown.
  const unread =
    mode !== 'byg' && !companyRead
      ? 'Open and read your company contract above before signing.'
      : mode !== 'client' && !preview
        ? 'Open and read the BYG contract above before signing.'
        : null;
  const blocker =
    contractsIssue ||
    unread ||
    (!signatureReady(signatureData) ? 'Add your signature.' : !consent ? 'Tick the box to confirm you agree.' : null);
  const canSubmit = !blocker;

  const set = (k) => (e) => {
    setTerms((t) => ({ ...t, [k]: e.target.value }));
    setPreview('');
    setCompanyRead(companyOpen); // an open contract updates in view; a closed one has to be read again
    setConsent(false);
  };

  const loadPreview = async () => {
    if (preview) {
      setPreviewOpen((v) => !v);
      return;
    }
    setBusy('preview');
    onError('');
    try {
      setPreview((await previewWorkforceContract(body())).renderedHtml || '');
      setPreviewOpen(true);
    } catch (err) {
      onError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const confirm = async () => {
    setBusy('hire');
    onError('');
    try {
      const res = await clientHireTalent({ ...body(), ...contractsStep.current.getChoice(), signatureData, consent });
      onHired(res, selected);
    } catch (err) {
      onError(err.message);
    } finally {
      setBusy(null);
    }
  };

  if (step === 1) {
    return (
      <div>
        <div className="relative">
          <Search size={15} className="pointer-events-none absolute left-4 top-1/2 mt-[3px] -translate-y-1/2 text-gray-400" />
          <input
            className={`${inputClass} pl-10`}
            placeholder="Search the talent directory by name or role…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="mt-4 grid max-h-[26rem] gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
          {filtered.length === 0 ? (
            <p className="p-4 text-sm font-medium text-gray-500">No talent matches that search.</p>
          ) : (
            filtered.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  if (String(t.id) !== String(selectedId)) {
                    setTerms((prev) => ({ ...prev, roleTitle: '', salaryAmount: '', probationAmount: '' }));
                    setPreview('');
                    setDraft(null);
                    setCompanyOpen(false);
                    setCompanyRead(false);
                    setAccepted(false);
                    setConsent(false);
                  }
                  setSelectedId(t.id);
                  setStep(2);
                }}
                className="flex items-center justify-between gap-3 rounded-2xl border border-gray-200 bg-white px-4 py-3 text-left transition-colors hover:border-black"
              >
                <span>
                  <span className="block text-sm font-black text-black">{t.name || 'BYG talent'}</span>
                  <span className="block text-[11px] font-medium text-gray-500">{t.jobTitle || 'Remote professional'}</span>
                </span>
                {t.suggestedSalary ? (
                  <span className="whitespace-nowrap text-[11px] font-black text-gray-700">
                    <Money value={t.suggestedSalary} />
                    <span className="font-medium text-gray-400">/mo</span>
                  </span>
                ) : null}
              </button>
            ))
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <div>
        <div className="mb-5 flex items-center justify-between gap-3 rounded-2xl border border-gray-200 bg-gray-50 px-4 py-3">
          <div>
            <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Hiring</p>
            <p className="text-sm font-black text-black">{selected?.name || 'Selected talent'}</p>
          </div>
          <button type="button" onClick={() => {
              contractsStep.current?.keepEdits();
              setStep(1);
            }} className={btn.small}>
            Change
          </button>
        </div>

        {selected?.id ? (
          <div className="mb-5">
            <TalentHrDetailsCard
              variant="client"
              talentId={selected.id}
              talentName={selected.name}
            />
          </div>
        ) : null}

        <section className="rounded-2xl border border-gray-200 p-5">
        <p className="mb-4 text-sm font-black text-black">1. Job and pay</p>
        <div className="grid gap-4 sm:grid-cols-2">
          {openJobs.length ? (
            <Field label="For job (optional)" className="sm:col-span-2">
              <select className={inputClass} value={terms.jobId} onChange={set('jobId')}>
                <option value="">Not linked to a job</option>
                {openJobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.title}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          <Field label="Position">
            <input
              className={inputClass}
              value={terms.roleTitle}
              maxLength={140}
              onChange={set('roleTitle')}
              placeholder="e.g. Senior Support Specialist"
            />
          </Field>
          <Field label="Start date">
            <input type="date" className={inputClass} value={terms.startDate} onChange={set('startDate')} />
          </Field>
          <Field label="You pay" hint={takeHome(total, contractor) || 'BYG’s platform fee is included in this amount.'}>
            <input
              name="salaryAmount"
              className={inputClass}
              inputMode="decimal"
              value={terms.salaryAmount}
              onChange={set('salaryAmount')}
              placeholder="e.g. 650"
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Currency">
              <select className={inputClass} value={terms.currency} onChange={set('currency')}>
                {currencies.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </Field>
            <Field label="Per">
              <select className={inputClass} value={terms.cadence} onChange={set('cadence')}>
                <option value="monthly">Month</option>
                <option value="biweekly">2 weeks</option>
                <option value="weekly">Week</option>
              </select>
            </Field>
          </div>
          <ProbationFields
            className="sm:col-span-2 !gap-4"
            amount={terms.probationAmount}
            months={terms.probationMonths}
            onAmount={set('probationAmount')}
            onMonths={set('probationMonths')}
            amountHint={(probation && takeHome(probation.total, probation.contractor)) || 'Leave empty if pay is the same.'}
          />
          {probationError ? <p className="-mt-2 text-[11px] font-semibold text-red sm:col-span-2">{probationError}</p> : null}
        </div>
        </section>

        <HireContractsStep
          ref={contractsStep}
          mode={mode}
          onMode={(m) => {
            setContractMode(m);
            setConsent(false);
          }}
          template={companyTemplate}
          onTemplate={onTemplateChange}
          terms={selected ? body() : null}
          termsReady={termsReady}
          draft={draft}
          onDraft={setDraft}
          platformTerms={platformTerms}
          accepted={accepted}
          onAccepted={setAccepted}
          talentName={selected?.name}
          onError={onError}
          open={companyOpen}
          onOpen={(v) => {
            setCompanyOpen(v);
            if (v) setCompanyRead(true);
          }}
        >

          {mode !== 'client' ? (
            <div className="rounded-2xl border border-gray-200 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-black text-black">BYG Hires contract</p>
                  <p className="text-[11px] font-medium text-gray-500">Filled in for you. Nothing to edit.</p>
                </div>
                <button type="button" disabled={!termsReady || busy} onClick={loadPreview} className={btn.small}>
                  <BusyLabel busy={busy === 'preview'} busyText="Preparing…">
                    <Eye size={12} /> {preview && previewOpen ? 'Close' : 'Read'}
                  </BusyLabel>
                </button>
              </div>
              {preview && previewOpen ? (
                <div className="mt-4">
                  <DocumentPreview html={preview} />
                </div>
              ) : null}
            </div>
          ) : null}
        </HireContractsStep>

        <div className="mt-5 rounded-2xl border border-gray-200 p-5">
          <p className="text-sm font-black text-black">3. Sign and hire</p>
          <p className="mb-4 mt-1 text-[11px] font-medium text-gray-500">
            {mode === 'both' ? 'One signature goes on both contracts. ' : ''}
            {selected?.name || 'The talent'} receives {mode === 'both' ? 'them' : 'the contract'} already signed by you.
          </p>
          <SignatureCapture value={signatureData} onChange={setSignatureData} />
          <label className="mt-4 flex items-start gap-3 text-xs font-semibold text-gray-700">
            <input type="checkbox" className="mt-0.5 accent-[#ff3d3d]" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>
              I have read and agree to{' '}
              {mode === 'both'
                ? 'the BYG Hires Independent Contractor Agreement and my company contract'
                : mode === 'client'
                  ? 'my company contract'
                  : 'the BYG Hires Independent Contractor Agreement'}
              , and I accept that my electronic signature is legally binding.
            </span>
          </label>
          {blocker ? <p className="mt-4 text-[11px] font-bold text-black">{blocker}</p> : null}
          <button type="button" disabled={!canSubmit || busy} onClick={confirm} className={`${btn.accent} mt-4 w-full sm:w-auto`}>
            <BusyLabel busy={busy === 'hire'} busyText="Signing & sending…">
              <FileSignature size={14} /> Sign &amp; hire {selected?.name?.split(' ')[0] || 'talent'} <ArrowRight size={14} />
            </BusyLabel>
          </button>
        </div>
      </div>

      <aside className="h-fit rounded-[2rem] border border-gray-200 bg-white p-6 shadow-xl">
        <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">You pay per {CADENCE_LABEL[terms.cadence]}</p>
        <p className="mt-2 text-3xl font-black tracking-tight text-black">
          <Money value={total} currency={terms.currency} />
        </p>
        <p className="mt-1 text-[11px] font-medium text-gray-500">
          Talent <Money value={contractor} currency={terms.currency} /> + BYG fee <Money value={fee} currency={terms.currency} /> ({defaultFeePercent}%)
        </p>
        {probation ? (
          <div className="mt-4 rounded-xl bg-gray-50 px-3 py-3">
            <p className="text-[11px] font-black text-black">
              First {terms.probationMonths === '1' ? 'month' : `${terms.probationMonths} months`} (probation):{' '}
              <Money value={probation.total} currency={terms.currency} />
            </p>
            <p className="mt-0.5 text-[11px] font-medium text-gray-500">
              Talent <Money value={probation.contractor} currency={terms.currency} /> + BYG fee{' '}
              <Money value={probation.fee} currency={terms.currency} />. Full pay starts after that automatically.
            </p>
          </div>
        ) : null}
        <ol className="mt-6 space-y-2 border-t border-gray-100 pt-5 text-[11px] font-medium text-gray-500">
          <li>1. You sign once below. The talent is emailed {mode === 'both' ? 'both contracts' : 'the contract'} with your signature on.</li>
          <li>
            2.{' '}
            {mode === 'client'
              ? 'The talent signs your company contract.'
              : `The talent signs, then BYG Hires countersigns${mode === 'both' ? ' the BYG contract' : ''}.`}
          </li>
          <li>
            3. First invoice is issued once {mode === 'both' ? 'both contracts are fully signed' : mode === 'client' ? 'the talent has signed' : 'everyone has signed'} — pay by card, wallet, or manually.
          </li>
        </ol>
        <p className="mt-4 rounded-xl border border-red/15 bg-red/5 px-3 py-2.5 text-[11px] font-semibold leading-relaxed text-red">
          The talent is emailed as soon as you click Sign &amp; hire.
        </p>
      </aside>
    </div>
  );
}
