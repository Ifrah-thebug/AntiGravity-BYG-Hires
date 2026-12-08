// Helpers for admins to share a talent's public profile link.

export function publicProfileUrl(profileId) {
  if (!profileId || typeof window === 'undefined') return '';
  return `${window.location.origin}/talent/${profileId}`;
}

export function publicPortfolioUrl(profileId) {
  const profileUrl = publicProfileUrl(profileId);
  return profileUrl ? `${profileUrl}/portfolio` : '';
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
