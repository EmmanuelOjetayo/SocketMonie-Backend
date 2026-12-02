/** Naira precision helpers: sums use integer kobo to avoid FP drift. */
function toNumber(value) { const n = Number(value); return Number.isFinite(n) ? n : 0; }
function toCents(value) { const n = toNumber(value); return Math.round((n + Number.EPSILON) * 100); }
function fromCents(cents) { return Math.round(Number(cents) || 0) / 100; }
function round2(value) { return fromCents(toCents(value)); }
function sumMoney(values) { return fromCents(values.reduce((s, v) => s + toCents(v), 0)); }
function safePercent(numerator, denominator) { return toNumber(denominator) === 0 ? 0 : round2((toNumber(numerator) / toNumber(denominator)) * 100); }
module.exports = { toNumber, toCents, fromCents, round2, sumMoney, safePercent };