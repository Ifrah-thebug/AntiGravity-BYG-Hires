import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { fetchAdminCandidateAssessments } from '../../lib/adminAssessments';
import { scoreBadgeClass } from '../../lib/skillAssessmentDisplay';

const STATUS_LABEL = {
  completed: 'Completed',
  in_progress: 'In progress',
  expired: 'Expired / abandoned',
  cancelled: 'Cancelled',
};

function fmtDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function durationLabel(start, end) {
  if (!start || !end) return null;
  const mins = Math.round((new Date(end) - new Date(start)) / 60000);
  return mins >= 0 ? `${mins} min` : null;
}

const AttemptCard = ({ attempt, defaultOpen }) => {
  const [open, setOpen] = useState(defaultOpen);
  const done = attempt.status === 'completed';
  const took = durationLabel(attempt.started_at, attempt.submitted_at);

  return (
    <div className="border border-gray-100 rounded-2xl overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-3 p-4 bg-gray-50 hover:bg-gray-100 text-left"
      >
        <div className="flex items-center gap-2 min-w-0">
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <div className="min-w-0">
            <p className="font-black text-sm truncate">{attempt.skill}</p>
            <p className="text-[10px] text-gray-500 font-semibold">
              {STATUS_LABEL[attempt.status] || attempt.status} ·{' '}
              {fmtDate(attempt.submitted_at || attempt.started_at)}
              {took ? ` · took ${took}` : ''}
            </p>
          </div>
        </div>
        {done && attempt.total_score != null && (
          <span
            className={`shrink-0 text-xs font-black px-3 py-1 rounded-full border ${scoreBadgeClass(
              attempt.total_score
            )}`}
          >
            {attempt.total_score}/100
          </span>
        )}
      </button>

      {open && (
        <div className="p-4 space-y-4">
          {attempt.feedback_summary && (
            <div className="p-3 bg-black/[0.03] rounded-xl">
              <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">
                AI summary
              </p>
              <p className="text-xs text-gray-700 leading-relaxed whitespace-pre-line">
                {attempt.feedback_summary}
              </p>
            </div>
          )}

          {attempt.items.map((item) => (
            <div key={item.id} className="space-y-2 border-t border-gray-100 pt-4 first:border-0 first:pt-0">
              <div className="flex items-start justify-between gap-3">
                <p className="text-xs font-black text-gray-900 leading-relaxed whitespace-pre-line">
                  Q{item.number}. {item.prompt}
                  {item.type && (
                    <span className="ml-2 text-[9px] font-black uppercase text-gray-400">{item.type}</span>
                  )}
                </p>
                {item.score != null && (
                  <span className="shrink-0 text-[11px] font-black text-gray-700">
                    {item.score}/{item.max_points ?? '—'}
                  </span>
                )}
              </div>
              <div className="p-3 bg-white border border-gray-200 rounded-xl">
                <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">
                  Candidate answer
                </p>
                <p className="text-xs text-gray-800 whitespace-pre-wrap break-words">
                  {String(item.answer || '').trim() || <em className="text-gray-400">No answer</em>}
                </p>
              </div>
              {item.feedback && (
                <p className="text-[11px] text-gray-500 leading-relaxed">
                  <span className="font-black text-gray-600">Grader: </span>
                  {item.feedback}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

const AdminAssessmentAttempts = ({ userId }) => {
  const [attempts, setAttempts] = useState(null);
  const [error, setError] = useState('');
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    setAttempts(null);
    setError('');
    fetchAdminCandidateAssessments(userId)
      .then((rows) => !cancelled && setAttempts(rows))
      .catch((err) => !cancelled && setError(err.message || 'Could not load assessments.'));
    return () => {
      cancelled = true;
    };
  }, [userId]);

  if (error) return <p className="text-xs text-red font-semibold">{error}</p>;
  if (!attempts) {
    return <p className="text-xs text-gray-400 font-semibold">Loading assessments…</p>;
  }

  const completed = attempts.filter((a) => a.status === 'completed');
  const others = attempts.filter((a) => a.status !== 'completed');
  const list = showAll ? attempts : completed;

  if (!attempts.length) {
    return <p className="text-xs text-gray-400 font-semibold">No skill assessments taken yet.</p>;
  }

  return (
    <div className="space-y-3">
      {list.length === 0 && (
        <p className="text-xs text-gray-400 font-semibold">No completed assessments yet.</p>
      )}
      {list.map((a, i) => (
        <AttemptCard key={a.id} attempt={a} defaultOpen={i === 0} />
      ))}
      {others.length > 0 && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="text-[10px] font-black uppercase tracking-widest text-gray-500 hover:text-red"
        >
          {showAll
            ? 'Hide unfinished attempts'
            : `Show ${others.length} unfinished attempt${others.length !== 1 ? 's' : ''}`}
        </button>
      )}
    </div>
  );
};

export default AdminAssessmentAttempts;
