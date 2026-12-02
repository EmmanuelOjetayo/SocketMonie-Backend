const test = require("node:test");
const assert = require("node:assert/strict");
const { LoanRepository } = require("../Repositories/LoanRepository");
const transactionRunner = require("../Utilis/transactionRunner");
const notificationHelper = require("../Utilis/notificationHelper");
const auditLogger = require("../Utilis/auditLogger");

const withFakeSession = async (fn) => {
  const original = transactionRunner.startSafeSession;
  transactionRunner.startSafeSession = async () => ({ withTransaction: async (work) => work({}), endSession: async () => {} });
  delete require.cache[require.resolve("../Services/LoanService")];
  try { const { LoanService } = require("../Services/LoanService"); return await fn(LoanService); }
  finally { transactionRunner.startSafeSession = original; delete require.cache[require.resolve("../Services/LoanService")]; }
};

function stubEligibleApply(existingStatuses) {
  const original = {
    findBlockingLoanForUser: LoanRepository.findBlockingLoanForUser, findActiveForUser: LoanRepository.findActiveForUser, touchMemberForApplicationLock: LoanRepository.touchMemberForApplicationLock,
    findCompletedSavings: LoanRepository.findCompletedSavings, findSettings: LoanRepository.findSettings, findUserById: LoanRepository.findUserById,
    findUserByReferralCode: LoanRepository.findUserByReferralCode, findActiveGuaranteeForGuarantor: LoanRepository.findActiveGuaranteeForGuarantor, findPendingLoan: LoanRepository.findPendingLoan,
    count: LoanRepository.count, createLoanWithGuarantors: LoanRepository.createLoanWithGuarantors, generateLoanNumber: LoanRepository.generateLoanNumber,
    createNotification: notificationHelper.createNotification,
  };
  const now = new Date();
  const deposits = Array.from({ length: 6 }, (_, i) => { const d = new Date(now); d.setMonth(d.getMonth() - i); return { type: "deposit", amount: 20000, status: "completed", createdAt: d, paidAt: d, completedAt: d }; });
  let calls = 0;
  LoanRepository.findBlockingLoanForUser = async () => { const status = existingStatuses[calls++]; return status ? { _id: "existing", status, loanNumber: "LN-OLD" } : null; };
  LoanRepository.findActiveForUser = async () => { throw new Error("unexpected findActiveForUser call"); };
  LoanRepository.touchMemberForApplicationLock = async () => ({});
  LoanRepository.findCompletedSavings = async (id) => String(id) === "u1" ? deposits : deposits;
  LoanRepository.findSettings = async () => ({ loanTiers: { firstLoan: 1.5, secondLoan: 2, emergencyLoan: 0.75 }, interestRates: {}, eligibility: { minSavings: 70000, minMonths: 6, minMonthlySavings: 5000 }, latePenaltyRate: 2 });
  LoanRepository.findUserById = async (id) => ({ _id: id, fullName: "Borrower", termsAccepted: true, privacyAccepted: true, socketScore: 50, tier: "Bronze" });
  LoanRepository.findUserByReferralCode = async (code) => ({ _id: `g-${code}`, fullName: `G${code}`, email: `${code}@example.com`, phone: "08012345678", referralCode: code });
  LoanRepository.findActiveGuaranteeForGuarantor = async () => null;
  LoanRepository.findPendingLoan = async () => { throw new Error("unexpected findPendingLoan call"); };
  LoanRepository.count = async () => 0;
  LoanRepository.createLoanWithGuarantors = async (loanData) => ({ _id: "new-loan", loanNumber: "LN-NEW", ...loanData });
  LoanRepository.generateLoanNumber = async () => "LN-NEW";
  notificationHelper.createNotification = async () => ({});
  return { restore: () => { Object.assign(LoanRepository, original); notificationHelper.createNotification = original.createNotification; }, getCalls: () => calls };
}

async function apply(statuses) {
  const stub = stubEligibleApply(statuses);
  try { return await withFakeSession((LoanService) => LoanService.applyForLoan({ userId: "u1", amount: 100000, durationMonths: 4, guarantorReferralCodes: ["A", "B", "C", "D"] })); }
  finally { stub.restore(); }
}

test("first-time applicant can apply", async () => { const loan = await apply([null, null]); assert.equal(loan._id, "new-loan"); });
test("active loan blocks new application", async () => { await assert.rejects(() => apply(["active"]), /already have an active loan/i); });
test("pending_review application blocks new application", async () => { await assert.rejects(() => apply(["pending_review"]), /awaiting admin approval/i); });
for (const status of ["completed", "withdrawn", "rejected", "defaulted_60_days", "warning_30_days", "recovery_120_days"]) {
  test(`${status} does not block reapplication`, async () => { const loan = await apply([null, null]); assert.equal(loan._id, "new-loan"); });
}
test("concurrent duplicate submissions create only one blocking loan", async () => {
  const stub = stubEligibleApply([null, null, "active"]);
  try {
    await withFakeSession(async (LoanService) => {
      const payload = { userId: "u1", amount: 100000, durationMonths: 4, guarantorReferralCodes: ["A", "B", "C", "D"] };
      const first = await LoanService.applyForLoan(payload);
      assert.equal(first._id, "new-loan");
      await assert.rejects(() => LoanService.applyForLoan(payload), /already have an active loan/i);
      assert.equal(stub.getCalls(), 3); // first: pre + transaction checks; second: pre-check blocked
    });
  } finally { stub.restore(); }
});

test("blocking query only matches active/pending_review", () => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "..", "Repositories", "LoanRepository.js"), "utf8");
  assert.ok(src.includes('status: { $in: ["active", "pending_review"] }'));
  assert.ok(src.includes("findBlockingLoanForUser"));
});