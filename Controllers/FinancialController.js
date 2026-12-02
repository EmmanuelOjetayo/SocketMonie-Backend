const { CapitalService } = require("../Services/CapitalService");
const { ExpenseService } = require("../Services/ExpenseService");
const { RevenueService } = require("../Services/RevenueService");
const { FinancialReportingService } = require("../Services/FinancialReportingService");
const Expense = require("../Models/ExpenseModel");
const AppError = require("../Utilis/AppError");

const SUGGESTED_CATEGORIES = ["salaries_and_wages", "infrastructure_and_hosting", "software_subscriptions", "marketing_and_advertising", "operations", "administrative_expenses", "maintenance", "bank_charges", "other_expenses"];
function q(range = {}) { return { financialYear: range.financialYear || range.year, startDate: range.startDate, endDate: range.endDate, source: range.source, period: range.period, expenseCategory: range.expenseCategory || range.category }; }

// Capital
exports.listCapital = async (req, res, next) => { try { const filter = {}; if (req.query.financialYear) filter.financialYear = req.query.financialYear; const [records, position] = await Promise.all([CapitalService.listCapital(filter), CapitalService.getCapitalPosition(filter)]); return res.json({ success: true, records, position }); } catch (e) { next(e); } };
exports.getCapitalPosition = async (req, res, next) => { try { const position = await CapitalService.getCapitalPosition(req.query.financialYear ? { financialYear: req.query.financialYear } : {}); return res.json({ success: true, position }); } catch (e) { next(e); } };
exports.createCapital = async (req, res, next) => { try { const capital = await CapitalService.createAnnualCapital({ ...req.body, adminId: req.user._id }); return res.status(201).json({ success: true, capital }); } catch (e) { next(e); } };
exports.updateCapital = async (req, res, next) => { try { const capital = await CapitalService.updateCapital({ capitalId: req.params.id, adminId: req.user._id, patch: req.body }); return res.json({ success: true, capital }); } catch (e) { next(e); } };

// Expenses
exports.listExpenses = async (req, res, next) => { try { const { page = 1, limit = 50, status, category, financialYear, startDate, endDate } = req.query; const result = await ExpenseService.list({ page: Number(page), limit: Number(limit), status, category, financialYear, startDate, endDate }); return res.json({ success: true, ...result }); } catch (e) { next(e); } };
exports.createExpense = async (req, res, next) => { try { const expense = await ExpenseService.create({ ...req.body, createdBy: req.user._id }); return res.status(201).json({ success: true, expense }); } catch (e) { next(e); } };
exports.updateExpense = async (req, res, next) => { try { const expense = await ExpenseService.update({ expenseId: req.params.id, adminId: req.user._id, patch: req.body }); return res.json({ success: true, expense }); } catch (e) { next(e); } };
exports.reverseExpense = async (req, res, next) => { try { const reason = req.body?.reason; if (!reason || String(reason).trim().length < 3) throw new AppError("Reversal reason (min 3 chars) is required.", 400); const expense = await ExpenseService.reverse({ expenseId: req.params.id, adminId: req.user._id, reason }); return res.json({ success: true, expense }); } catch (e) { next(e); } };
exports.listExpenseCategories = async (req, res, next) => { try { const used = await Expense.distinct("category"); return res.json({ success: true, categories: [...new Set([...SUGGESTED_CATEGORIES, ...used])] }); } catch (e) { next(e); } };

// Revenue + analytics
exports.getRevenue = async (req, res, next) => { try { const revenue = await RevenueService.getRevenueBreakdown({ startDate: req.query.startDate, endDate: req.query.endDate, source: req.query.source, period: req.query.period }); return res.json({ success: true, revenue }); } catch (e) { next(e); } };
exports.getFinancialAnalytics = async (req, res, next) => { try { const params = { financialYear: req.query.financialYear || req.query.year, startDate: req.query.startDate, endDate: req.query.endDate, source: req.query.source, expenseCategory: req.query.expenseCategory || req.query.category, compareWith: req.query.compareWith }; const type = req.query.type || "analytics"; let data; if (type === "profit-loss" || type === "profit_loss" || type === "pnl") data = await FinancialReportingService.profitAndLoss(params); else if (type === "balance-sheet" || type === "balance_sheet") data = await FinancialReportingService.balanceSheet(params); else if (type === "cash-flow" || type === "cash_flow") data = await FinancialReportingService.cashFlow(params); else data = await FinancialReportingService.analytics(params); return res.json({ success: true, type, data }); } catch (e) { next(e); } };