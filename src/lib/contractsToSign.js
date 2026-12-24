const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

/** Contracts waiting for this person's signature. role: 'client' | 'talent' */
export function contractsToSign({ contracts = [], engagements = [] }, role, email) {
  if (!email) return [];
  return contracts.filter((c) => {
    if (!['ready_to_sign', 'partially_signed'].includes(c.status)) return false;
    const eng = engagements.find((e) => e.id === c.engagementId);
    if (!eng || !same(role === 'client' ? eng.clientEmail : eng.talentEmail, email)) return false;
    return !(c.signatures || []).some((s) => s.role === role && s.signedAt);
  });
}
