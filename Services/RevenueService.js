const FinancialLedger = require("../Models/FinancialLedgerModel");
const MinuteTransaction = require("../Models/MinuteTransactionModel");
const { round2, sumMoney, safePercent } = require("../Utilis/money");

const SOURCE_LOAN_INTEREST = "loan_interest";
const SOURCE_SOCKET_MINUTES = "socket_minutes";

function d(v) { const dt = new Date(v || 0); return Number.isNaN(dt.getTime()) ? new Date(0) : dt; }
function inRange(date, start, end) { const t = d(date).getTime(); return (!start || t >= start.getTime()) && (!end || t < end.getTime()); }
function pad(n) { return String(n).padStart(2, "0"); }
function periodKey(date, period) {
  const dt = d(date); const y = dt.getFullYear(); const m = dt.getMonth() + 1; const day = dt.getDate();
  if (period === "daily") return `${y}-${pad(m)}-${pad(day)}`;
  if (period === "weekly") { const tmp = new Date(Date.UTC(y, dt.getMonth(), day)); const dayNum = tmp.getUTCDay() || 7; tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum); const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1)); const week = Math.ceil((((tmp - yearStart) / 86400000) + 1) / 7); return `${tmp.getUTCFullYear()}-W${pad(week)}`; }
  if (period === "quarterly") return `${y}-Q${Math.floor((m - 1) / 3) + 1}`;
  if (period === "yearly") return `${y}`;
  return `${y}-${pad(m)}`;
}

async function getRevenueTransactions({ startDate = null, endDate = null, source = null } = {}) {
  const start = startDate ? d(startDate) : null;
  const end = endDate ? d(endDate) : null;
  const endExclusive = end && start && end.getTime() === start.getTime() ? new Date(end.getTime() + 1) : end;

  const [ledger, minuteTxs] = await Promise.all([
    FinancialLedger.find({
      status: "posted",
      entryType: "inflow",
      activityType: { $in: ["loan_repayment_interest", "minutes_fee"] },
    }).lean(),
    MinuteTransaction.find({ status: "completed" }).lean(),
  ]);

  const txs = [];
  const loanRefs = new Set();
  const minuteRefs = new Set();

  for (const e of ledger) {
    const date = e.createdAt;
    if (!inRange(date, start, endExclusive)) continue;
    const src = e.activityType === "loan_repayment_interest" ? SOURCE_LOAN_INTEREST : SOURCE_SOCKET_MINUTES;
    if (e.activityType === "loan_repayment_interest") loanRefs.add(String(e.reference || "")).add(String(e.relatedId || ""));
    if (e.activityType === "minutes_fee") minuteRefs.add(String(e.reference || ""));
    txs.push({
      id: String(e._id || ""), source: src, amount: round2(e.amount || 0), date,
      reference: e.reference || null, eventKey: e.eventKey || null, activityType: e.activityType,
      userId: e.userId ? String(e.userId) : null, relatedId: e.relatedId ? String(e.relatedId) : null,
      status: e.status || "posted", notes: e.notes || "",
    });
  }

  // Backward compatibility for completed SocketMinutes checkouts recorded before
  // minutes_fee ledger entries existed. Never add a checkout if its reference is
  // already represented in FinancialLedger. Revenue is contributionAmount, not
  // gross member payable incl. processing fee.
  for (const t of minuteTxs) {
    if (t.status !== "completed") continue;
    if (minuteRefs.has(String(t.reference || ""))) continue;
    const date = t.paidAt || t.createdAt || t.updatedAt;
    if (!inRange(date, start, endExclusive)) continue;
    const contribution = Number(t.metadata?.contributionAmount ?? t.amount ?? 0);
    txs.push({
      id: String(t._id || ""), source: SOURCE_SOCKET_MINUTES, amount: round2(contribution),
      date, reference: t.reference || null, eventKey: `minutes_fee:${t.reference}`, activityType: "minutes_fee",
      userId: t.userId ? String(t.userId) : null, relatedId: null, status: "completed",
      notes: `SocketMinutes ${t.metadata?.monthsCount ?? t.metadata?.monthsSettled ?? ""}`.trim(),
    });
  }

  // Fallback realized loan interest for disbursed loans missing a ledger row.
  // This is not projected interest and never includes loan principal. We only
  // add it when no loan_repayment_interest ledger entry exists for the loan.
  const Loan = require("../Models/LoanModel");
  const loans = await Loan.find({ disbursedAt: { $ne: null }, payoutStatus: "completed", interestAmount: { $gt: 0 }, status: { $nin: ["waiting_guarantor", "pending_review", "rejected", "withdrawn"] } }).lean();
  for (const loan of loans) {
    const ref = `INT_${loan.loanNumber}`;
    const id = String(loan._id || "");
    if (loanRefs.has(ref) || loanRefs.has(id)) continue;
    const date = loan.disbursedAt || loan.approvedAt || loan.createdAt;
    if (!inRange(date, start, endExclusive)) continue;
    txs.push({
      id, source: SOURCE_LOAN_INTEREST, amount: round2(loan.interestAmount || 0), date,
      reference: ref, eventKey: `loan_repayment_interest:${ref}`, activityType: "loan_repayment_interest",
      userId: loan.userId ? String(loan.userId) : null, relatedId: id, status: "realized", notes: `Loan ${loan.loanNumber}`,
    });
  }

  return txs.filter((t) => t.amount > 0 && (!source || source === "all" || t.source === source)).sort((a, b) => new Date(b.date) - new Date(a.date));
}

function summarize(txs, totalRevenue) {
  const loanInterest = sumMoney(txs.filter((t) => t.source === SOURCE_LOAN_INTEREST).map((t) => t.amount));
  const socketMinutes = sumMoney(txs.filter((t) => t.source === SOURCE_SOCKET_MINUTES).map((t) => t.amount));
  const total = round2(loanInterest + socketMinutes);
  return { totalRevenue: totalRevenue ?? total, loanInterestRevenue: loanInterest, socketMinutesRevenue: socketMinutes };
}

function periodSums(txs, period) {
  const map = {};
  for (const t of txs) { const key = periodKey(t.date, period); map[key] = map[key] || { loanInterest: 0, socketMinutes: 0, total: 0 }; const amt = Number(t.amount || 0); if (t.source === SOURCE_LOAN_INTEREST) map[key].loanInterest += amt; else map[key].socketMinutes += amt; map[key].total += amt; }
  return Object.entries(map).map(([periodValue, v]) => ({ period: periodValue, loanInterestRevenue: round2(v.loanInterest), socketMinutesRevenue: round2(v.socketMinutes), totalRevenue: round2(v.total) })).sort((a, b) => a.period.localeCompare(b.period));
}

async function getRevenueBreakdown({ startDate = null, endDate = null, source = null, period = "monthly" } = {}) {
  const txs = await getRevenueTransactions({ startDate, endDate, source });
  const s = summarize(txs);
  const total = s.totalRevenue;
  const breakdown = {
    totalRevenue: total,
    loanInterestRevenue: s.loanInterestRevenue,
    socketMinutesRevenue: s.socketMinutesRevenue,
    loanInterestPercentage: safePercent(s.loanInterestRevenue, total),
    socketMinutesPercentage: safePercent(s.socketMinutesRevenue, total),
  };
  const monthly = periodSums(txs, "monthly");
  const currentPeriod = monthly.at(-1)?.totalRevenue || 0;
  const previousPeriod = monthly.at(-2)?.totalRevenue || 0;
  return {
    ...breakdown,
    dailyRevenue: periodSums(txs, "daily"), weeklyRevenue: periodSums(txs, "weekly"), monthlyRevenue: monthly,
    quarterlyRevenue: periodSums(txs, "quarterly"), yearlyRevenue: periodSums(txs, "yearly"),
    trends: periodSums(txs, period),
    revenueGrowthRate: safePercent(currentPeriod - previousPeriod, previousPeriod),
    revenueGrowthAmount: round2(currentPeriod - previousPeriod),
    transactions: txs, transactionCount: txs.length,
  };
}

const RevenueService = { getRevenueBreakdown, getRevenueTransactions, SOURCE_LOAN_INTEREST, SOURCE_SOCKET_MINUTES };
module.exports = { RevenueService };