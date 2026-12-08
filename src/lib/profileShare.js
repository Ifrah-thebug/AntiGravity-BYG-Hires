// Helpers for admins to copy / send a talent profile to a client.
// Talent contact details (email) are intentionally left out of anything shareable.

export function publicProfileUrl(profileId) {
  if (!profileId || typeof window === 'undefined') return '';
  return `${window.location.origin}/talent/${profileId}`;
}

function clientMonthlyFee(raw = {}) {
  const fee = Number(raw.directory_fee_usd) || Math.round((Number(raw.monthly_fee_usd) || 0) * 1.1);
  return fee > 0 ? `$${fee.toLocaleString()}/month` : '';
}

/** Plain-text profile summary suitable for pasting into email, WhatsApp, Slack, etc. */
export function buildProfileShareText(talent) {
  const raw = talent?.raw || {};
  const isLive = talent?.directoryStatus === 'approved';
  const lines = [];

  lines.push(talent.name);
  if (talent.role && talent.role !== '—') lines.push(talent.role);
  lines.push('');

  const exp = Number(raw.experience_years);
  if (exp > 0) lines.push(`Experience: ${exp} year${exp === 1 ? '' : 's'}`);
  const fee = clientMonthlyFee(raw);
  if (fee) lines.push(`Rate: ${fee}`);
  if (raw.availability) lines.push(`Availability: ${raw.availability}`);
  if (raw.best_skill) lines.push(`Top skill: ${raw.best_skill}`);
  if (talent.tags?.length) lines.push(`Skills: ${talent.tags.join(', ')}`);

  if (talent.bio && talent.bio !== '—') {
    lines.push('', 'About:', talent.bio);
  }

  if (isLive) {
    lines.push('', `View full profile: ${publicProfileUrl(talent.id)}`);
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export async function copyToClipboard(text) {
  if (navigator.clipboard?.writeText && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  // Fallback for non-secure contexts (e.g. LAN IP during dev).
  const el = document.createElement('textarea');
  el.value = text;
  el.setAttribute('readonly', '');
  el.style.position = 'fixed';
  el.style.opacity = '0';
  document.body.appendChild(el);
  el.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(el);
  if (!ok) throw new Error('Copy failed');
}

export function buildProfileMailto(talent, to = '') {
  const subject = `Candidate profile: ${talent.name}${talent.role && talent.role !== '—' ? ` – ${talent.role}` : ''}`;
  const body = `Hi,\n\nPlease find a candidate profile below.\n\n${buildProfileShareText(talent)}\n\nBest regards`;
  return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
