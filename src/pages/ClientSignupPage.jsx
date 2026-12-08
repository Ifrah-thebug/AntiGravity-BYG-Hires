import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowRight, Building2, CheckCircle2, Mail, User } from 'lucide-react';
import { safeRedirectPath } from '../lib/safeRedirect';

const API_BASE = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/$/, '');

async function parseJson(resp) {
  const text = await resp.text();
  try {
    return JSON.parse(text || '{}');
  } catch {
    throw new Error('Invalid response from server.');
  }
}

const inputClass =
  'w-full px-4 py-3.5 bg-gray-50 border border-gray-200 rounded-xl text-sm font-bold focus:border-red outline-none';
const labelClass = 'text-[10px] font-bold text-gray-500 uppercase tracking-widest flex items-center gap-1.5';

export default function ClientSignupPage() {
  const [searchParams] = useSearchParams();
  const next = safeRedirectPath(searchParams.get('redirect'));
  const loginLink = next ? `/login?redirect=${encodeURIComponent(next)}` : '/login';

  const [form, setForm] = useState({ name: '', email: '', company: '' });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [alreadyActive, setAlreadyActive] = useState(false);
  const [sentTo, setSentTo] = useState('');
  const [devLink, setDevLink] = useState('');

  const update = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setAlreadyActive(false);
    setSubmitting(true);
    try {
      const resp = await fetch(`${API_BASE}/api/client/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, next }),
      });
      const data = await parseJson(resp);
      if (!resp.ok) {
        if (data.code === 'ALREADY_ACTIVE') setAlreadyActive(true);
        throw new Error(data.error || 'Could not create your account.');
      }
      setSentTo(form.email.trim().toLowerCase());
      setDevLink(data.devActivationUrl || '');
    } catch (err) {
      setError(
        /failed to fetch/i.test(err.message) ? 'Could not reach the server. Please try again.' : err.message
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="bg-white min-h-screen pt-20 pb-24 px-4 font-sans flex items-center justify-center">
      <div className="w-full max-w-md">
        <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="text-center mb-10">
          <p className="text-red font-black tracking-[0.2em] text-[10px] uppercase mb-3">For hiring teams</p>
          <h1 className="text-3xl md:text-4xl font-black text-black tracking-tight mb-3">Create a free client account</h1>
          <p className="text-gray-500 text-sm font-medium">
            Browse talent portfolios and request intros. Free, no commitment.
          </p>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          className="bg-white border border-gray-200 rounded-[2rem] shadow-xl p-8"
        >
          {sentTo ? (
            <div className="text-center space-y-4">
              <CheckCircle2 size={36} className="text-green-500 mx-auto" />
              <p className="font-black text-gray-900">Check your inbox</p>
              <p className="text-sm text-gray-500 font-medium leading-relaxed">
                We sent an activation link to <span className="font-black text-gray-800">{sentTo}</span>. Open it to set
                your password{next ? ' and you’ll be taken straight back to the portfolio' : ''}.
              </p>
              <p className="text-xs text-gray-400">Didn’t get it? Check spam, or submit the form again.</p>
              {devLink && (
                <a href={devLink} className="block text-xs font-black text-red underline break-all">
                  Dev: open activation link
                </a>
              )}
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-5">
              {error && (
                <div className="p-4 bg-red/5 border border-red/20 text-red rounded-2xl flex items-start gap-3 text-sm font-semibold">
                  <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                  <span>
                    {error}{' '}
                    {alreadyActive && (
                      <Link to={loginLink} className="underline font-black">
                        Sign in
                      </Link>
                    )}
                  </span>
                </div>
              )}

              <div className="space-y-1.5">
                <label className={labelClass}>
                  <User size={10} /> Full name
                </label>
                <input value={form.name} onChange={update('name')} required maxLength={120} className={inputClass} placeholder="Jane Smith" />
              </div>

              <div className="space-y-1.5">
                <label className={labelClass}>
                  <Mail size={10} /> Work email
                </label>
                <input
                  type="email"
                  value={form.email}
                  onChange={update('email')}
                  required
                  maxLength={200}
                  className={inputClass}
                  placeholder="jane@company.com"
                />
              </div>

              <div className="space-y-1.5">
                <label className={labelClass}>
                  <Building2 size={10} /> Company
                </label>
                <input value={form.company} onChange={update('company')} required maxLength={160} className={inputClass} placeholder="Acme Inc." />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-4 rounded-2xl font-black text-sm uppercase tracking-widest flex items-center justify-center gap-2 bg-black text-white hover:bg-red transition-colors disabled:opacity-60"
              >
                {submitting ? 'Creating account…' : 'Create account'}
                <ArrowRight size={14} />
              </button>

              <p className="text-center text-xs text-gray-500 font-medium">
                Already have an account?{' '}
                <Link to={loginLink} className="text-red font-bold hover:underline">
                  Sign in
                </Link>
              </p>
            </form>
          )}
        </motion.div>
      </div>
    </div>
  );
}
