import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { checkTalentDelete, deleteTalentProfile } from '../../lib/adminTalent';

/** Permanent delete, guarded by a server check and typing the talent's email. */
export default function DeleteTalentSection({ talent, onDeleted }) {
  const [check, setCheck] = useState(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const attempt = async (fn) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const matches = check && typed.trim().toLowerCase() === check.confirmText.toLowerCase();

  return (
    <div className="border-t border-gray-100 pt-6">
      {!check ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => attempt(async () => setCheck(await checkTalentDelete(talent.id)))}
          className="inline-flex items-center gap-2 text-xs font-black uppercase tracking-widest text-red hover:text-black disabled:opacity-40"
        >
          <Trash2 size={14} /> {busy ? 'Checking…' : 'Delete profile permanently'}
        </button>
      ) : check.blockers.length ? (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm font-semibold text-amber-900">
          <p className="font-black">This profile can’t be deleted yet</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {check.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
          <button type="button" onClick={() => setCheck(null)} className="mt-3 text-xs font-black uppercase underline">
            Close
          </button>
        </div>
      ) : (
        <div className="rounded-2xl border border-red/20 bg-red/5 p-5">
          <p className="text-sm font-black text-black">Delete {talent.displayName} permanently? This can’t be undone.</p>
          <p className="mt-2 text-xs font-medium leading-relaxed text-gray-700">
            Removes the profile, CV, photo, portfolio, interviews, assessments, chats and bank details
            {check.keepsLogin ? '. Their login stays, because it is also a client or ambassador account.' : ', and their login.'}
            {check.keepsRecords ? ' Past contracts, invoices and payout records are kept.' : ''}
          </p>
          <label className="mt-4 block text-xs font-bold text-black">
            Type <span className="select-all font-mono">{check.confirmText}</span> to confirm
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              className="mt-2 w-full rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm font-bold outline-none focus:border-red"
            />
          </label>
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              disabled={!matches || busy}
              onClick={() =>
                attempt(async () => {
                  await deleteTalentProfile(talent.id, typed);
                  onDeleted(talent);
                })
              }
              className="rounded-xl bg-red px-5 py-3 text-[10px] font-black uppercase tracking-widest text-white hover:bg-black disabled:opacity-40"
            >
              {busy ? 'Deleting…' : 'Delete permanently'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setCheck(null);
                setTyped('');
              }}
              className="rounded-xl border border-gray-200 bg-white px-5 py-3 text-[10px] font-black uppercase tracking-widest"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {error ? <p className="mt-3 text-xs font-bold text-red">{error}</p> : null}
    </div>
  );
}
