const { Capital } = require("../Models/CapitalModel");
const AppError = require("../Utilis/AppError");
const { FinancialLedgerService } = require("./FinancialLedgerService");
const { logAudit } = require("../Utilis/auditLogger");
const { round2, sumMoney, toNumber } = require("../Utilis/money");

const POSITIVE_SOURCES = new Set(["annual_opening", "capital_injection", "initial_capital", "interest_revenue", "withdrawal_fee", "loan_principal_repayment", "expense_reversal", "revenue", "asset", "other"]);
const NEGATIVE_SOURCES = new Set(["capital_withdrawal", "expense", "loan_disbursement", "operating_expense", "referral_reward"]);

function financialYearFor(date, explicit) { if (explicit) return String(explicit); const d = new Date(date || Date.now()); const y = d.getFullYear(); return String(d.getMonth() >= 3 ? y : y - 1); }
function validateAmount(amount) { if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) throw new AppError("Capital amount must be positive.", 400); }
function validateDate(date) { const d = new Date(date); if (Number.isNaN(d.getTime())) throw new AppError("Invalid transaction date.", 400); return d; }

const addCapital = async ({ amount, source, description, adminId, referenceId = null, referenceType = "", capitalType = "capital_injection", financialYear, transactionDate, notes, reference = "" }, session = null) => {
  validateAmount(amount);
  const data = { amount: round2(amount), source, description: description || "", notes: notes || "", adminId, referenceId, referenceType, capitalType, financialYear: financialYear || financialYearFor(transactionDate, financialYear), transactionDate: transactionDate ? validateDate(transactionDate) : new Date(), dateOfEntry: new Date(), reference };
  if (session) return await Capital.create([data], { session }).then((docs) => docs[0]);
  return await Capital.create(data);
};

const deductCapital = async ({ amount, source, description, adminId, referenceId = null, referenceType = "", capitalType = "capital_withdrawal", financialYear, transactionDate, notes, reference = "" }, session = null) => {
  validateAmount(amount);
  const data = { amount: -round2(amount), source, description: description || "", notes: notes || "", adminId, referenceId, referenceType, capitalType, financialYear: financialYear || financialYearFor(transactionDate, financialYear), transactionDate: transactionDate ? validateDate(transactionDate) : new Date(), dateOfEntry: new Date(), reference };
  if (session) return await Capital.create([data], { session }).then((docs) => docs[0]);
  return await Capital.create(data);
};

async function createAnnualCapital({ financialYear, capitalType = "annual_opening", amount, description = "", notes = "", transactionDate, adminId, reference = "" }, session = null) {
  validateAmount(amount);
  const type = ["annual_opening", "capital_injection", "capital_withdrawal"].includes(capitalType) ? capitalType : "annual_opening";
  const year = String(financialYear || "").trim(); if (!/^\d{4}$/.test(year)) throw new AppError("Financial year is required (e.g. 2026).", 400);
  const date = validateDate(transactionDate || `${year}-01-01`);
  const source = type; const capitalAmount = type === "capital_withdrawal" ? -round2(amount) : round2(amount);
  const data = { amount: capitalAmount, source, capitalType: type, description, notes, adminId, financialYear: year, transactionDate: date, dateOfEntry: new Date(), reference, referenceType: "capital" };
  const created = session ? await Capital.create([data], { session }).then((docs) => docs[0]) : await Capital.create(data);
  const ledger = { entryType: type === "capital_withdrawal" ? "outflow" : "inflow", accountCategory: "capital_equity", activityType: type === "capital_withdrawal" ? "reversal_adjustment" : "starting_capital_injection", amount: round2(amount), reference: reference || `CAP_${created._id}`, relatedModel: null, notes: description || `${type} ${year}`, session };
  await FinancialLedgerService.recordEntry(ledger);
  await logAudit({ userId: adminId, action: `capital_${type}`, targetType: "capital", targetId: created._id, details: { financialYear: year, amount: round2(amount), capitalType: type } });
  return created;
}

async function listCapital(filter = {}) { return Capital.find(filter).sort({ createdAt: -1 }).populate("adminId", "fullName email").populate("updatedBy", "fullName email").lean(); }

async function getCapitalPosition(filter = {}) {
  const records = await Capital.find(filter).lean();
  const totalAvailableCapital = sumMoney(records.map((r) => r.amount || 0));
  const openingCapital = sumMoney(records.filter((r) => r.capitalType === "annual_opening" || r.source === "annual_opening" || r.source === "initial_capital").map((r) => r.amount || 0));
  const additionalCapitalInjections = sumMoney(records.filter((r) => r.capitalType === "capital_injection" || r.source === "capital_injection").map((r) => r.amount || 0));
  const capitalWithdrawals = sumMoney(records.filter((r) => (r.capitalType === "capital_withdrawal" || r.source === "capital_withdrawal") && Number(r.amount) < 0).map((r) => -Number(r.amount || 0)));
  const movements = records.map((r) => ({ id: r._id, source: r.source, capitalType: r.capitalType, description: r.description, notes: r.notes, amount: round2(r.amount || 0), absAmount: round2(Math.abs(toNumber(r.amount))), isDeduction: Number(r.amount) < 0, financialYear: r.financialYear, transactionDate: r.transactionDate || r.dateOfEntry || r.createdAt, createdAt: r.createdAt, updatedAt: r.updatedAt, admin: r.adminId?.fullName || null }));
  return { currentCapital: totalAvailableCapital, totalCapital: totalAvailableCapital, totalAvailableCapital, openingCapital, additionalCapitalInjections, capitalWithdrawals, totalInjected: sumMoney(records.filter((r) => Number(r.amount) > 0).map((r) => r.amount)), totalDeducted: sumMoney(records.filter((r) => Number(r.amount) < 0).map((r) => -Number(r.amount))), movements };
}

const getCapitalHistory = async (filter = {}) => listCapital(filter);

async function updateCapital({ capitalId, adminId, patch = {} }) {
  const capital = await Capital.findById(capitalId); if (!capital) throw new AppError("Capital record not found.", 404);
  const allowed = ["description", "notes", "reference", "financialYear", "transactionDate", "dateOfEntry"];
  for (const key of allowed) if (patch[key] !== undefined) capital[key] = patch[key];
  if (patch.amount !== undefined) { validateAmount(patch.amount); capital.amount = capital.amount < 0 ? -round2(patch.amount) : round2(patch.amount); }
  capital.updatedBy = adminId; capital.updatedAt = new Date(); await capital.save();
  // Keep the financial ledger amount in sync for admin-editable capital records.
  try {
    const FinancialLedger = require("../Models/FinancialLedgerModel");
    const ref = capital.reference || `CAP_${capital._id}`;
    const activityType = capital.capitalType === "capital_withdrawal" ? "reversal_adjustment" : "starting_capital_injection";
    await FinancialLedger.updateOne({ reference: ref, activityType }, { $set: { amount: round2(Math.abs(Number(capital.amount || 0))) } });
  } catch (e) { /* capital record remains authoritative; report discrepancy separately */ }
  await logAudit({ userId: adminId, action: "capital_update", targetType: "capital", targetId: capital._id, details: { fields: Object.keys(patch || {}) } });
  return capital;
}

const CapitalService = { addCapital, deductCapital, createAnnualCapital, listCapital, getCapitalHistory, getCapitalPosition, updateCapital };
module.exports = CapitalService;
module.exports.CapitalService = CapitalService;