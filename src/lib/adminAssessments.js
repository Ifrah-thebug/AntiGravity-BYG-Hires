import { supabase } from './supabase';

const API_BASE = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/$/, '');

async function adminGet(path) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('Not signed in.');
  const resp = await fetch(`${API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || 'Request failed.');
  return data;
}

/** { [userId]: { [skill]: latestScore } } */
export async function fetchAdminAssessmentScores() {
  const data = await adminGet('/api/admin/assessments/summary');
  return data.scores || {};
}

/** All attempts for one candidate, newest first, each with items: question/answer/score/feedback. */
export async function fetchAdminCandidateAssessments(userId) {
  const data = await adminGet(`/api/admin/assessments/user/${encodeURIComponent(userId)}`);
  return data.attempts || [];
}
