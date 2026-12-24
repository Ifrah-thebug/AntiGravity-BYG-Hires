import React from 'react';
import { probationNow } from '../../lib/workforceFee';
import { Field, Money, formatDate, inputClass } from './WorkforceUi';

export const DEFAULT_PROBATION_MONTHS = 3;

/** Error text for the probation boxes, or null. An empty amount means the same pay from day one. */
export function probationIssue(amount, normalPay) {
  if (String(amount ?? '').trim() === '') return null;
  const n = Number(amount);
  if (!(n > 0)) return 'Enter the probation pay as a number, or leave it empty.';
  return n > Number(normalPay) ? 'Pay during probation cannot be more than the normal pay.' : null;
}

/** Optional lower pay for the first months. Used wherever pay is entered. */
export function ProbationFields({ amount, months, onAmount, onMonths, className = '', amountHint = 'Leave empty if pay is the same. Platform fee included.' }) {
  return (
    <div className={`grid grid-cols-2 gap-3 ${className}`}>
      <Field label="Pay during probation" hint={amountHint}>
        <input
          name="probationAmount"
          className={inputClass}
          inputMode="decimal"
          value={amount}
          onChange={onAmount}
          placeholder="Same as normal pay"
        />
      </Field>
      <Field label="Probation length">
        <select name="probationMonths" className={inputClass} value={months} onChange={onMonths}>
          {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              {n} month{n > 1 ? 's' : ''}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

const plural = (n) => (Number(n) === 1 ? 'month' : `${n} months`);

/** " · first 3 months 1,800" after a contract's normal pay. */
export function ProbationNote({ fields }) {
  if (!fields?.probation_salary) return null;
  return (
    <>
      {' '}
      (first {plural(fields.probation_months)} <Money value={fields.probation_salary} currency={fields.currency} />)
    </>
  );
}

/** What a hire's pay is today, with the change date while on probation. */
export function CurrentPay({ engagement }) {
  const s = engagement.salary;
  const probation = probationNow(engagement);
  return (
    <>
      <Money value={probation ? probation.amount : s?.amount} currency={s?.currency} />
      <span className="text-[11px] font-medium text-gray-400"> / {s?.cadence}</span>
      {probation ? (
        <span className="block text-[11px] font-medium text-gray-500">
          Probation pay. <Money value={s.amount} currency={s.currency} /> for periods from {formatDate(probation.until)}
        </span>
      ) : null}
    </>
  );
}
