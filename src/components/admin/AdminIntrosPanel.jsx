import React, { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Search,
  Calendar,
  CalendarClock,
  X,
  ExternalLink,
  Video,
  AlertTriangle,
  CheckCircle2,
  Clock,
  User,
  Building2,
  Mail,
  Ban,
  RefreshCw,
} from 'lucide-react';
import {
  fetchAdminIntros,
  fetchAdminIntroSlots,
  cancelAdminIntro,
  rescheduleAdminIntro,
} from '../../lib/adminIntros';

const ACTIVE = new Set(['pending', 'confirmed', 'accepted']);

const STATUS_CLASS = {
  accepted: 'bg-green-50 text-green-700 border-green-100',
  confirmed: 'bg-green-50 text-green-700 border-green-100',
  pending: 'bg-amber-50 text-amber-700 border-amber-100',
  cancelled: 'bg-gray-100 text-gray-500 border-gray-200',
  canceled: 'bg-gray-100 text-gray-500 border-gray-200',
  rejected: 'bg-red/5 text-red border-red/10',
};

const FILTERS = [
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'past', label: 'Past' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'all', label: 'All' },
];

const BROWSER_TZ = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time';
  } catch {
    return 'local time';
  }
})();

function isActive(call) {
  return ACTIVE.has(String(call?.status || '').toLowerCase());
}

function isFuture(call) {
  const t = new Date(call?.startAt || 0).getTime();
  return Number.isFinite(t) && t > Date.now();
}

function statusClass(status) {
  return STATUS_CLASS[String(status || '').toLowerCase()] || 'bg-gray-50 text-gray-600 border-gray-200';
}

function formatDateTime(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  } catch {
    return iso;
  }
}

function formatDayLabel(iso) {
  try {
    return new Date(iso).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  } catch {
    return iso;
  }
}

/** Same modal frame as the client detail modal (black header, rounded card). */
const ModalFrame = ({ title, subtitle, onClose, busy, children, footer }) => (
  <AnimatePresence>
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4"
      onClick={() => { if (!busy) onClose(); }}
    >
      <motion.div
        initial={{ scale: 0.95, opacity: 0, y: 20 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        exit={{ scale: 0.95, opacity: 0, y: 20 }}
        className="bg-white rounded-[2.5rem] max-w-2xl w-full shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bg-black text-white p-8 relative shrink-0">
          <div className="absolute top-0 right-0 w-48 h-48 bg-red rounded-full blur-[100px] opacity-20 -mr-16 -mt-16 pointer-events-none" />
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="absolute top-5 right-5 w-9 h-9 bg-white/10 hover:bg-white/20 rounded-full flex items-center justify-center disabled:opacity-40"
          >
            <X size={16} />
          </button>
          <div className="relative z-10 space-y-2 pr-10">
            <h2 className="text-2xl font-black tracking-tight">{title}</h2>
            {subtitle}
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-6 sm:p-8 space-y-5">{children}</div>
        {footer ? <div className="shrink-0 border-t border-gray-100 p-5 sm:px-8 flex flex-wrap justify-end gap-3">{footer}</div> : null}
      </motion.div>
    </motion.div>
  </AnimatePresence>
);

function CallSummary({ call }) {
  return (
    <div className="space-y-1.5">
      <p className="text-red font-bold text-sm flex items-center gap-1.5">
        <Clock size={13} /> {formatDateTime(call.startAt)}
      </p>
      <p className="text-gray-300 text-xs font-semibold flex items-center gap-1.5">
        <User size={11} /> {call.talentName || 'Unknown talent'} · with {call.clientName || call.clientEmail || 'client'}
      </p>
    </div>
  );
}

const CancelModal = ({ call, onClose, onDone }) => {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const data = await cancelAdminIntro(call.id, reason.trim());
      onDone(data.call, data.note ? `Call cancelled. ${data.note}` : 'Call cancelled. Cal.com emailed the client, talent and HR.');
    } catch (err) {
      setError(err.message || 'Could not cancel the call.');
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title="Cancel call"
      subtitle={<CallSummary call={call} />}
      onClose={onClose}
      busy={busy}
      footer={(
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="px-5 py-3 bg-white border border-gray-200 hover:border-black text-black text-[10px] font-black uppercase tracking-widest rounded-xl transition-colors disabled:opacity-50"
          >
            Keep call
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={busy}
            className="px-5 py-3 bg-red hover:bg-black text-white text-[10px] font-black uppercase tracking-widest rounded-xl transition-colors disabled:opacity-50 flex items-center gap-2"
          >
            {busy ? <RefreshCw size={12} className="animate-spin" /> : <Ban size={12} />}
            {busy ? 'Cancelling…' : 'Cancel call'}
          </button>
        </>
      )}
    >
      <div className="p-4 bg-amber-50 border border-amber-100 text-amber-800 rounded-2xl text-sm font-semibold flex gap-2">
        <AlertTriangle size={16} className="shrink-0 mt-0.5" />
        <span>Cal.com will email the client, the talent and HR that this call is cancelled. The time becomes free for new bookings.</span>
      </div>
      <label className="block">
        <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Reason (sent in the Cal.com email)</span>
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          maxLength={500}
          placeholder="e.g. Candidate is unavailable"
          className="mt-2 w-full px-4 py-3 bg-white border border-gray-200 rounded-2xl text-sm font-semibold focus:border-red outline-none resize-none"
        />
      </label>
      {error && (
        <div className="p-4 bg-red/5 border border-red/20 text-red rounded-2xl text-sm font-semibold">{error}</div>
      )}
    </ModalFrame>
  );
};

const RescheduleModal = ({ call, onClose, onDone }) => {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [days, setDays] = useState([]);
  const [maxPerDay, setMaxPerDay] = useState(4);
  const [selected, setSelected] = useState(null); // { start, full }
  const [reason, setReason] = useState('');
  const [allowOverLimit, setAllowOverLimit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    setLoadError('');
    setSelected(null);
    try {
      const data = await fetchAdminIntroSlots(call.id);
      setDays(data.days || []);
      setMaxPerDay(data.maxPerDay || 4);
    } catch (err) {
      setLoadError(err.message || 'Could not load free times.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [call.id]);

  const submit = async () => {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const data = await rescheduleAdminIntro(call.id, {
        start: selected.start,
        reason: reason.trim(),
        allowOverLimit: selected.full ? allowOverLimit : false,
      });
      onDone(data.call, `Call moved to ${formatDateTime(selected.start)}. Cal.com emailed the client, talent and HR.`);
    } catch (err) {
      setError(err.message || 'Could not reschedule the call.');
      setBusy(false);
      if (err.code === 'HR_OR_TALENT_BUSY' || err.code === 'SLOT_UNAVAILABLE') load();
    }
  };

  const needsOverride = Boolean(selected?.full) && !allowOverLimit;

  return (
    <ModalFrame
      title="Reschedule call"
      subtitle={<CallSummary call={call} />}
      onClose={onClose}
      busy={busy}
      footer={(
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="px-5 py-3 bg-white border border-gray-200 hover:border-black text-black text-[10px] font-black uppercase tracking-widest rounded-xl transition-colors disabled:opacity-50"
          >
            Close
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={busy || !selected || needsOverride}
            className="px-5 py-3 bg-black hover:bg-red text-white text-[10px] font-black uppercase tracking-widest rounded-xl transition-colors disabled:opacity-40 flex items-center gap-2"
          >
            {busy ? <RefreshCw size={12} className="animate-spin" /> : <CalendarClock size={12} />}
            {busy ? 'Moving…' : selected ? `Move to ${formatTime(selected.start)}` : 'Pick a time'}
          </button>
        </>
      )}
    >
      <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-1.5">
        <Calendar size={11} /> Times when HR and {call.talentName || 'the talent'} are both free · shown in {BROWSER_TZ}
      </p>

      {loading ? (
        <div className="flex justify-center py-10">
          <div className="w-8 h-8 border-4 border-red/20 border-t-red rounded-full animate-spin" />
        </div>
      ) : loadError ? (
        <div className="p-4 bg-red/5 border border-red/20 text-red rounded-2xl text-sm font-semibold">
          <p>{loadError}</p>
          <button type="button" onClick={load} className="mt-3 text-xs font-black uppercase underline">Retry</button>
        </div>
      ) : days.length === 0 ? (
        <p className="text-sm text-gray-400 font-medium italic">
          No shared free time in the coming days. Check HR&apos;s and the talent&apos;s Cal.com availability.
        </p>
      ) : (
        <div className="space-y-3">
          {days.map((day) => (
            <div key={day.dayKey} className="rounded-2xl border border-gray-100 bg-gray-50/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <p className="font-black text-sm text-gray-900">{formatDayLabel(day.slots[0]?.start)}</p>
                <span className={`text-[9px] font-black uppercase tracking-widest px-2 py-1 rounded-full border ${
                  day.full ? 'bg-amber-50 text-amber-700 border-amber-100' : 'bg-white text-gray-500 border-gray-200'
                }`}>
                  {day.bookedCount}/{maxPerDay} booked{day.full ? ' · full' : ''}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {day.slots.map((slot) => {
                  const isSel = selected?.start === slot.start;
                  return (
                    <button
                      key={slot.start}
                      type="button"
                      disabled={busy}
                      onClick={() => { setSelected({ start: slot.start, full: day.full }); setError(''); }}
                      className={`px-3 py-2 rounded-xl text-xs font-black border transition-colors ${
                        isSel
                          ? 'bg-black text-white border-black'
                          : 'bg-white text-gray-800 border-gray-200 hover:border-red hover:text-red'
                      }`}
                    >
                      {formatTime(slot.start)}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {selected?.full && (
        <label className="flex items-start gap-3 p-4 bg-amber-50 border border-amber-100 rounded-2xl text-sm font-semibold text-amber-800 cursor-pointer">
          <input
            type="checkbox"
            checked={allowOverLimit}
            onChange={(e) => setAllowOverLimit(e.target.checked)}
            className="mt-1 accent-red"
          />
          <span>This talent already has {maxPerDay} calls that day. Tick to book it anyway.</span>
        </label>
      )}

      <label className="block">
        <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Reason (sent in the Cal.com email)</span>
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={2}
          maxLength={500}
          placeholder="e.g. Candidate asked to move to Monday"
          className="mt-2 w-full px-4 py-3 bg-white border border-gray-200 rounded-2xl text-sm font-semibold focus:border-red outline-none resize-none"
        />
      </label>

      {error && (
        <div className="p-4 bg-red/5 border border-red/20 text-red rounded-2xl text-sm font-semibold">{error}</div>
      )}
    </ModalFrame>
  );
};

const AdminIntrosPanel = () => {
  const [calls, setCalls] = useState([]);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('upcoming');
  const [cancelCall, setCancelCall] = useState(null);
  const [rescheduleCall, setRescheduleCall] = useState(null);
  const [notice, setNotice] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const data = await fetchAdminIntros();
      setCalls(data.calls || []);
      setStats(data.stats || null);
    } catch (err) {
      setError(err.message || 'Failed to load calls.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = calls.filter((c) => {
      if (filter === 'upcoming') return isActive(c) && isFuture(c);
      if (filter === 'past') return isActive(c) && !isFuture(c);
      if (filter === 'cancelled') return !isActive(c);
      return true;
    });
    if (filter === 'upcoming') {
      list = [...list].sort((a, b) => new Date(a.startAt || 0) - new Date(b.startAt || 0));
    }
    if (!q) return list;
    return list.filter((c) =>
      [c.talentName, c.clientName, c.clientEmail, c.company, c.title]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }, [calls, search, filter]);

  const handleDone = (updated, message) => {
    setCancelCall(null);
    setRescheduleCall(null);
    setNotice(message || 'Saved.');
    if (updated?.id) {
      setCalls((prev) => prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)));
    }
    load();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl md:text-4xl font-black tracking-tight">Intro calls</h1>
        <p className="text-gray-500 text-sm font-medium mt-2">
          Client intros and screening calls — cancel or move a call when a candidate or client asks.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <span className="px-3 py-1.5 bg-white border border-gray-200 rounded-full text-[10px] font-black text-gray-600 uppercase tracking-widest">
          {stats?.total ?? calls.length} call{(stats?.total ?? calls.length) !== 1 ? 's' : ''}
        </span>
        <span className="px-3 py-1.5 bg-green-50 border border-green-100 rounded-full text-[10px] font-black text-green-700 uppercase tracking-widest flex items-center gap-1">
          <CheckCircle2 size={11} /> {stats?.upcoming ?? 0} upcoming
        </span>
        <span className="px-3 py-1.5 bg-red/5 border border-red/10 rounded-full text-[10px] font-black text-red uppercase tracking-widest">
          {stats?.today ?? 0} today
        </span>
        <span className="px-3 py-1.5 bg-black text-white rounded-full text-[10px] font-black uppercase tracking-widest flex items-center gap-1">
          <Ban size={11} /> {stats?.cancelled ?? 0} cancelled
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-md">
          <Search size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search talent, client, email, company…"
            className="w-full pl-11 pr-4 py-3.5 bg-white border border-gray-200 rounded-2xl text-sm font-bold focus:border-red outline-none"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`px-4 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest border transition-colors ${
                filter === f.id
                  ? 'bg-black text-white border-black'
                  : 'bg-white text-gray-500 border-gray-200 hover:border-black hover:text-black'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">
        Times shown in your time zone ({BROWSER_TZ})
      </p>

      {notice && (
        <div className="p-4 bg-green-50 border border-green-100 text-green-800 rounded-2xl text-sm font-semibold flex items-start justify-between gap-3">
          <span className="flex items-center gap-2"><CheckCircle2 size={16} /> {notice}</span>
          <button type="button" onClick={() => setNotice('')} className="text-green-700 hover:text-black">
            <X size={14} />
          </button>
        </div>
      )}

      {error && (
        <div className="p-4 bg-red/5 border border-red/20 text-red rounded-2xl text-sm font-semibold">
          <p className="flex items-center gap-2">
            <AlertTriangle size={16} /> {error}
          </p>
          <p className="text-xs mt-2 opacity-80">
            Ensure the backend is running and you are signed in as super admin.
          </p>
          <button type="button" onClick={load} className="mt-3 text-xs font-black uppercase underline">
            Retry
          </button>
        </div>
      )}

      {loading && calls.length === 0 ? (
        <div className="flex justify-center py-20">
          <div className="w-10 h-10 border-4 border-red/20 border-t-red rounded-full animate-spin" />
        </div>
      ) : visible.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-[2rem] p-12 text-center shadow-sm">
          <div className="w-16 h-16 bg-gray-50 rounded-2xl flex items-center justify-center mx-auto mb-6">
            <Calendar size={28} className="text-gray-300" />
          </div>
          <p className="font-black text-gray-800 uppercase tracking-widest text-sm mb-2">No calls here</p>
          <p className="text-gray-500 text-sm font-medium max-w-md mx-auto leading-relaxed">
            Calls appear when a client books an intro or an ambassador books a screening call.
          </p>
        </div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-[2rem] overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px]">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50/80">
                  {['When', 'Talent', 'Client', 'Type', 'Status', 'Meeting', ''].map((h) => (
                    <th
                      key={h || 'action'}
                      className="text-left text-[10px] font-black text-gray-400 uppercase tracking-widest px-5 py-4"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.map((call) => (
                  <tr key={call.id} className="border-b border-gray-50 hover:bg-red/[0.02] transition-colors">
                    <td className="px-5 py-4">
                      <p className="font-black text-sm text-gray-900">{formatDateTime(call.startAt)}</p>
                      <p className="text-[11px] text-gray-400 truncate max-w-[220px]">{call.title}</p>
                    </td>
                    <td className="px-5 py-4">
                      <p className="font-black text-sm text-gray-900 flex items-center gap-1.5">
                        <User size={12} /> {call.talentName || '—'}
                      </p>
                      {call.talentJobTitle && (
                        <p className="text-[11px] text-gray-400 truncate max-w-[200px]">{call.talentJobTitle}</p>
                      )}
                    </td>
                    <td className="px-5 py-4">
                      <p className="font-black text-sm text-gray-900">{call.clientName || '—'}</p>
                      {call.clientEmail && (
                        <p className="text-[11px] text-gray-400 truncate max-w-[220px] flex items-center gap-1">
                          <Mail size={10} /> {call.clientEmail}
                        </p>
                      )}
                      {call.company && (
                        <p className="text-[11px] text-gray-400 truncate max-w-[220px] flex items-center gap-1">
                          <Building2 size={10} /> {call.company}
                        </p>
                      )}
                    </td>
                    <td className="px-5 py-4">
                      <span className={`text-[9px] font-black uppercase tracking-widest px-2 py-1 rounded-full border ${
                        call.kind === 'screening'
                          ? 'bg-black text-white border-black'
                          : 'bg-red/5 text-red border-red/10'
                      }`}>
                        {call.kind === 'screening' ? 'Screening' : 'Intro'}
                      </span>
                    </td>
                    <td className="px-5 py-4">
                      <span className={`text-[9px] font-black uppercase tracking-widest px-2 py-1 rounded-full border ${statusClass(call.status)}`}>
                        {call.status || 'unknown'}
                      </span>
                    </td>
                    <td className="px-5 py-4">
                      {call.meetingUrl && isActive(call) ? (
                        <a
                          href={call.meetingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-[10px] font-black text-red uppercase tracking-widest hover:text-black transition-colors"
                        >
                          <Video size={11} /> Join <ExternalLink size={10} />
                        </a>
                      ) : (
                        <span className="text-xs text-gray-300">—</span>
                      )}
                    </td>
                    <td className="px-5 py-4 text-right">
                      {call.canManage ? (
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => { setNotice(''); setRescheduleCall(call); }}
                            className="px-4 py-2 bg-black hover:bg-red text-white text-[10px] font-black uppercase tracking-widest rounded-xl transition-colors flex items-center gap-1.5"
                          >
                            <CalendarClock size={12} /> Reschedule
                          </button>
                          <button
                            type="button"
                            onClick={() => { setNotice(''); setCancelCall(call); }}
                            className="px-4 py-2 bg-white border border-gray-200 hover:border-red hover:text-red text-gray-700 text-[10px] font-black uppercase tracking-widest rounded-xl transition-colors flex items-center gap-1.5"
                          >
                            <Ban size={12} /> Cancel
                          </button>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {cancelCall && (
        <CancelModal call={cancelCall} onClose={() => setCancelCall(null)} onDone={handleDone} />
      )}
      {rescheduleCall && (
        <RescheduleModal call={rescheduleCall} onClose={() => setRescheduleCall(null)} onDone={handleDone} />
      )}
    </div>
  );
};

export default AdminIntrosPanel;
