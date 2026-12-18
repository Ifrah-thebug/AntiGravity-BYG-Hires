import { supabase } from './supabase';

/** Prefer same-origin /api in Vite so proxy hits :5001 (avoids CORS Failed to fetch). */
const API_BASE = import.meta.env.DEV
  ? ''
  : (import.meta.env.VITE_BACKEND_URL || 'http://localhost:5001').replace(/\/$/, '');

async function getAuthHeaders(json = false) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) {
    throw new Error('You must be signed in as super admin.');
  }
  const headers = { Authorization: `Bearer ${session.access_token}` };
  if (json) headers['Content-Type'] = 'application/json';
  return headers;
}

async function parseJson(resp) {
  const text = await resp.text();
  try {
    return JSON.parse(text || '{}');
  } catch {
    throw new Error('Invalid response from server.');
  }
}

function apiError(data, fallback) {
  const err = new Error(data?.error || fallback);
  err.code = data?.code || null;
  return err;
}

export async function fetchAdminIntros() {
  const headers = await getAuthHeaders();
  const resp = await fetch(`${API_BASE}/api/admin/intros`, { headers });
  const data = await parseJson(resp);
  if (!resp.ok) throw apiError(data, 'Could not load calls.');
  return data;
}

export async function fetchAdminIntroSlots(id) {
  const headers = await getAuthHeaders();
  const resp = await fetch(`${API_BASE}/api/admin/intros/${encodeURIComponent(id)}/slots`, { headers });
  const data = await parseJson(resp);
  if (!resp.ok) throw apiError(data, 'Could not load free times.');
  return data;
}

export async function cancelAdminIntro(id, reason) {
  const headers = await getAuthHeaders(true);
  const resp = await fetch(`${API_BASE}/api/admin/intros/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ reason: reason || '' }),
  });
  const data = await parseJson(resp);
  if (!resp.ok) throw apiError(data, 'Could not cancel the call.');
  return data;
}

export async function rescheduleAdminIntro(id, { start, reason, allowOverLimit = false }) {
  const headers = await getAuthHeaders(true);
  const resp = await fetch(`${API_BASE}/api/admin/intros/${encodeURIComponent(id)}/reschedule`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ start, reason: reason || '', allowOverLimit }),
  });
  const data = await parseJson(resp);
  if (!resp.ok) throw apiError(data, 'Could not reschedule the call.');
  return data;
}
