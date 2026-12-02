const test = require("node:test");
const assert = require("node:assert/strict");

const { LoanRepository } = require("../Repositories/LoanRepository");
const notificationHelper = require("../Utilis/notificationHelper");
const auditLogger = require("../Utilis/auditLogger");
const transactionRunner = require("../Utilis/transactionRunner");

const makeLoan = (overrides = {}) => ({
  _id: "loan-1", userId: "user-1", loanNumber: "LN-001", principalAmount: 50000, status: "waiting_guarantor", amountPaid: 0, disbursedAt: null, approvedAt: null, payoutStatus: "pending", repaymentHistory: [], timeline: [], guarantors: [{ userId: "g-1", isReplaced: false, status: "pending" }, { userId: "g-2", isReplaced: false, status: "accepted" }, { userId: "g-3", isReplaced: true, status: "rejected" }], ...overrides,
});

const withFakeSession = async (fn) => { const original = transactionRunner.startSafeSession; transactionRunner.startSafeSession = async () => ({ withTransaction: async (work) => work({}), endSession: async () => {} }); delete require.cache[require.resolve("../Services/LoanService")]; try { const { LoanService } = require("../Services/LoanService"); return await fn(LoanService); } finally { transactionRunner.startSafeSession = original; delete require.cache[require.resolve("../Services/LoanService")]; } };

test("pre-approval withdrawal retains loan, invalidates pending guarantors, notifies guarantors", async () => {
  const original = { findById: LoanRepository.findById, findGuarantorDocumentsByLoanId: LoanRepository.findGuarantorDocumentsByLoanId, updateGuarantorDocumentsByLoanId: LoanRepository.updateGuarantorDocumentsByLoanId, saveLoan: LoanRepository.saveLoan, createNotification: notificationHelper.createNotification, logAudit: auditLogger.logAudit };
  const calls = { updateGuarantors: [], notifications: [], audits: [], savedLoan: null };
  const loan = makeLoan(); loan.save = async function () { calls.savedLoan = this; return this; };
  LoanRepository.findById = async () => loan; LoanRepository.findGuarantorDocumentsByLoanId = async () => [{ guarantorUserId: "g-1", isReplaced: false }, { guarantorUserId: "g-4", isReplaced: false }]; LoanRepository.updateGuarantorDocumentsByLoanId = async (...args) => { calls.updateGuarantors.push(args); return { modifiedCount: 1 }; }; LoanRepository.saveLoan = async (l) => { calls.savedLoan = l; return l; }; notificationHelper.createNotification = async (payload) => { calls.notifications.push(payload); return payload; }; auditLogger.logAudit = async (payload) => { calls.audits.push(payload); return payload; };
  try {
    const result = await withFakeSession((LoanService) => LoanService.cancelApplication({ userId: "user-1", loanId: "loan-1", reason: "Personal reasons" }));
    assert.equal(result.deleted, false); assert.equal(result.status, "withdrawn"); assert.equal(result.loanNumber, "LN-001"); assert.equal(calls.savedLoan.status, "withdrawn"); assert.ok(calls.savedLoan.withdrawnAt); assert.equal(calls.savedLoan.applicationProgress, 0); assert.equal(calls.updateGuarantors.length, 1); assert.equal(calls.savedLoan.guarantors[0].status, "expired");
    assert.deepEqual(calls.notifications.map((n) => n.userId).sort(), ["g-1", "g-2", "g-4"]); for (const n of calls.notifications) { assert.equal(n.type, "loan"); assert.equal(n.data.status, "withdrawn"); assert.match(n.message, /guarantor request is closed and invalidated/i); }
    assert.equal(calls.audits.length, 1); assert.equal(calls.audits[0].action, "loan_withdraw"); assert.equal(calls.audits[0].details.deleted, false); assert.equal(calls.audits[0].details.status, "withdrawn"); assert.equal(calls.audits[0].details.reason, "Personal reasons");
  } finally { Object.assign(LoanRepository, original); notificationHelper.createNotification = original.createNotification; auditLogger.logAudit = original.logAudit; }
});

test("withdrawal is blocked after admin approval/processing", async () => { const original = { findById: LoanRepository.findById }; LoanRepository.findById = async () => makeLoan({ status: "active" }); try { await withFakeSession((LoanService) => assert.rejects(() => LoanService.cancelApplication({ userId: "user-1", loanId: "loan-1" }), (err) => err.statusCode === 400 && /before admin approval/i.test(err.message))); } finally { Object.assign(LoanRepository, original); } });
test("withdrawal allows pending_review but not processed financials", async () => { const originalFind = LoanRepository.findById; try { LoanRepository.findById = async () => makeLoan({ status: "pending_review", amountPaid: 1 }); await withFakeSession((LoanService) => assert.rejects(() => LoanService.cancelApplication({ userId: "user-1", loanId: "loan-1" }), (err) => err.statusCode === 400 && /already been processed/i.test(err.message))); } finally { LoanRepository.findById = originalFind; } });