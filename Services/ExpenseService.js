const { startSafeSession } = require("../Utilis/transactionRunner");
const { ExpenseRepository } = require("../Repositories/ExpenseRepository");
const { FinancialLedgerService } = require("./FinancialLedgerService");
const { CapitalService } = require("./CapitalService");
const { logAudit } = require("../Utilis/auditLogger");
const AppError = require("../Utilis/AppError");
const { round2 } = require("../Utilis/money");

function validDate(v) { const d = new Date(v); if (Number.isNaN(d.getTime())) throw new AppError("Invalid transaction date.", 400); return d; }
function validateAmount(v) { if (!Number.isFinite(Number(v)) || Number(v) <= 0) throw new AppError("Expense amount must be positive.", 400); return round2(v); }
function yearFor(date, explicit) { if (explicit) return String(explicit); const d = new Date(date); const y = d.getFullYear(); return String(d.getMonth() >= 3 ? y : y - 1); }
function assertNoRevenueMix(amount, category) { if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) throw new AppError("Invalid amount.", 400); if (!category || !String(category).trim()) throw new AppError("Expense category is required.", 400); }

const create = async ({ title, amount, category, description, reference, expenseDate, createdBy, paymentMethod = "bank_transfer", receipt = "", supportingReference = "", financialYear }) => {
  validateAmount(amount); assertNoRevenueMix(amount, category); if (!title || !reference || !createdBy) throw new AppError("title, reference and createdBy are required.", 400);
  const amountNaira = round2(amount); const date = validDate(expenseDate || new Date()); const year = yearFor(date, financialYear);
  const session = await startSafeSession(); let expense;
  try {
    await session.withTransaction(async () => {
      expense = await ExpenseRepository.create({ title: String(title).trim(), amount: amountNaira, category: String(category).trim().toLowerCase(), description: description || "", reference, expenseDate: date, createdBy, paymentMethod, receipt, supportingReference, financialYear: year, history: [{ action: "created", at: new Date(), by: createdBy, snapshot: { title, amount: amountNaira, category, paymentMethod } }] }, session);
      await CapitalService.deductCapital({ amount: amountNaira, source: "expense", capitalType: "expense", description: description || title, adminId: createdBy, referenceId: expense._id, referenceType: "expense", financialYear: year, transactionDate: date, reference }, session);
      await FinancialLedgerService.recordEntry({ entryType: "outflow", accountCategory: "operating_expense", activityType: "operating_expense", amount: amountNaira, reference, relatedId: expense._id, relatedModel: "Expenses", notes: description || title, session });
    });
  } finally { await session.endSession(); }
  await logAudit({ userId: createdBy, action: "expense_create", targetType: "expense", targetId: expense._id, details: { amount: amountNaira, category, financialYear: year, paymentMethod } });
  return expense;
};

const list = async ({ status, category, page = 1, limit = 20, financialYear, startDate, endDate } = {}) => {
  const filter = {}; if (status) filter.status = status; if (category) filter.category = category; if (financialYear) filter.financialYear = financialYear;
  if (startDate || endDate) { filter.expenseDate = {}; if (startDate) filter.expenseDate.$gte = validDate(startDate); if (endDate) filter.expenseDate.$lte = validDate(endDate); }
  const [total, expenses, totals] = await Promise.all([ExpenseRepository.count(filter), ExpenseRepository.find(filter, (page - 1) * limit, limit), ExpenseRepository.aggregateTotals(filter)]);
  return { expenses, totals, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } };
};

const update = async ({ expenseId, adminId, patch }) => {
  const session = await startSafeSession(); let expense;
  try {
    await session.withTransaction(async () => {
      expense = await ExpenseRepository.findById(expenseId, session); if (!expense) throw new AppError("Expense not found.", 404); if (expense.status !== "active") throw new AppError("Only active expenses can be edited.", 400);
      const old = { title: expense.title, amount: expense.amount, category: expense.category, paymentMethod: expense.paymentMethod, expenseDate: expense.expenseDate, financialYear: expense.financialYear };
      const allowed = ["title", "category", "description", "paymentMethod", "receipt", "supportingReference", "financialYear"];
      for (const key of allowed) if (patch[key] !== undefined) expense[key] = patch[key];
      if (patch.expenseDate !== undefined) { expense.expenseDate = validDate(patch.expenseDate); expense.financialYear = patch.financialYear ?? yearFor(expense.expenseDate, expense.financialYear); }
      if (patch.category !== undefined) expense.category = String(patch.category).trim().toLowerCase(); if (!expense.title?.trim()) throw new AppError("Expense name is required.", 400); if (!expense.category?.trim()) throw new AppError("Expense category is required.", 400);
      const oldAmount = old.amount; let delta = 0;
      if (patch.amount !== undefined) { const newAmount = validateAmount(patch.amount); delta = round2(newAmount - oldAmount); expense.amount = newAmount; }
      expense.updatedBy = adminId; expense.history = [...(expense.history || []), { action: "updated", at: new Date(), by: adminId, snapshot: old }];
      await ExpenseRepository.save(expense, session);
      if (delta !== 0) {
        if (delta > 0) await CapitalService.deductCapital({ amount: delta, source: "expense_edit", capitalType: "expense", adminId, referenceId: expense._id, referenceType: "expense", description: `Expense edit ${expense.reference}`, financialYear: expense.financialYear, transactionDate: expense.expenseDate, reference: `${expense.reference}:edit`, session });
        else await CapitalService.addCapital({ amount: -delta, source: "expense_edit_reversal", capitalType: "expense_reversal", adminId, referenceId: expense._id, referenceType: "expense", description: `Expense edit reversal ${expense.reference}`, financialYear: expense.financialYear, transactionDate: expense.expenseDate, reference: `${expense.reference}:edit_reversal`, session });
        await FinancialLedgerService.recordEntry({ entryType: delta > 0 ? "outflow" : "inflow", accountCategory: "operating_expense", activityType: delta > 0 ? "operating_expense" : "reversal_adjustment", amount: Math.abs(delta), reference: `${expense.reference}:edit`, relatedId: expense._id, relatedModel: "Expenses", session });
      }
    });
  } finally { await session.endSession(); }
  await logAudit({ userId: adminId, action: "expense_update", targetType: "expense", targetId: expense._id, details: { fields: Object.keys(patch || {}) } }); return expense;
};

const reverse = async ({ expenseId, adminId, reason }) => {
  const session = await startSafeSession(); let expense;
  try {
    await session.withTransaction(async () => {
      expense = await ExpenseRepository.findById(expenseId, session); if (!expense) throw new AppError("Expense not found.", 404); if (expense.status !== "active") throw new AppError("Only active expenses can be reversed.", 400);
      expense.status = "reversed"; expense.reversedBy = adminId; expense.reversalReason = reason; expense.reversalAt = new Date(); expense.reversedAt = new Date(); expense.updatedBy = adminId; expense.history = [...(expense.history || []), { action: "reversed", at: new Date(), by: adminId, snapshot: { reason } }];
      await ExpenseRepository.save(expense, session);
      await FinancialLedgerService.recordEntry({ entryType: "inflow", accountCategory: "operating_expense", activityType: "reversal_adjustment", amount: expense.amount, reference: `${expense.reference}:reversal`, relatedId: expense._id, relatedModel: "Expenses", notes: `Reversal of expense ${expense.reference}: ${reason}`, session });
      await CapitalService.addCapital({ amount: Number(expense.amount), source: "expense_reversal", capitalType: "expense_reversal", description: `Reversal of expense ${expense.reference}: ${reason}`, adminId, referenceId: expense._id, referenceType: "expense", financialYear: expense.financialYear, transactionDate: new Date(), reference: `${expense.reference}:reversal`, session });
    });
  } finally { await session.endSession(); }
  await logAudit({ userId: adminId, action: "expense_reverse", targetType: "expense", targetId: expense._id, details: { reason } }); return expense;
};

module.exports = { ExpenseService: { create, list, update, reverse } };