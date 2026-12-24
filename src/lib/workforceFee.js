/** Client totals are fee-inclusive: 650 @ 10% → fee 65, contractor 585. */

export function roundMoney(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function splitInclusiveTotal(gross, feePercent) {
  const total = roundMoney(gross);
  const p = Number(feePercent) || 0;
  if (!(total > 0)) return { total: 0, fee: 0, contractor: 0, feePercent: p };
  if (p <= 0) return { total, fee: 0, contractor: total, feePercent: 0 };
  const fee = roundMoney((total * p) / 100);
  const contractor = roundMoney(total - fee);
  return { total, fee, contractor, feePercent: p };
}

/** Rebuild all-in total from stored contractor net + fee %. */
export function clientTotalFromContractor(contractorAmount, feePercent) {
  const amount = roundMoney(contractorAmount);
  const p = Number(feePercent) || 0;
  if (p <= 0) return amount;
  const fee = roundMoney((amount * p) / (100 - p));
  return roundMoney(amount + fee);
}

/** First day of normal pay. Same month arithmetic as the backend's periods.js. */
function probationEnd(startDate, months) {
  const [y, m, d] = String(startDate).split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m + Number(months), 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + Number(months), Math.min(d, lastDay))).toISOString().slice(0, 10);
}

/** { amount, until } while the hire is on lower probation pay, otherwise null. */
export function probationNow(engagement, today = new Date().toISOString().slice(0, 10)) {
  const s = engagement?.salary;
  if (s?.probationAmount == null || !engagement.startDate) return null;
  const until = probationEnd(engagement.startDate, s.probationMonths);
  return today < until ? { amount: s.probationAmount, until } : null;
}
