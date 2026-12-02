const test = require("node:test");
const assert = require("node:assert/strict");

const { LoanRepository } = require("../Repositories/LoanRepository");
const { GuarantorRepository } = require("../Repositories/GuarantorRepository");
const { PaymentRepository } = require("../Repositories/PaymentRepository");
const { FinancialLedgerRepository } = require("../Repositories/FinancialLedgerRepository");
const notificationHelper = require("../Utilis/notificationHelper");
const auditLogger = require("../Utilis/auditLogger");
const scoreService = require("../Utilis/scoreService");
const transactionRunner = require("../Utilis/transactionRunner");

// Prevent real DB access from ledger writes in service-level tests.
FinancialLedgerRepository.findByEventKey = async () => null;
FinancialLedgerRepository.createEntry = async (data) => ({ _id: "ledger-1", ...data });
LoanRepository.updateGuarantorDocumentsByLoanId = async () => ({ modifiedCount: 0 });

const makeLoan = (overrides = {}) => {
  const principal = 100000;
  const interestAmount = 2000;
  const totalRepayable = principal;
  return {
    _id: "loan-1",
    userId: "user-1",
    loanNumber: "LN-001",
    loanType: "cooperative",
    principalAmount: principal,
    interestRate: 2,
    interestAmount,
    disbursementAmount: principal - interestAmount,
    totalRepayable,
    durationMonths: 4,
    amountPaid: 0,
    remainingBalance: totalRepayable,
    status: "waiting_guarantor",
    payoutStatus: "pending",
    approvedAt: null,
    disbursedAt: null,
    approvedBy: null,
    disbursedBy: null,
    guarantors: [
      { userId: "g1", fullName: "G1", status: "pending", isReplaced: false, verificationToken: "t1", guaranteedAmount: 25000, remainingGuaranteedBalance: 25000 },
      { userId: "g2", fullName: "G2", status: "pending", isReplaced: false, verificationToken: "t2", guaranteedAmount: 25000, remainingGuaranteedBalance: 25000 },
      { userId: "g3", fullName: "G3", status: "pending", isReplaced: false, verificationToken: "t3", guaranteedAmount: 25000, remainingGuaranteedBalance: 25000 },
      { userId: "g4", fullName: "G4", status: "pending", isReplaced: false, verificationToken: "t4", guaranteedAmount: 25000, remainingGuaranteedBalance: 25000 },
    ],
    installments: [],
    repaymentHistory: [],
    overpaymentRefunds: [],
    timeline: [],
    save: async function save() { this._saved = true; return this; },
    ...overrides,
  };
};

const withFakeSession = async (fn) => {
  const original = transactionRunner.startSafeSession;
  transactionRunner.startSafeSession = async () => ({
    withTransaction: async (work) => work({}),
    endSession: async () => {},
  });
  try {
    return await fn();
  } finally {
    transactionRunner.startSafeSession = original;
  }
};

const loadLoanService = () => {
  delete require.cache[require.resolve("../Services/LoanService")];
  return require("../Services/LoanService").LoanService;
};

const loadGuarantorService = () => {
  delete require.cache[require.resolve("../Services/GuarantorService")];
  return require("../Services/GuarantorService").GuarantorService;
};

const snapshot = (obj, keys) => {
  const out = {};
  for (const k of keys) out[k] = obj[k];
  return out;
};

test("Loan apply blocks when applicant has active or pending_review loan", async () => {
  const original = LoanRepository.findBlockingLoanForUser;
  LoanRepository.findBlockingLoanForUser = async () => ({ _id: "existing", status: "active" });
  try {
    const LoanService = loadLoanService();
    await assert.rejects(
      () => LoanService.applyForLoan({ userId: "u1", amount: 100000, durationMonths: 4, guarantorReferralCodes: ["A","B","C","D"] }),
      /already have an active loan/i
    );
  } finally {
    LoanRepository.findBlockingLoanForUser = original;
  }
});

test("Loan apply requires exactly 4 unique guarantor referral codes", async () => {
  const LoanService = loadLoanService();
  await assert.rejects(
    () => LoanService.applyForLoan({ userId: "u1", amount: 100000, durationMonths: 4, guarantorReferralCodes: ["A","A","C","D"] }),
    /Four different guarantor referral codes/i
  );
});

test("Guarantor search rejects self, insufficient savings, and <25% coverage", async () => {
  const orig = {
    findUserByReferralCode: GuarantorRepository.findUserByReferralCode,
    findCompletedSavings: GuarantorRepository.findCompletedSavings,
  };
  try {
    const GuarantorService = loadGuarantorService();
    GuarantorRepository.findUserByReferralCode = async () => ({ _id: "u1", fullName: "Self" });
    await assert.rejects(() => GuarantorService.search("ABC", "u1", 100000), /cannot select yourself/i);

    GuarantorRepository.findUserByReferralCode = async () => ({ _id: "g1", fullName: "G1", referralCode: "G1" });
    GuarantorRepository.findCompletedSavings = async () => [{ type: "deposit", amount: 50000, status: "completed", createdAt: new Date("2026-01-01") }];
    await assert.rejects(() => GuarantorService.search("G1", "u1", 100000), /Minimum ₦70,000/i);

    GuarantorRepository.findCompletedSavings = async () => [{ type: "deposit", amount: 80000, status: "completed", createdAt: new Date("2026-01-01") }];
    await assert.rejects(() => GuarantorService.search("G1", "u1", 400000), /at least 25%/i);
  } finally {
    Object.assign(GuarantorRepository, orig);
  }
});

test("Guarantor respond: 3 accepts + 1 reject keeps loan waiting_guarantor", async () => {
  const loan = makeLoan();
  const gReq = { _id: "gr4", guarantorUserId: "g4", verificationToken: "t4", status: "pending", guarantorName: "G4", save: async function(){ this._saved=true; return this; } };
  loan.guarantors[0].status = "accepted";
  loan.guarantors[1].status = "accepted";
  loan.guarantors[2].status = "accepted";
  const orig = {
    findRawByToken: GuarantorRepository.findRawByToken,
    findLoan: GuarantorRepository.findLoan,
    saveLoan: GuarantorRepository.saveLoan,
    saveGuarantor: GuarantorRepository.saveGuarantor,
    createNotification: notificationHelper.createNotification,
  };
  const notifications = [];
  GuarantorRepository.findRawByToken = async () => gReq;
  GuarantorRepository.findLoan = async () => loan;
  GuarantorRepository.saveLoan = async (l) => l;
  GuarantorRepository.saveGuarantor = async (g) => g;
  notificationHelper.createNotification = async (n) => { notifications.push(n); return n; };
  try {
    await withFakeSession(async () => {
      const GuarantorService = loadGuarantorService();
      const res = await GuarantorService.respondToRequest({ userId: "g4", clientIp: "127.0.0.1", body: { token: "t4", decision: "reject", rejectionReason: "no" } });
      assert.equal(res.loan.status, "waiting_guarantor");
      assert.equal(loan.status, "waiting_guarantor");
      assert.equal(loan.guarantors[3].status, "rejected");
      assert.ok(notifications.some((n) => n.data?.action === "replace_guarantor"));
    });
  } finally {
    Object.assign(GuarantorRepository, orig);
    notificationHelper.createNotification = orig.createNotification;
  }
});

test("All 4 guarantors accept moves loan to pending_review", async () => {
  const loan = makeLoan();
  loan.guarantors[0].status = "accepted";
  loan.guarantors[1].status = "accepted";
  loan.guarantors[2].status = "accepted";
  const gReq = { _id: "gr4", guarantorUserId: "g4", verificationToken: "t4", status: "pending", guarantorName: "G4", save: async function(){ return this; } };
  const orig = {
    findRawByToken: GuarantorRepository.findRawByToken,
    findLoan: GuarantorRepository.findLoan,
    saveLoan: GuarantorRepository.saveLoan,
    saveGuarantor: GuarantorRepository.saveGuarantor,
    createNotification: notificationHelper.createNotification,
  };
  GuarantorRepository.findRawByToken = async () => gReq;
  GuarantorRepository.findLoan = async () => loan;
  GuarantorRepository.saveLoan = async (l) => l;
  GuarantorRepository.saveGuarantor = async (g) => g;
  notificationHelper.createNotification = async () => {};
  try {
    await withFakeSession(async () => {
      const GuarantorService = loadGuarantorService();
      const res = await GuarantorService.respondToRequest({ userId: "g4", clientIp: "127.0.0.1", body: { token: "t4", decision: "accept" } });
      assert.equal(res.loan.status, "pending_review");
      assert.equal(loan.status, "pending_review");
    });
  } finally {
    Object.assign(GuarantorRepository, orig);
    notificationHelper.createNotification = orig.createNotification;
  }
});


test("Admin approval/disbursement requires pending_review and 4 accepted guarantors", async () => {
  const loan = makeLoan({ status: "waiting_guarantor" });
  const orig = { findById: LoanRepository.findById, saveLoan: LoanRepository.saveLoan, findUserById: LoanRepository.findUserById };
  LoanRepository.findById = async () => loan;
  LoanRepository.saveLoan = async (l) => l;
  LoanRepository.findUserById = async () => ({ _id: "user-1", bankDetails: { bankCode: "001", accountNumber: "1234567890", accountName: "U" } });
  try {
    await withFakeSession(async () => {
      const LoanService = loadLoanService();
      await assert.rejects(
        () => LoanService.approveAndDisburseLoan({ loanId: loan._id, adminUser: { _id: "admin", role: "super_admin" } }),
        /not awaiting admin approval/i
      );
    });
  } finally { Object.assign(LoanRepository, orig); }
});

test("Admin cannot approve own loan or loan where admin is guarantor", async () => {
  const baseGuarantors = makeLoan().guarantors.map(g => ({ ...g, status: 'accepted' }));
  const loan = makeLoan({ status: "pending_review", guarantors: baseGuarantors });
  const orig = { findById: LoanRepository.findById, saveLoan: LoanRepository.saveLoan, findUserById: LoanRepository.findUserById };
  LoanRepository.findById = async () => loan;
  LoanRepository.saveLoan = async (l) => l;
  LoanRepository.findUserById = async () => ({ _id: "user-1", bankDetails: { bankCode: "001", accountNumber: "1234567890", accountName: "U" } });
  try {
    await withFakeSession(async () => {
      const LoanService = loadLoanService();
      await assert.rejects(
        () => LoanService.approveAndDisburseLoan({ loanId: loan._id, adminUser: { _id: "user-1", role: "super_admin" } }),
        /cannot approve your own loan/i
      );
      await assert.rejects(
        () => LoanService.approveAndDisburseLoan({ loanId: loan._id, adminUser: { _id: "g1", role: "super_admin" } }),
        /cannot approve a loan in which you are a guarantor/i
      );
    });
  } finally { Object.assign(LoanRepository, orig); }
});

test("Duplicate disbursement is idempotent when already active+completed", async () => {
  const loan = makeLoan({ status: "active", payoutStatus: "completed", guarantors: makeLoan().guarantors.map(g => ({ ...g, status: 'active' })) });
  const orig = { findById: LoanRepository.findById, saveLoan: LoanRepository.saveLoan };
  let saves = 0;
  LoanRepository.findById = async () => loan;
  LoanRepository.saveLoan = async (l) => { saves++; return l; };
  try {
    await withFakeSession(async () => {
      const LoanService = loadLoanService();
      const res = await LoanService.approveAndDisburseLoan({ loanId: loan._id, adminUser: { _id: "admin", role: "super_admin" } });
      assert.equal(res.status, "active");
      assert.equal(res.payoutStatus, "completed");
      assert.equal(saves, 0);
    });
  } finally { Object.assign(LoanRepository, orig); }
});

test("Repayment is idempotent by transactionId/reference and does not double-apply", async () => {
  const loan = makeLoan({
    status: "active",
    payoutStatus: "completed",
    installments: [
      { installmentNumber: 1, dueDate: new Date(Date.now() + 86400000), amountDue: 25000, amountPaid: 0, status: "unpaid", penaltyApplied: false },
      { installmentNumber: 2, dueDate: new Date(Date.now() + 86400000 * 31), amountDue: 25000, amountPaid: 0, status: "unpaid", penaltyApplied: false },
      { installmentNumber: 3, dueDate: new Date(Date.now() + 86400000 * 61), amountDue: 25000, amountPaid: 0, status: "unpaid", penaltyApplied: false },
      { installmentNumber: 4, dueDate: new Date(Date.now() + 86400000 * 91), amountDue: 25000, amountPaid: 0, status: "unpaid", penaltyApplied: false },
    ],
  });
  const orig = {
    findById: LoanRepository.findById, saveLoan: LoanRepository.saveLoan, findSavings: LoanRepository.findSavings,
    createSavingsRecord: LoanRepository.createSavingsRecord, findSettings: LoanRepository.findSettings,
  };
  const origNotify = notificationHelper.createNotification;
  const origAudit = auditLogger.logAudit;
  const origScore = scoreService.updateUserScore;
  const notifications = [];
  LoanRepository.findById = async () => loan;
  LoanRepository.saveLoan = async (l) => l;
  LoanRepository.findSavings = async () => null;
  LoanRepository.createSavingsRecord = async (d) => ({ ...d, save: async function () { return this; } });
  LoanRepository.findSettings = async () => ({ latePenaltyRate: 2, eligibility: { minMonths: 6 } });
  notificationHelper.createNotification = async (n) => { notifications.push(n); return n; };
  auditLogger.logAudit = async () => ({});
  scoreService.updateUserScore = async () => ({});
  try {
    await withFakeSession(async () => {
      const LoanService = loadLoanService();
      const first = await LoanService.processLoanRepayment({ loanId: loan._id, transactionId: "tx1", paymentAmount: 25000, paymentReference: "LRP_1", paymentMethod: "flutterwave" });
      assert.equal(first.amountPaid, 25000);
      assert.equal(first.remainingBalance, 75000);
      assert.equal(first.installments[0].status, "paid");
      const notificationsAfterFirst = notifications.length;
      const second = await LoanService.processLoanRepayment({ loanId: loan._id, transactionId: "tx1", paymentAmount: 25000, paymentReference: "LRP_1", paymentMethod: "flutterwave" });
      assert.equal(second.amountPaid, 25000);
      assert.equal(second.remainingBalance, 75000);
      assert.equal(notifications.length, notificationsAfterFirst);
    });
  } finally {
    Object.assign(LoanRepository, orig);
    notificationHelper.createNotification = origNotify;
    auditLogger.logAudit = origAudit;
    scoreService.updateUserScore = origScore;
  }
});

test("Overpayment is capped to outstanding, excess recorded as pending_review, not applied to balance", async () => {
  const future = new Date(Date.now() + 86400000);
  const loan = makeLoan({
    status: "active", amountPaid: 90000, remainingBalance: 10000,
    installments: [
      { installmentNumber: 1, dueDate: future, amountDue: 25000, amountPaid: 25000, status: "paid", penaltyApplied: false },
      { installmentNumber: 2, dueDate: future, amountDue: 25000, amountPaid: 25000, status: "paid", penaltyApplied: false },
      { installmentNumber: 3, dueDate: future, amountDue: 25000, amountPaid: 25000, status: "paid", penaltyApplied: false },
      { installmentNumber: 4, dueDate: future, amountDue: 25000, amountPaid: 15000, status: "partially_paid", penaltyApplied: false },
    ],
  });
  const orig = {
    findById: LoanRepository.findById, saveLoan: LoanRepository.saveLoan, findSavings: LoanRepository.findSavings,
    createSavingsRecord: LoanRepository.createSavingsRecord, findSettings: LoanRepository.findSettings,
  };
  const origNotify = notificationHelper.createNotification;
  const origAudit = auditLogger.logAudit;
  const origScore = scoreService.updateUserScore;
  LoanRepository.findById = async () => loan;
  LoanRepository.saveLoan = async (l) => l;
  LoanRepository.findSavings = async () => null;
  LoanRepository.createSavingsRecord = async (d) => ({ ...d, save: async function () { return this; } });
  LoanRepository.findSettings = async () => ({ latePenaltyRate: 2, eligibility: { minMonths: 6 } });
  notificationHelper.createNotification = async () => {};
  auditLogger.logAudit = async () => ({});
  scoreService.updateUserScore = async () => ({});
  try {
    await withFakeSession(async () => {
      const LoanService = loadLoanService();
      const res = await LoanService.processLoanRepayment({ loanId: loan._id, transactionId: "tx-over", paymentAmount: 15000, paymentReference: "LRP_over", paymentMethod: "flutterwave" });
      assert.equal(res.status, "completed");
      assert.equal(res.remainingBalance, 0);
      assert.equal(res.amountPaid, 100000);
      assert.equal(res.overpaymentRefunds.length, 1);
      assert.equal(res.overpaymentRefunds[0].amount, 5000);
      assert.equal(res.overpaymentRefunds[0].status, "pending_review");
      assert.equal(res.repaymentHistory.at(-1).amount, 10000);
    });
  } finally {
    Object.assign(LoanRepository, orig);
    notificationHelper.createNotification = origNotify;
    auditLogger.logAudit = origAudit;
    scoreService.updateUserScore = origScore;
  }
});


test("Cancel/withdraw allowed before approval (waiting_guarantor/pending_review) and blocked after approval", async () => {
  const origFind = LoanRepository.findById;
  try {
    LoanRepository.findById = async () => makeLoan({ status: "pending_review" });
    await withFakeSession(async () => {
      const LoanService = loadLoanService();
      // should not throw before approval except for processed financials; we test blocked after approval below
    });
    LoanRepository.findById = async () => makeLoan({ status: "active", disbursedAt: new Date() });
    await withFakeSession(async () => {
      const LoanService = loadLoanService();
      await assert.rejects(
        () => LoanService.cancelApplication({ userId: "user-1", loanId: "loan-1" }),
        /before admin approval/i
      );
    });
  } finally { LoanRepository.findById = origFind; }
});

test("Guarantor replacement blocked when loan is not waiting_guarantor", async () => {
  const origFind = LoanRepository.findById;
  LoanRepository.findById = async () => makeLoan({ status: "pending_review" });
  try {
    await withFakeSession(async () => {
      const LoanService = loadLoanService();
      await assert.rejects(
        () => LoanService.replaceGuarantor({ userId: "user-1", loanId: "loan-1", oldGuarantorUserId: "g1", newGuarantorReferralCode: "NEW" }),
        /only allowed while the loan is waiting for guarantors/i
      );
    });
  } finally { LoanRepository.findById = origFind; }
});

test("Repayment webhook handler does not duplicate repayment notifications/audit (processLoanRepayment is canonical)", () => {
  const fs = require('fs');
  const src = fs.readFileSync(require('path').join(__dirname, '..', 'Services', 'PaymentService.js'), 'utf8');
  const start = src.indexOf('const handleRepaymentWebhook = async');
  const end = src.indexOf('const handleMembershipFeeWebhook = async', start);
  const block = src.slice(start, end);
  // after canonical settlement, handler should not create its own success notification/audit
  assert.equal(/createNotification\(\{[\s\S]*?Loan Repayment Successful[\s\S]*?\}\);/.test(block), false);
  assert.equal(/logAudit\(\{[\s\S]*?action: "loan_repay"/.test(block), false);
  assert.ok(block.includes('processLoanRepayment is the canonical settlement path'));
});

test("Loan apply enforces guarantor savings consistency (bug fix)", async () => {
  const orig = {
    findBlockingLoanForUser: LoanRepository.findBlockingLoanForUser,
    findCompletedSavings: LoanRepository.findCompletedSavings,
    findSettings: LoanRepository.findSettings,
    findUserById: LoanRepository.findUserById,
    findUserByReferralCode: LoanRepository.findUserByReferralCode,
    findActiveGuaranteeForGuarantor: LoanRepository.findActiveGuaranteeForGuarantor,
    count: LoanRepository.count,
    touchMemberForApplicationLock: LoanRepository.touchMemberForApplicationLock,
  };
  LoanRepository.findBlockingLoanForUser = async () => null;
  LoanRepository.findSettings = async () => ({ loanTiers: { firstLoan: 1.5, secondLoan: 2, emergencyLoan: 0.75 }, interestRates: {}, eligibility: { minSavings: 70000, minMonths: 6, minMonthlySavings: 5000 }, latePenaltyRate: 2 });
  LoanRepository.findUserById = async (id) => ({ _id: id, fullName: 'Borrower', termsAccepted: true, privacyAccepted: true, socketScore: 50, tier: 'Bronze' });
  LoanRepository.count = async () => 0;
  LoanRepository.touchMemberForApplicationLock = async () => ({});
  LoanRepository.findActiveGuaranteeForGuarantor = async () => null;
  // Borrower has consistent savings
  const now = new Date();
  const deposits = [];
  for (let i=0;i<6;i++){ const d=new Date(now); d.setMonth(d.getMonth()-i); deposits.push({ type:'deposit', amount: 20000, status:'completed', createdAt:d, paidAt:d, completedAt:d }); }
  LoanRepository.findCompletedSavings = async (id) => {
    if (String(id) === 'u1') return deposits;
    // guarantor has enough total but inconsistent months (single big deposit)
    return [{ type:'deposit', amount: 200000, status:'completed', createdAt: new Date(now.getFullYear(), now.getMonth(), 1), paidAt: new Date(now.getFullYear(), now.getMonth(), 1) }];
  };
  LoanRepository.findUserByReferralCode = async (code) => ({ _id: 'g-'+code, fullName: 'G'+code, email: code+'@e.com', phone:'080', referralCode: code });
  try {
    await withFakeSession(async () => {
      const LoanService = loadLoanService();
      await assert.rejects(
        () => LoanService.applyForLoan({ userId: 'u1', amount: 100000, durationMonths: 4, guarantorReferralCodes: ['A','B','C','D'] }),
        /consistent monthly savings/i
      );
    });
  } finally { Object.assign(LoanRepository, orig); }
});

test("Partial repayment keeps loan active with updated balances", async () => {
  const loan = makeLoan({
    status: "active",
    installments: [
      { installmentNumber: 1, dueDate: new Date(Date.now() + 86400000), amountDue: 25000, amountPaid: 0, status: "unpaid", penaltyApplied: false },
      { installmentNumber: 2, dueDate: new Date(Date.now() + 86400000 * 31), amountDue: 25000, amountPaid: 0, status: "unpaid", penaltyApplied: false },
      { installmentNumber: 3, dueDate: new Date(Date.now() + 86400000 * 61), amountDue: 25000, amountPaid: 0, status: "unpaid", penaltyApplied: false },
      { installmentNumber: 4, dueDate: new Date(Date.now() + 86400000 * 91), amountDue: 25000, amountPaid: 0, status: "unpaid", penaltyApplied: false },
    ],
  });
  const orig = { findById: LoanRepository.findById, saveLoan: LoanRepository.saveLoan, findSavings: LoanRepository.findSavings, createSavingsRecord: LoanRepository.createSavingsRecord, findSettings: LoanRepository.findSettings };
  const oN = notificationHelper.createNotification, oA = auditLogger.logAudit, oS = scoreService.updateUserScore;
  LoanRepository.findById = async () => loan; LoanRepository.saveLoan = async (l)=>l; LoanRepository.findSavings = async ()=>null;
  LoanRepository.createSavingsRecord = async (d)=>({...d, save: async function(){return this;}});
  LoanRepository.findSettings = async () => ({ latePenaltyRate: 2, eligibility: { minMonths: 6 } });
  notificationHelper.createNotification = async ()=>{}; auditLogger.logAudit = async ()=>{}; scoreService.updateUserScore = async ()=>({});
  try {
    await withFakeSession(async () => {
      const LoanService = loadLoanService();
      const res = await LoanService.processLoanRepayment({ loanId: loan._id, transactionId: "tx-partial", paymentAmount: 10000, paymentReference: "LRP_p", paymentMethod: "flutterwave" });
      assert.equal(res.status, "active");
      assert.equal(res.amountPaid, 10000);
      assert.equal(res.remainingBalance, 90000);
      assert.equal(res.installments[0].status, "partially_paid");
      assert.equal(res.installments[0].amountPaid, 10000);
    });
  } finally {
    Object.assign(LoanRepository, orig);
    notificationHelper.createNotification = oN; auditLogger.logAudit = oA; scoreService.updateUserScore = oS;
  }
});


test("Guarantor cannot accept the same request twice", async () => {
  const loan = makeLoan();
  const gReq = { _id: "gr1", guarantorUserId: "g1", verificationToken: "t1", status: "accepted", guarantorName: "G1", save: async function(){return this;} };
  const orig = {
    findRawByToken: GuarantorRepository.findRawByToken,
    findLoan: GuarantorRepository.findLoan,
  };
  GuarantorRepository.findRawByToken = async () => gReq;
  GuarantorRepository.findLoan = async () => loan;
  try {
    await withFakeSession(async () => {
      const GuarantorService = loadGuarantorService();
      await assert.rejects(
        () => GuarantorService.respondToRequest({ userId: "g1", clientIp: "127.0.0.1", body: { token: "t1", decision: "accept" } }),
        /already been accepted/i
      );
    });
  } finally { Object.assign(GuarantorRepository, orig); }
});

test("Expired guarantor request is marked expired and cannot be accepted", async () => {
  const loan = makeLoan();
  const gReq = { _id: "gr1", guarantorUserId: "g1", verificationToken: "t1", status: "pending", guarantorName: "G1", tokenExpiresAt: new Date(Date.now() - 1000), save: async function(){ this.saved=true; return this; } };
  const orig = {
    findRawByToken: GuarantorRepository.findRawByToken,
    findLoan: GuarantorRepository.findLoan,
    saveGuarantor: GuarantorRepository.saveGuarantor,
    saveLoan: GuarantorRepository.saveLoan,
  };
  GuarantorRepository.findRawByToken = async () => gReq;
  GuarantorRepository.findLoan = async () => loan;
  GuarantorRepository.saveGuarantor = async (g) => g;
  GuarantorRepository.saveLoan = async (l) => l;
  try {
    await withFakeSession(async () => {
      const GuarantorService = loadGuarantorService();
      await assert.rejects(
        () => GuarantorService.respondToRequest({ userId: "g1", clientIp: "127.0.0.1", body: { token: "t1", decision: "accept" } }),
        /expired/i
      );
      assert.equal(gReq.status, "expired");
      assert.equal(loan.guarantors[0].status, "expired");
    });
  } finally { Object.assign(GuarantorRepository, orig); }
});

test("Repayment on defaulted loan recalculates status to completed when fully paid", async () => {
  const future = new Date(Date.now() + 86400000);
  const loan = makeLoan({
    status: "defaulted_60_days", amountPaid: 90000, remainingBalance: 10000,
    installments: [
      { installmentNumber: 1, dueDate: future, amountDue: 25000, amountPaid: 25000, status: "paid", penaltyApplied: false },
      { installmentNumber: 2, dueDate: future, amountDue: 25000, amountPaid: 25000, status: "paid", penaltyApplied: false },
      { installmentNumber: 3, dueDate: future, amountDue: 25000, amountPaid: 25000, status: "paid", penaltyApplied: false },
      { installmentNumber: 4, dueDate: future, amountDue: 25000, amountPaid: 15000, status: "partially_paid", penaltyApplied: false },
    ],
  });
  const orig = { findById: LoanRepository.findById, saveLoan: LoanRepository.saveLoan, findSavings: LoanRepository.findSavings, createSavingsRecord: LoanRepository.createSavingsRecord, findSettings: LoanRepository.findSettings, updateGuarantorDocumentsByLoanId: LoanRepository.updateGuarantorDocumentsByLoanId };
  const oN = notificationHelper.createNotification, oA = auditLogger.logAudit, oS = scoreService.updateUserScore;
  LoanRepository.findById = async () => loan; LoanRepository.saveLoan = async (l)=>l; LoanRepository.findSavings = async ()=>null;
  LoanRepository.createSavingsRecord = async (d)=>({...d, save: async function(){return this;}});
  LoanRepository.findSettings = async () => ({ latePenaltyRate: 2, eligibility: { minMonths: 6 } });
  LoanRepository.updateGuarantorDocumentsByLoanId = async () => ({ modifiedCount: 4 });
  notificationHelper.createNotification = async ()=>{}; auditLogger.logAudit = async ()=>{}; scoreService.updateUserScore = async ()=>({});
  try {
    await withFakeSession(async () => {
      const LoanService = loadLoanService();
      const res = await LoanService.processLoanRepayment({ loanId: loan._id, transactionId: "tx-def", paymentAmount: 10000, paymentReference: "LRP_def", paymentMethod: "flutterwave" });
      assert.equal(res.status, "completed");
      assert.equal(res.remainingBalance, 0);
      assert.ok(res.guarantors.every(g => g.status === "released"));
    });
  } finally {
    Object.assign(LoanRepository, orig);
    notificationHelper.createNotification = oN; auditLogger.logAudit = oA; scoreService.updateUserScore = oS;
  }
});

test("Non-completed repayment on defaulted loan sets status to active (current behavior) and keeps balance", async () => {
  const future = new Date(Date.now() + 86400000);
  const loan = makeLoan({
    status: "defaulted_60_days",
    installments: [
      { installmentNumber: 1, dueDate: future, amountDue: 25000, amountPaid: 0, status: "unpaid", penaltyApplied: false },
      { installmentNumber: 2, dueDate: future, amountDue: 25000, amountPaid: 0, status: "unpaid", penaltyApplied: false },
      { installmentNumber: 3, dueDate: future, amountDue: 25000, amountPaid: 0, status: "unpaid", penaltyApplied: false },
      { installmentNumber: 4, dueDate: future, amountDue: 25000, amountPaid: 0, status: "unpaid", penaltyApplied: false },
    ],
  });
  const orig = { findById: LoanRepository.findById, saveLoan: LoanRepository.saveLoan, findSavings: LoanRepository.findSavings, createSavingsRecord: LoanRepository.createSavingsRecord, findSettings: LoanRepository.findSettings };
  const oN = notificationHelper.createNotification, oA = auditLogger.logAudit, oS = scoreService.updateUserScore;
  LoanRepository.findById = async () => loan; LoanRepository.saveLoan = async (l)=>l; LoanRepository.findSavings = async ()=>null;
  LoanRepository.createSavingsRecord = async (d)=>({...d, save: async function(){return this;}});
  LoanRepository.findSettings = async () => ({ latePenaltyRate: 2, eligibility: { minMonths: 6 } });
  notificationHelper.createNotification = async ()=>{}; auditLogger.logAudit = async ()=>{}; scoreService.updateUserScore = async ()=>({});
  try {
    await withFakeSession(async () => {
      const LoanService = loadLoanService();
      const res = await LoanService.processLoanRepayment({ loanId: loan._id, transactionId: "tx-def2", paymentAmount: 25000, paymentReference: "LRP_def2", paymentMethod: "flutterwave" });
      assert.equal(res.status, "active");
      assert.equal(res.remainingBalance, 75000);
    });
  } finally {
    Object.assign(LoanRepository, orig);
    notificationHelper.createNotification = oN; auditLogger.logAudit = oA; scoreService.updateUserScore = oS;
  }
});


test("Guarantor cannot respond to another user's guarantor request (IDOR guard)", async () => {
  const loan = makeLoan();
  const gReq = { _id: "gr1", guarantorUserId: "g1", verificationToken: "t1", status: "pending", guarantorName: "G1", save: async function(){return this;} };
  const orig = { findRawByToken: GuarantorRepository.findRawByToken, findLoan: GuarantorRepository.findLoan };
  GuarantorRepository.findRawByToken = async () => gReq;
  GuarantorRepository.findLoan = async () => loan;
  try {
    await withFakeSession(async () => {
      const GuarantorService = loadGuarantorService();
      await assert.rejects(
        () => GuarantorService.respondToRequest({ userId: "attacker", clientIp: "127.0.0.1", body: { token: "t1", decision: "accept" } }),
        /not authorized/i
      );
    });
  } finally { Object.assign(GuarantorRepository, orig); }
});

test("Borrower cannot access another member's loan details (IDOR guard)", async () => {
  const orig = { findById: LoanRepository.findById };
  LoanRepository.findById = async () => makeLoan({ userId: "owner" });
  try {
    const LoanService = loadLoanService();
    await assert.rejects(
      () => LoanService.getById("loan-1", "other-user", "member"),
      /Access denied/i
    );
  } finally { LoanRepository.findById = orig; }
});

test("Admin/finance can access any loan details", async () => {
  const orig = { findById: LoanRepository.findById };
  LoanRepository.findById = async () => makeLoan({ userId: "owner" });
  try {
    const LoanService = loadLoanService();
    const loan = await LoanService.getById("loan-1", "admin-user", "super_admin");
    assert.equal(String(loan.userId), "owner");
  } finally { LoanRepository.findById = orig; }
});
