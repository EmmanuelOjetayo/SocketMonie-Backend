const test = require("node:test");
const assert = require("node:assert/strict");

const { LoanRepository } = require("../Repositories/LoanRepository");
const { GuarantorRepository } = require("../Repositories/GuarantorRepository");
const notificationHelper = require("../Utilis/notificationHelper");
const transactionRunner = require("../Utilis/transactionRunner");
const { ELIGIBILITY, GUARANTOR_MIN_MONTHS } = require("../Config/constants");
const { computeMonthlyQualification } = require("../Utilis/savingsQualification");
const SystemSettings = require("../Models/SystemSettingsModel");

const NOW = new Date();
const MINIMUM_MONTHLY = 5000;
const MEMBER_MIN_SAVINGS = 70000;

const monthlyDeposit = (monthsAgo, amount = MINIMUM_MONTHLY, overrides = {}) => {
  const date = new Date(NOW.getFullYear(), NOW.getMonth() - monthsAgo, 1, 12);
  return {
    type: "deposit",
    amount,
    status: "completed",
    createdAt: date,
    paidAt: date,
    completedAt: date,
    ...overrides,
  };
};

const consistentSavings = (months, includeOpeningBalance = true) => {
  const records = Array.from({ length: months }, (_, i) => monthlyDeposit(i));
  if (includeOpeningBalance) {
    // Extra historical principal satisfies the separate minimum-net-savings
    // requirement without adding qualifying activity to the rolling window.
    records.push(monthlyDeposit(months + 1, MEMBER_MIN_SAVINGS));
  }
  return records;
};

const guarantorSavings = () => [
  monthlyDeposit(7, MEMBER_MIN_SAVINGS),
  ...Array.from({ length: 6 }, (_, i) => monthlyDeposit(i)),
];

const settings = () => ({
  loanTiers: { firstLoan: 1.5, secondLoan: 2, emergencyLoan: 0.75 },
  interestRates: {},
  eligibility: {
    minSavings: MEMBER_MIN_SAVINGS,
    minMonths: 3,
    minMonthlySavings: MINIMUM_MONTHLY,
  },
  latePenaltyRate: 2,
});

const loadLoanService = () => {
  delete require.cache[require.resolve("../Services/LoanService")];
  return require("../Services/LoanService").LoanService;
};

const originalRepository = { ...LoanRepository };
const originalGuarantorRepository = { ...GuarantorRepository };
const originalCreateNotification = notificationHelper.createNotification;
const originalStartSafeSession = transactionRunner.startSafeSession;

test.afterEach(() => {
  Object.assign(LoanRepository, originalRepository);
  Object.assign(GuarantorRepository, originalGuarantorRepository);
  notificationHelper.createNotification = originalCreateNotification;
  transactionRunner.startSafeSession = originalStartSafeSession;
});

async function memberEligibility(records, overrides = {}) {
  const original = {
    findCompletedSavings: LoanRepository.findCompletedSavings,
    findSettings: LoanRepository.findSettings,
    count: LoanRepository.count,
  };
  LoanRepository.findCompletedSavings = async () => records;
  LoanRepository.findSettings = async () => ({ ...settings(), ...overrides.settings });
  LoanRepository.count = async () => overrides.completedRegularLoansCount || 0;
  try {
    const LoanService = loadLoanService();
    return await LoanService.getEligibility(overrides.userId || "u1", overrides.loanType || "cooperative");
  } finally {
    Object.assign(LoanRepository, original);
  }
}

test("loan savings consistency defaults are 3 months, while guarantor consistency remains 6 months", () => {
  assert.equal(ELIGIBILITY.minMonths, 3);
  assert.equal(GUARANTOR_MIN_MONTHS, 6);
  assert.equal(SystemSettings.schema.path("eligibility.minMonths").options.default, 3);
});

test("member with 2 months of consistent savings remains ineligible on the savings-consistency requirement", async () => {
  const result = await memberEligibility(consistentSavings(2));
  assert.equal(result.minMonths, 3);
  assert.equal(result.monthsCount, 2);
  assert.equal(result.isConsistent, false);
  assert.equal(result.meetsSavingsThreshold, true); // isolate this requirement
  assert.equal(result.isEligible, false);
});

test("member with 3 months of consistent savings satisfies savings consistency when all other requirements pass", async () => {
  const result = await memberEligibility(consistentSavings(3));
  assert.equal(result.minMonths, 3);
  assert.equal(result.monthsCount, 3);
  assert.equal(result.isConsistent, true);
  assert.equal(result.meetsSavingsThreshold, true);
  assert.equal(result.isEligible, true);
});

test("member with 6 months of consistent savings still satisfies loan eligibility", async () => {
  const result = await memberEligibility(consistentSavings(6));
  assert.equal(result.isConsistent, true);
  assert.equal(result.meetsSavingsThreshold, true);
  assert.equal(result.isEligible, true);
  assert.equal(result.minMonths, 3);
  assert.equal(result.monthsCount, 3); // evaluated in the rolling 3-month window
});

test("inconsistent savings inside the rolling 3-month window remain ineligible", async () => {
  const records = consistentSavings(3);
  const memberDeposit = records.find((r) => r.amount === MINIMUM_MONTHLY);
  memberDeposit.amount = MINIMUM_MONTHLY - 100;
  const result = await memberEligibility(records);
  assert.equal(result.meetsSavingsThreshold, true);
  assert.equal(result.isConsistent, false);
  assert.equal(result.monthsCount, 2);
  assert.equal(result.isEligible, false);
});

test("a missed month or withdrawals reducing a month below the minimum still break consistency", async () => {
  const missedMonth = consistentSavings(3);
  const removable = missedMonth.findIndex((r) => r.amount === MINIMUM_MONTHLY);
  missedMonth.splice(removable, 1);
  assert.equal((await memberEligibility(missedMonth)).isEligible, false);

  const withdrawal = consistentSavings(3);
  const currentMonth = new Date(NOW.getFullYear(), NOW.getMonth(), 1, 12);
  withdrawal.push({ type: "withdrawal", amount: 100, status: "completed", createdAt: currentMonth, paidAt: currentMonth, completedAt: currentMonth });
  const result = await memberEligibility(withdrawal);
  assert.equal(result.isConsistent, false);
  assert.equal(result.isEligible, false);
});

test("shared qualification excludes non-completed records, minutes payments and other transaction types", () => {
  const base = consistentSavings(3, false).map((r) => ({ ...r }));
  const qualified = computeMonthlyQualification({ records: base, minimumMonthlyRequired: MINIMUM_MONTHLY, now: NOW, windowMonths: 3 });
  assert.equal(qualified.isConsistent, true);

  const withNoise = [
    ...base,
    monthlyDeposit(0, 50000, { status: "pending" }),
    monthlyDeposit(0, 50000, { category: "minutes_payment" }),
    monthlyDeposit(0, 50000, { type: "loan_repayment" }),
    monthlyDeposit(0, 50000, { type: "loan_disbursement" }),
  ];
  // Noise added on top of an already-qualifying month does not remove quality.
  assert.equal(computeMonthlyQualification({ records: withNoise, minimumMonthlyRequired: MINIMUM_MONTHLY, now: NOW, windowMonths: 3 }).isConsistent, true);

  const noiseOnly = withNoise.filter((r) => r.status !== "completed" || r.category === "minutes_payment" || !["deposit", "withdrawal"].includes(r.type));
  assert.equal(computeMonthlyQualification({ records: noiseOnly, minimumMonthlyRequired: MINIMUM_MONTHLY, now: NOW, windowMonths: 3 }).isConsistent, false);
});

test("rolling 3-month period includes current month and previous two calendar months; older history alone does not count", async () => {
  const threeConsecutive = await memberEligibility(consistentSavings(3));
  assert.equal(threeConsecutive.isConsistent, true);
  assert.equal(threeConsecutive.monthlyQualification.months.length, 3);

  const monthKey = (monthsAgo) => {
    const d = new Date(NOW.getFullYear(), NOW.getMonth() - monthsAgo, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  };
  assert.deepEqual(
    threeConsecutive.monthlyQualification.months.map((m) => m.key),
    [monthKey(2), monthKey(1), monthKey(0)]
  );

  // Three qualifying months and cumulative net savings exist, but none are in
  // the current or previous two calendar months.
  const outsideOnly = [monthlyDeposit(3), monthlyDeposit(4), monthlyDeposit(5), monthlyDeposit(6, MEMBER_MIN_SAVINGS)];
  const outsideResult = await memberEligibility(outsideOnly);
  assert.equal(outsideResult.meetsSavingsThreshold, true);
  assert.equal(outsideResult.isConsistent, false);
  assert.equal(outsideResult.isEligible, false);
});

async function runApplication({ memberSavings, guarantorRecords, termsAccepted = true, amount = 10000, activeLoan = null } = {}) {
  const original = {
    findBlockingLoanForUser: LoanRepository.findBlockingLoanForUser,
    findCompletedSavings: LoanRepository.findCompletedSavings,
    findSettings: LoanRepository.findSettings,
    findUserById: LoanRepository.findUserById,
    findUserByReferralCode: LoanRepository.findUserByReferralCode,
    findActiveGuaranteeForGuarantor: LoanRepository.findActiveGuaranteeForGuarantor,
    count: LoanRepository.count,
    touchMemberForApplicationLock: LoanRepository.touchMemberForApplicationLock,
    createLoanWithGuarantors: LoanRepository.createLoanWithGuarantors,
    generateLoanNumber: LoanRepository.generateLoanNumber,
  };
  const records = memberSavings || consistentSavings(3);
  const perGuarantor = guarantorRecords || guarantorSavings();
  let created = null;

  LoanRepository.findBlockingLoanForUser = async () => activeLoan;
  LoanRepository.findSettings = async () => settings();
  LoanRepository.findCompletedSavings = async (id) => {
    if (String(id) === "u1") return records;
    return perGuarantor;
  };
  LoanRepository.findUserById = async (id) => ({
    _id: id,
    fullName: "Member",
    termsAccepted,
    privacyAccepted: true,
    socketScore: 50,
    tier: "Bronze",
    bankDetails: {},
  });
  LoanRepository.findUserByReferralCode = async (code) => ({
    _id: `g-${code}`,
    fullName: `Guarantor ${code}`,
    email: `${code.toLowerCase()}@example.com`,
    phone: "08000000000",
    referralCode: code,
  });
  LoanRepository.findActiveGuaranteeForGuarantor = async () => null;
  LoanRepository.count = async () => 0;
  LoanRepository.touchMemberForApplicationLock = async () => ({});
  LoanRepository.createLoanWithGuarantors = async (loanData, guarantorsData) => {
    created = { loanData, guarantorsData };
    return { _id: "loan-1", ...loanData };
  };
  LoanRepository.generateLoanNumber = async () => "LNP-TEST-001";

  notificationHelper.createNotification = async () => ({});
  transactionRunner.startSafeSession = async () => ({ withTransaction: async (work) => work({}), endSession: async () => {} });

  try {
    const LoanService = loadLoanService();
    const promise = LoanService.applyForLoan({
      userId: "u1",
      amount,
      durationMonths: 3,
      loanType: "cooperative",
      disbursementMethod: "bank_transfer",
      purpose: "test loan eligibility",
      guarantorReferralCodes: ["A", "B", "C", "D"],
    });
    const result = await promise;
    return { result, created };
  } finally {
    Object.assign(LoanRepository, original);
  }
}

test("full loan application flow accepts a 3-month member only when guarantors, terms, limits and active-loan checks all pass", async () => {
  const { created } = await runApplication();
  assert.ok(created);
  assert.equal(created.loanData.status, "waiting_guarantor");
  assert.equal(created.loanData.principalAmount, 10000);
  assert.equal(created.guarantorsData.length, 4);

  await assert.rejects(() => runApplication({ memberSavings: consistentSavings(2) }), /save consistently for at least 3 months/i);
  await assert.rejects(() => runApplication({ termsAccepted: false }), /Terms and Conditions and Privacy Policy/i);
  await assert.rejects(() => runApplication({ amount: 10_000_000 }), /Maximum loan/i);
  await assert.rejects(() => runApplication({ activeLoan: { _id: "existing", status: "active" } }), /already have an active loan/i);
  await assert.rejects(() => runApplication({ amount: 10000, memberSavings: consistentSavings(3, false) }), /minimum net savings/i);
});

test("3-month member eligibility does not relax the separate 6-month guarantor consistency rule", async () => {
  await assert.rejects(
    () => runApplication({ guarantorRecords: consistentSavings(3) }),
    /consistent monthly savings/i
  );
});

test("GuarantorService search retains six-month consistency independently of member minMonths", async () => {
  const originalFindUser = GuarantorRepository.findUserByReferralCode;
  const originalFindSavings = GuarantorRepository.findCompletedSavings;
  GuarantorRepository.findUserByReferralCode = async () => ({
    _id: "g1",
    fullName: "Guarantor",
    referralCode: "G1",
    tier: "Bronze",
  });
  try {
    GuarantorRepository.findCompletedSavings = async () => consistentSavings(3);
    const GuarantorService = require("../Services/GuarantorService").GuarantorService;
    await assert.rejects(() => GuarantorService.search("G1", "u1"), /not eligible to act as a guarantor/i);

    GuarantorRepository.findCompletedSavings = async () => guarantorSavings();
    const result = await GuarantorService.search("G1", "u1");
    assert.equal(result.id, "g1");
  } finally {
    GuarantorRepository.findUserByReferralCode = originalFindUser;
    GuarantorRepository.findCompletedSavings = originalFindSavings;
  }
});
