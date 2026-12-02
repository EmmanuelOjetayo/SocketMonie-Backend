const FinancialLedger = require("../Models/FinancialLedgerModel");
const Loan = require("../Models/LoanModel");
const Savings = require("../Models/SavingsModel");
const Minutes = require("../Models/MinutesModel");
const { RevenueService } = require("./RevenueService");
const { CapitalService } = require("./CapitalService");
const { round2, sumMoney, safePercent } = require("../Utilis/money");

function d(v) { const x = new Date(v || 0); return Number.isNaN(x.getTime()) ? new Date(0) : x; }
function startOfYear(y) { return new Date(Number(y), 0, 1); }
function endOfYear(y) { return new Date(Number(y) + 1, 0, 1); }
function rangeFor({ financialYear, startDate, endDate } = {}) {
  if (startDate || endDate) return { startDate: startDate ? d(startDate) : null, endDate: endDate ? d(endDate) : null };
  if (financialYear) return { startDate: startOfYear(financialYear), endDate: endOfYear(financialYear) };
  return { startDate: null, endDate: null };
}
function inRange(date, start, end) { const t = d(date).getTime(); return (!start || t >= start.getTime()) && (!end || t < end.getTime()); }
function pad(n) { return String(n).padStart(2, "0"); }
function monthKey(date) { const x = d(date); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}`; }

async function ledgerInRange(range) {
  const q = { status: "posted" };
  if (range.startDate || range.endDate) { q.createdAt = {}; if (range.startDate) q.createdAt.$gte = range.startDate; if (range.endDate) q.createdAt.$lt = range.endDate; }
  return FinancialLedger.find(q).lean();
}

async function profitAndLoss(opts = {}) {
  const range = rangeFor(opts);
  const revenue = await RevenueService.getRevenueBreakdown(range);
  const entries = await ledgerInRange(range);
  const operating = entries.filter((e) => e.activityType === "operating_expense" && e.entryType === "outflow");
  const referral = entries.filter((e) => e.activityType === "referral_reward" && e.entryType === "outflow");
  const expenseReversals = entries.filter((e) => e.activityType === "reversal_adjustment" && e.entryType === "inflow" && e.relatedModel === "Expenses");
  const operatingExpenses = round2(sumMoney(operating.map((e) => e.amount)) + sumMoney(referral.map((e) => e.amount)) - sumMoney(expenseReversals.map((e) => e.amount)));
  const otherRecognizedIncome = round2(sumMoney(entries.filter((e) => e.entryType === "inflow" && ["membership_fee", "withdrawal_fee"].includes(e.activityType)).map((e) => e.amount)));
  const totalRevenue = revenue.totalRevenue;
  const totalOperatingRevenue = round2(totalRevenue + otherRecognizedIncome);
  const netProfit = round2(totalOperatingRevenue - operatingExpenses);
  return { period: range, totalLoanInterestRevenue: revenue.loanInterestRevenue, totalSocketMinutesRevenue: revenue.socketMinutesRevenue, totalRevenue, totalOperatingRevenue, otherRecognizedIncome, totalExpenses: operatingExpenses, operatingProfit: netProfit, netProfit, netProfitOrLoss: netProfit, isProfitable: netProfit > 0, profitMargin: safePercent(netProfit, totalOperatingRevenue), expenseToRevenueRatio: safePercent(operatingExpenses, totalOperatingRevenue), revenueGrowthRate: revenue.revenueGrowthRate, note: "Loan principal is not revenue; outstanding/projected interest is not realized; expense reversals reduce expenses." };
}

async function balanceSheet(opts = {}) {
  const range = rangeFor(opts);
  const allLedger = await FinancialLedger.find({ status: "posted" }).lean();
  const periodEntries = await ledgerInRange(range);
  const before = range.startDate ? allLedger.filter((e) => d(e.createdAt).getTime() < range.startDate.getTime()) : [];
  const cashRows = before.concat(periodEntries);
  const cash = round2(sumMoney(cashRows.filter((e) => e.entryType === "inflow").map((e) => e.amount)) - sumMoney(cashRows.filter((e) => e.entryType === "outflow").map((e) => e.amount)));
  const loanReceivables = round2(sumMoney((await Loan.find({ remainingBalance: { $gt: 0 }, status: { $nin: ["waiting_guarantor", "pending_review", "rejected", "withdrawn", "completed"] } }).lean()).map((l) => l.remainingBalance || 0)));
  const savingsRows = await Savings.find({ status: "completed", type: { $in: ["deposit", "withdrawal"] }, category: { $ne: "minutes_payment" } }).lean();
  const byUser = {};
  for (const s of savingsRows) { const k = String(s.userId); byUser[k] = (byUser[k] || 0) + (s.type === "withdrawal" ? -(s.amount || 0) : s.amount || 0); }
  const memberSavingsPayable = round2(Object.values(byUser).reduce((a, b) => a + Math.max(0, b), 0));
  const minutesOutstanding = round2(sumMoney((await Minutes.find({ status: { $in: ["pending", "overdue", "failed"] }, category: "monthly_contribution" }).lean()).map((m) => m.amount || 500)));
  const capital = await CapitalService.getCapitalPosition({});
  const contributedCapital = round2((capital.openingCapital || 0) + (capital.additionalCapitalInjections || 0) - (capital.capitalWithdrawals || 0));
  const plAll = await profitAndLoss({ startDate: null, endDate: null });
  const plCurrent = await profitAndLoss(opts);
  const retainedEarnings = round2(plAll.netProfit - plCurrent.netProfit);
  const currentPeriodProfitOrLoss = plCurrent.netProfit;
  const otherRecognizedAssets = 0;
  const totalAssets = round2(cash + loanReceivables + otherRecognizedAssets);
  const totalLiabilities = round2(memberSavingsPayable + minutesOutstanding);
  const totalEquity = round2(contributedCapital + retainedEarnings + currentPeriodProfitOrLoss);
  const difference = round2(totalAssets - totalLiabilities - totalEquity);
  return {
    asOf: range.endDate || new Date(), period: range,
    assets: { cashAndCashEquivalents: cash, availableCapital: contributedCapital, loanReceivables, otherRecognizedAssets, totalAssets },
    liabilities: { outstandingObligations: loanReceivables, memberBalancesPayable: memberSavingsPayable, minutesOutstanding, otherRecognizedLiabilities: 0, totalLiabilities },
    equity: { contributedCapital, retainedEarnings, currentPeriodProfitOrLoss, otherEquity: 0, totalEquity },
    balanced: Math.abs(difference) < 0.01, difference, accountingEquation: "Assets = Liabilities + Equity",
    dataAvailability: { cashSource: "FinancialLedger", loanReceivablesSource: "Loans.remainingBalance", memberBalancesPayableSource: "Savings completed net", minutesSource: "Minutes outstanding", contributedCapitalSource: "Capital annual/injection/withdrawal", note: "No assets/liabilities are invented. availableCapital is reported separately and not double-counted. If difference != 0, additional asset/liability tracking or corrected opening balances are required." },
  };
}

async function cashFlow(opts = {}) {
  const range = rangeFor(opts);
  const entries = await ledgerInRange(range);
  const all = await FinancialLedger.find({ status: "posted" }).lean();
  const before = range.startDate ? all.filter((e) => d(e.createdAt).getTime() < range.startDate.getTime()) : [];
  const calcCash = (rows) => round2(sumMoney(rows.filter((e) => e.entryType === "inflow").map((e) => e.amount)) - sumMoney(rows.filter((e) => e.entryType === "outflow").map((e) => e.amount)));
  const openingCashBalance = calcCash(before);
  const closingCashBalance = round2(openingCashBalance + calcCash(entries));
  const inflows = sumMoney(entries.filter((e) => e.entryType === "inflow").map((e) => e.amount));
  const outflows = sumMoney(entries.filter((e) => e.entryType === "outflow").map((e) => e.amount));
  const financingIn = sumMoney(entries.filter((e) => e.activityType === "starting_capital_injection" && e.entryType === "inflow").map((e) => e.amount));
  const financingOut = sumMoney(entries.filter((e) => e.accountCategory === "capital_equity" && e.entryType === "outflow").map((e) => e.amount));
  const investingIn = sumMoney(entries.filter((e) => e.entryType === "inflow" && e.activityType === "loan_repayment_principal").map((e) => e.amount));
  const investingOut = sumMoney(entries.filter((e) => e.entryType === "outflow" && e.activityType === "loan_disbursement").map((e) => e.amount));
  const operatingIn = round2(inflows - financingIn - investingIn);
  const operatingOut = round2(outflows - financingOut - investingOut);
  return { period: range, cashInflows: inflows, cashOutflows: outflows, operatingActivities: { inflows: operatingIn, outflows: operatingOut, netOperatingCashFlow: round2(operatingIn - operatingOut) }, investingActivities: { inflows: investingIn, outflows: investingOut, netInvestingCashFlow: round2(investingIn - investingOut) }, financingActivities: { inflows: financingIn, outflows: financingOut, netFinancingCashFlow: round2(financingIn - financingOut) }, openingCashBalance, closingCashBalance, netCashChange: round2(closingCashBalance - openingCashBalance) };
}

async function analytics(opts = {}) {
  const pl = await profitAndLoss(opts);
  const range = rangeFor(opts);
  const revenue = await RevenueService.getRevenueBreakdown(range);
  const monthly = revenue.monthlyRevenue || [];
  const entries = await ledgerInRange(range);
  const expenseMonthlyMap = {};
  for (const e of entries.filter((x) => x.activityType === "operating_expense" && x.entryType === "outflow")) { const k = monthKey(e.createdAt); expenseMonthlyMap[k] = round2((expenseMonthlyMap[k] || 0) + (e.amount || 0)); }
  const expenseMonthly = Object.entries(expenseMonthlyMap).map(([period, total]) => ({ period, total }));
  const highestRevenueMonth = [...monthly].sort((a, b) => b.totalRevenue - a.totalRevenue)[0] || null;
  const highestExpenseMonth = [...expenseMonthly].sort((a, b) => b.total - a.total)[0] || null;
  const revenueByMonth = {}; for (const m of monthly) revenueByMonth[m.period] = m.totalRevenue || 0;
  const monthsWhereExpensesExceedRevenue = expenseMonthly.filter((m) => m.total > (revenueByMonth[m.period] || 0)).map((m) => m.period);
  const year = (range.endDate || new Date()).getFullYear();
  const expenseSorted = [...expenseMonthly].sort((a, b) => a.period.localeCompare(b.period)); const latestExpense = expenseSorted.at(-1)?.total || 0; const previousExpense = expenseSorted.at(-2)?.total || 0; const expenseGrowthRate = safePercent(latestExpense - previousExpense, previousExpense);
  let periodComparison = null; if (opts.compareWith) { const other = await profitAndLoss(opts.compareWith === "previous_year" ? { startDate: startOfYear(year - 1), endDate: endOfYear(year - 1) } : (typeof opts.compareWith === "object" ? opts.compareWith : { startDate: opts.compareWith })); periodComparison = { current: pl, comparedTo: other, revenueDelta: round2(pl.totalRevenue - other.totalRevenue), expenseDelta: round2(pl.totalExpenses - other.totalExpenses), netProfitDelta: round2(pl.netProfit - other.netProfit) }; }
  return { ...pl, yearToDate: await profitAndLoss({ startDate: startOfYear(year), endDate: null }), highestRevenueMonth, highestExpenseMonth, expenseGrowthRate, periodComparison, strongestRevenueSource: revenue.loanInterestRevenue >= revenue.socketMinutesRevenue ? "loan_interest" : "socket_minutes", monthsWhereExpensesExceedRevenue, lossPeriods: monthly.filter((m) => m.totalRevenue < 0), decliningRevenue: revenue.revenueGrowthRate < 0, insights: [`Business is operating at a ${pl.netProfit >= 0 ? "profit" : "loss"} of ${Math.abs(pl.netProfit)}.`, `Profit margin ${pl.profitMargin}%; expense-to-revenue ${pl.expenseToRevenueRatio}%.`, `Strongest revenue source: ${revenue.loanInterestRevenue >= revenue.socketMinutesRevenue ? "Loan Interest" : "SocketMinutes"}.`, pl.expenseToRevenueRatio > 100 ? "Expenses exceed revenue." : "Expenses are within revenue."] };
}

module.exports = { FinancialReportingService: { profitAndLoss, balanceSheet, cashFlow, analytics } };