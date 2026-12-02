const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const { DraftRepository } = require("../Repositories/DraftRepository");
const { LoanRepository } = require("../Repositories/LoanRepository");
const { DraftService } = require("../Services/DraftService");
const notificationHelper = require("../Utilis/notificationHelper");
const auditLogger = require("../Utilis/auditLogger");
const transactionRunner = require("../Utilis/transactionRunner");

const withDraftStubs = async (draft, liveLoan, fn) => {
  const original = {
    findDraft: DraftRepository.findDraft,
    deleteDraft: DraftRepository.deleteDraft,
    findLiveLoanByIdForUser: LoanRepository.findLiveLoanByIdForUser,
  };
  const calls = { deleted: 0 };
  DraftRepository.findDraft = async () => (draft ? { kind: "loan_application", data: draft, updatedAt: new Date() } : null);
  DraftRepository.deleteDraft = async () => { calls.deleted += 1; return { deletedCount: 1 }; };
  LoanRepository.findLiveLoanByIdForUser = async () => liveLoan;
  delete require.cache[require.resolve("../Services/DraftService")];
  try {
    const { DraftService: FreshDraftService } = require("../Services/DraftService");
    return await fn(FreshDraftService, calls);
  } finally {
    Object.assign(DraftRepository, original);
    Object.assign(LoanRepository, { findLiveLoanByIdForUser: original.findLiveLoanByIdForUser });
    delete require.cache[require.resolve("../Services/DraftService")];
  }
};

test("completed loan draft (step 4) is auto-healed on read", async () => {
  await withDraftStubs(
    { step: 4, loanId: "completed-loan", guarantorStatuses: ["accepted", "accepted", "accepted", "accepted"] },
    null, // referenced loan is no longer live
    async (Service, calls) => {
      const result = await Service.GetUserDraftService("user-1", "loan_application");
      assert.equal(result, null);
      assert.equal(calls.deleted, 1);
    }
  );
});

test("withdrawn loan draft (step 4, no loanId) is auto-healed on read", async () => {
  await withDraftStubs({ step: 4, loanId: null }, null, async (Service, calls) => {
    assert.equal(await Service.GetUserDraftService("user-1", "loan_application"), null);
    assert.equal(calls.deleted, 1);
  });
});

test("live submitted draft is preserved", async () => {
  const draft = { step: 4, loanId: "live-loan", guarantorStatuses: ["pending", "pending", "pending", "pending"] };
  await withDraftStubs(draft, { _id: "live-loan", status: "waiting_guarantor" }, async (Service, calls) => {
    const result = await Service.GetUserDraftService("user-1", "loan_application");
    assert.deepEqual(result.data, draft);
    assert.equal(calls.deleted, 0);
  });
});

test("in-progress draft (step < 4, no loanId) is preserved", async () => {
  const draft = { step: 2, values: { amount: 100000 }, loanId: null };
  await withDraftStubs(draft, null, async (Service, calls) => {
    const result = await Service.GetUserDraftService("user-1", "loan_application");
    assert.deepEqual(result.data, draft);
    assert.equal(calls.deleted, 0);
  });
});

test("onboarding drafts are not affected by loan reconciliation", async () => {
  const draft = { step: 4, loanId: "anything" };
  await withDraftStubs(draft, null, async (Service, calls) => {
    const result = await Service.GetUserDraftService("user-1", "onboarding");
    assert.ok(result);
    assert.equal(calls.deleted, 0);
  });
});

test("withdrawal clears the saved loan application draft", async () => {
  const original = {
    findById: LoanRepository.findById,
    findGuarantorDocumentsByLoanId: LoanRepository.findGuarantorDocumentsByLoanId,
    updateGuarantorDocumentsByLoanId: LoanRepository.updateGuarantorDocumentsByLoanId,
    saveLoan: LoanRepository.saveLoan,
    deleteDraft: DraftRepository.deleteDraft,
    createNotification: notificationHelper.createNotification,
    logAudit: auditLogger.logAudit,
    startSafeSession: transactionRunner.startSafeSession,
  };
  const loan = {
    _id: "loan-1", userId: "user-1", loanNumber: "LN-001", status: "waiting_guarantor",
    amountPaid: 0, disbursedAt: null, approvedAt: null, payoutStatus: "pending",
    repaymentHistory: [], timeline: [], guarantors: [{ userId: "g-1", isReplaced: false, status: "pending" }],
    save: async function () { return this; },
  };
  let deleted = 0;
  LoanRepository.findById = async () => loan;
  LoanRepository.findGuarantorDocumentsByLoanId = async () => [];
  LoanRepository.updateGuarantorDocumentsByLoanId = async () => ({ modifiedCount: 0 });
  LoanRepository.saveLoan = async (l) => l;
  DraftRepository.deleteDraft = async () => { deleted += 1; return { deletedCount: 1 }; };
  notificationHelper.createNotification = async () => ({});
  auditLogger.logAudit = async () => ({});
  transactionRunner.startSafeSession = async () => ({ withTransaction: async (work) => work({}), endSession: async () => {} });
  delete require.cache[require.resolve("../Services/LoanService")];
  try {
    const { LoanService } = require("../Services/LoanService");
    const result = await LoanService.cancelApplication({ userId: "user-1", loanId: "loan-1", reason: "test" });
    assert.equal(result.status, "withdrawn");
    assert.equal(deleted, 1);
  } finally {
    Object.assign(LoanRepository, original);
    Object.assign(DraftRepository, { deleteDraft: original.deleteDraft });
    notificationHelper.createNotification = original.createNotification;
    auditLogger.logAudit = original.logAudit;
    transactionRunner.startSafeSession = original.startSafeSession;
    delete require.cache[require.resolve("../Services/LoanService")];
  }
});

test("full repayment and recovery paths clear the saved draft", () => {
  const loanService = fs.readFileSync(path.join(__dirname, "..", "Services", "LoanService.js"), "utf8");
  const recoveryService = fs.readFileSync(path.join(__dirname, "..", "Services", "RecoveryService.js"), "utf8");
  assert.match(loanService, /loan\.status = "completed";[\s\S]{0,300}clearLoanApplicationDraft\(loan\.userId, session\)/);
  assert.match(recoveryService, /loan\.status = "completed";[\s\S]{0,300}DraftRepository\.deleteDraft\(loan\.userId, session\)/);
});
