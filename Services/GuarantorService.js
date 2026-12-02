const { startSafeSession } = require("../Utilis/transactionRunner");
const { GuarantorRepository } = require("../Repositories/GuarantorRepository");
const { createNotification } = require("../Utilis/notificationHelper");
const { computeMonthlyQualification } = require("../Utilis/savingsQualification");
const { MIN_MONTHLY_SAVINGS, ELIGIBILITY } = require("../Config/constants");
const AppError = require("../Utilis/AppError");
const Loan = require("../Models/LoanModel");
const Guarantor = require("../Models/GuarantorModel");

const GUARANTOR_TOKEN_TTL_MS = 72 * 60 * 60 * 1000;

const getNetSavings = async (userId) => {
  const savings = await GuarantorRepository.findCompletedSavings(userId);
  return savings.reduce(
    (sum, item) => sum + (item.type === "withdrawal" ? -item.amount : item.type === "deposit" ? item.amount : 0),
    0
  );
};

const checkSavingsConsistency = async (userId) => {
  const savings = await GuarantorRepository.findCompletedSavings(userId);
  const qualification = computeMonthlyQualification({
    records: savings,
    minimumMonthlyRequired: MIN_MONTHLY_SAVINGS,
    now: new Date(),
    windowMonths: ELIGIBILITY?.minMonths || 6,
  });
  return qualification.isConsistent;
};

const search = async (referralCode, userId, loanAmount = 0) => {
  const guarantor = await GuarantorRepository.findUserByReferralCode(referralCode.trim().toUpperCase());
  if (!guarantor) throw new AppError("Guarantor not found.", 404);
  if (guarantor._id.toString() === userId.toString()) {
    throw new AppError("You cannot select yourself as guarantor.", 400);
  }
  const netSavings = await getNetSavings(guarantor._id);
  if (netSavings < 70000) {
    throw new AppError(`This member has ₦${netSavings.toLocaleString()} in savings. Minimum ₦70,000 required to act as a guarantor.`, 400);
  }
  if (loanAmount > 0) {
    const requiredThreshold = loanAmount * 0.25;
    if (netSavings < requiredThreshold) {
      throw new AppError(
        `This member's savings (₦${netSavings.toLocaleString()}) must be at least 25% of the requested loan amount (₦${requiredThreshold.toLocaleString()}).`,
        400
      );
    }
  }
  if (!(await checkSavingsConsistency(guarantor._id))) {
    throw new AppError("This member has not maintained consistent savings. They are not eligible to act as a guarantor.", 400);
  }
  return {
    id: guarantor._id,
    fullName: guarantor.fullName,
    referralCode: guarantor.referralCode,
    tier: guarantor.tier,
    avatarUrl: guarantor.avatarUrl,
    netSavings,
  };
};

const getByLoan = async (loanId, userId, role) => {
  const loan = await GuarantorRepository.findLoan(loanId);
  if (!loan) throw new AppError("Loan not found.", 404);
  if (loan.userId.toString() !== userId.toString() && !["super_admin", "finance_manager"].includes(role)) {
    throw new AppError("Unauthorized.", 403);
  }
  const guarantors = await GuarantorRepository.findByLoan(loan._id);
  if (!guarantors || !guarantors.length) throw new AppError("No guarantor requests found.", 404);
  return { guarantors, loan };
};

const getSummaryStats = async (userId) => {
  const [guarantees, user] = await Promise.all([
    GuarantorRepository.findSummaryGuarantees(userId),
    GuarantorRepository.findUserScore(userId),
  ]);
  return {
    activeStanding: guarantees.length,
    activeGuaranteedAmount: guarantees.reduce(
      (sum, item) => sum + (item.remainingGuaranteedBalance ?? item.guaranteedAmount ?? 0),
      0
    ),
    socketScore: user?.socketScore ?? user?.score ?? null,
  };
};

async function getBorrowerSummary(applicantId, applicantLoan, applicant = {}) {
  const borrowerId = applicantId?._id || applicantId;
  const [savings, scoreUser, existingLoans] = await Promise.all([
    GuarantorRepository.findCompletedSavings(borrowerId),
    GuarantorRepository.findUserScore(borrowerId).catch(() => null),
    Loan.find({ userId: borrowerId, status: { $in: ["active", "warning_30_days", "defaulted_60_days", "restricted_90_days", "recovery_120_days"] }, remainingBalance: { $gt: 0 } }).lean(),
  ]);
  const qualification = computeMonthlyQualification({
    records: savings,
    minimumMonthlyRequired: MIN_MONTHLY_SAVINGS,
    now: new Date(),
    windowMonths: ELIGIBILITY?.minMonths || 6,
  });
  const netSavings = savings.reduce((sum, s) => sum + (s.type === "withdrawal" ? -Number(s.amount || 0) : s.type === "deposit" ? Number(s.amount || 0) : 0), 0);
  const recentSavings = [...savings]
    .sort((a, b) => new Date(b.historyDisplayAt || b.paidAt || b.completedAt || b.createdAt || 0) - new Date(a.historyDisplayAt || a.paidAt || a.completedAt || a.createdAt || 0))
    .slice(0, 8)
    .map((s) => ({ type: s.type, amount: Number(s.amount || 0), date: s.historyDisplayAt || s.paidAt || s.completedAt || s.createdAt || null, status: s.status }));
  const missedPeriods = qualification.months.filter((m) => !m.qualified).length;
  const activeSavingPeriods = qualification.months.filter((m) => Number(m.totalDeposits || 0) > 0 || Number(m.totalWithdrawals || 0) > 0).length;

  const current = existingLoans[0] || null;
  let currentLoan = null;
  if (current) {
    const installments = Array.isArray(current.installments) ? current.installments : [];
    const now = new Date();
    const unpaid = installments.filter((i) => i.status !== "paid");
    const overdueInstallments = unpaid.filter((i) => i.dueDate && new Date(i.dueDate).getTime() < now.getTime());
    const overdueAmount = overdueInstallments.reduce((sum, i) => sum + Math.max(0, Number(i.amountDue || 0) - Number(i.amountPaid || 0)), 0);
    const paid = installments.filter((i) => i.status === "paid");
    const onTime = paid.filter((i) => i.paidAt && i.dueDate && new Date(i.paidAt).getTime() <= new Date(i.dueDate).getTime());
    currentLoan = {
      loanNumber: current.loanNumber || null,
      originalAmount: Number(current.principalAmount || 0),
      totalRepayable: Number(current.totalRepayable || 0),
      outstandingBalance: Number(current.remainingBalance ?? 0),
      amountPaid: Number(current.amountPaid || 0),
      repaymentStatus: current.status,
      missedPayments: Number(current.missedPayments || 0),
      overdueAmount: Math.round(overdueAmount * 100) / 100,
      hasOverdue: overdueInstallments.length > 0 || Number(current.missedPayments || 0) > 0,
      repaymentConsistency: { paidInstallments: paid.length, totalInstallments: installments.length, onTimePaid: onTime.length, missedInstallments: overdueInstallments.length, isOnTrack: overdueInstallments.length === 0 },
      lastPaymentAt: current.lastPaymentAt || null,
    };
  }

  const requestedAmount = Number(applicantLoan?.principalAmount || applicantLoan?.amount || 0);
  const totalRepayable = Number(applicantLoan?.totalRepayable || requestedAmount || 0);
  const durationMonths = Number(applicantLoan?.durationMonths || 0);
  const monthlyInstallment = durationMonths > 0 ? Math.round((totalRepayable / durationMonths) * 100) / 100 : 0;

  return {
    savingsConsistency: {
      isConsistent: qualification.isConsistent,
      qualifyingMonths: qualification.qualifyingMonths,
      activeSavingPeriods,
      missedPeriods,
      windowMonths: qualification.windowMonths,
      minimumMonthlyRequired: qualification.minimumMonthlyRequired,
      months: qualification.months,
    },
    savingsHistory: recentSavings,
    netSavings: Math.round(netSavings * 100) / 100,
    socketScore: scoreUser?.socketScore ?? scoreUser?.score ?? applicant?.socketScore ?? applicantId?.socketScore ?? null,
    currentLoan,
    noActiveLoan: !currentLoan,
    requestedLoanAmount: requestedAmount,
    requestedDurationMonths: durationMonths,
    proposedRepayment: { totalRepayable, interestAmount: Number(applicantLoan?.interestAmount || 0), monthlyInstallment, durationMonths, firstDueDate: applicantLoan?.installments?.[0]?.dueDate || null },
  };
}

async function expireStaleGuarantorRequests(loanId = null) {
  const filter = { status: "pending", isReplaced: false, tokenExpiresAt: { $lte: new Date() } };
  if (loanId) filter.loanId = loanId;
  const stale = await Guarantor.find(filter).lean();
  if (!stale.length) return { expiredCount: 0 };
  await Guarantor.updateMany(filter, { $set: { status: "expired" } });
  for (const request of stale) {
    const loan = await Loan.findById(request.loanId);
    if (!loan) continue;
    const embedded = loan.guarantors?.find((g) => g.verificationToken === request.verificationToken);
    if (embedded && embedded.status === "pending") embedded.status = "expired";
    if (loan.status === "waiting_guarantor" && loan.guarantors?.filter((g) => !g.isReplaced).every((g) => g.status !== "pending")) {
      // Remains waiting_guarantor; borrower can replace an expired guarantor.
      loan.status = "waiting_guarantor";
    }
    await loan.save();
    await createNotification({ userId: loan.userId, type: "loan", title: "Guarantor Invitation Expired", message: `A guarantor invitation for ${loan.loanNumber || "your loan application"} has expired. Select a replacement while the application is awaiting guarantors.`, data: { loanId: loan._id, action: "replace_guarantor", guarantorRequestId: request._id } });
  }
  return { expiredCount: stale.length };
}

const getDetails = async (token, userId) => {
  const guarantor = await GuarantorRepository.findByToken(token);
  if (!guarantor) throw new AppError("Invalid guarantor link.", 404);
  // Access-controlled invitation: only the intended guarantor can view it.
  if (userId && guarantor.guarantorUserId && guarantor.guarantorUserId.toString() !== userId.toString()) {
    throw new AppError("You are not authorized to view this guarantor request.", 403);
  }
  if (guarantor.status === "pending" && guarantor.tokenExpiresAt && new Date() > guarantor.tokenExpiresAt) {
    await expireStaleGuarantorRequests(guarantor.loanId?._id || guarantor.loanId);
    return { expired: true };
  }
  const [guarantorStats, borrowerSummary] = await Promise.all([
    getSummaryStats(userId),
    getBorrowerSummary(guarantor.applicantId, guarantor.loanId, guarantor.applicantId),
  ]);
  return { guarantor, guarantorStats, borrowerSummary };
};

const getPending = async (userId) => {
  await expireStaleGuarantorRequests();
  const [pendingRequests, guarantorStats] = await Promise.all([
    GuarantorRepository.findPendingForUser(userId),
    getSummaryStats(userId),
  ]);
  const enriched = await Promise.all(pendingRequests.map(async (item) => ({
    ...item,
    borrowerSummary: await getBorrowerSummary(item.applicantId, item.loanId, item.applicantId),
  })));
  return { pendingRequests: enriched, guarantorStats };
};

/**
 * Respond to Guarantor Request.
 * If rejected: Marks only this guarantor rejected. Keeps loan waiting_guarantor so borrower can replace them.
 */
const respondToRequest = async ({ userId, clientIp, body }) => {
  const {
    token,
    decision,
    address,
    occupation,
    employerName,
    idType,
    idNumber,
    idCardUrl,
    proofOfAddressUrl,
    signatureUrl,
    rejectionReason,
  } = body;

  if (!["accept", "reject"].includes(decision)) {
    throw new AppError("Invalid decision.", 400);
  }

  const guarantorRequest = await GuarantorRepository.findRawByToken(token);
  if (!guarantorRequest) {
    throw new AppError("Guarantor request not found.", 404);
  }

  if (!guarantorRequest.guarantorUserId || guarantorRequest.guarantorUserId.toString() !== userId.toString()) {
    throw new AppError("You are not authorized to respond to this guarantor request.", 403);
  }

  if (guarantorRequest.status !== "pending") {
    throw new AppError(`This request has already been ${guarantorRequest.status}.`, 400);
  }

  const loan = await GuarantorRepository.findLoan(guarantorRequest.loanId);
  if (!loan) throw new AppError("Loan not found.", 404);

  if (guarantorRequest.tokenExpiresAt && new Date() > guarantorRequest.tokenExpiresAt) {
    // Persist expiry on BOTH the standalone request and the embedded loan entry.
    // Previously only the standalone doc was marked, leaving the embedded entry
    // stuck in "pending" and permanently blocking loan replacement (P0-003).
    guarantorRequest.status = "expired";
    const expiredGuarantor = loan.guarantors?.find(
      (item) => item.verificationToken === guarantorRequest.verificationToken
    );
    if (expiredGuarantor && expiredGuarantor.status === "pending") {
      expiredGuarantor.status = "expired";
    }
    await GuarantorRepository.saveGuarantor(guarantorRequest);
    await GuarantorRepository.saveLoan(loan);
    await createNotification({ userId: loan.userId, type: "loan", title: "Guarantor Invitation Expired", message: `A guarantor invitation for ${loan.loanNumber || "your loan application"} has expired. Select a replacement while the application is awaiting guarantors.`, data: { loanId: loan._id, action: "replace_guarantor", guarantorRequestId: guarantorRequest._id } });
    throw new AppError("Guarantor request has expired.", 400);
  }

  if (loan.status !== "waiting_guarantor") {
    throw new AppError("This loan application is no longer awaiting guarantor responses.", 400);
  }

  const loanGuarantor = loan.guarantors?.find(
    (item) => item.verificationToken === guarantorRequest.verificationToken
  );
  if (!loanGuarantor) {
    throw new AppError("Guarantor record attached to this loan was not found.", 404);
  }

  const session = await startSafeSession();
  let allGuarantorsAccepted = false;

  try {
    await session.withTransaction(async () => {
      const now = new Date();

      if (decision === "accept") {
        guarantorRequest.status = "accepted";
        guarantorRequest.acceptedAt = now;
        guarantorRequest.ipAddress = clientIp;
        guarantorRequest.address = address || null;
        guarantorRequest.occupation = occupation || null;
        guarantorRequest.employerName = employerName || null;
        guarantorRequest.idType = idType || null;
        guarantorRequest.idNumber = idNumber || null;
        guarantorRequest.idCardUrl = idCardUrl || null;
        guarantorRequest.proofOfAddressUrl = proofOfAddressUrl || null;
        guarantorRequest.signatureUrl = signatureUrl || null;

        loanGuarantor.status = "accepted";
        loanGuarantor.acceptedAt = now;
        loanGuarantor.remainingGuaranteedBalance = loan.remainingBalance || loan.totalRepayable;

        // Check active, non-replaced guarantors
        const activeGuarantors = loan.guarantors.filter((g) => !g.isReplaced);
        allGuarantorsAccepted =
          activeGuarantors.length === 4 &&
          activeGuarantors.every((item) => item.status === "accepted");

        loan.status = allGuarantorsAccepted ? "pending_review" : "waiting_guarantor";
      } else {
        guarantorRequest.status = "rejected";
        guarantorRequest.rejectedAt = now;
        guarantorRequest.rejectionReason = rejectionReason || "Guarantor declined";
        guarantorRequest.ipAddress = clientIp;

        loanGuarantor.status = "rejected";
        loanGuarantor.rejectedAt = now;
        loanGuarantor.rejectionReason = rejectionReason || "Guarantor declined";
        loanGuarantor.remainingGuaranteedBalance = 0;

        // Loan remains alive in waiting_guarantor state
        loan.status = "waiting_guarantor";
      }

      await GuarantorRepository.saveLoan(loan, session);
      await GuarantorRepository.saveGuarantor(guarantorRequest, session);
    });
  } finally {
    await session.endSession();
  }

  // Notifications
  if (decision === "accept") {
    await createNotification({
      userId: guarantorRequest.guarantorUserId,
      type: "guarantor",
      title: "Guarantee Accepted",
      message: `You have accepted the guarantee request for loan ${loan.loanNumber}. Your guarantee will become active only if the loan is approved by admin.`,
      data: {
        loanId: loan._id,
        loanNumber: loan.loanNumber,
        status: "accepted",
      },
    });

    await createNotification({
      userId: loan.userId,
      type: "loan",
      title: "Guarantor Accepted",
      message: `${guarantorRequest.guarantorName} has accepted your loan guarantee request.`,
      data: {
        loanId: loan._id,
        loanNumber: loan.loanNumber,
        guarantorStatus: "accepted",
        loanStatus: loan.status,
      },
    });

    if (allGuarantorsAccepted) {
      await createNotification({
        userId: loan.userId,
        type: "loan",
        title: "All Guarantors Accepted",
        message: "All four guarantors have accepted your loan application. It has been forwarded for admin review.",
        data: {
          loanId: loan._id,
          loanNumber: loan.loanNumber,
          status: "pending_review",
        },
      });
    }

    return {
      message: allGuarantorsAccepted
        ? "Guarantee accepted. All four guarantors have accepted the loan. It is now awaiting admin review."
        : "Guarantee accepted successfully. Waiting for remaining guarantors.",
      guarantorRequest,
      loan: {
        id: loan._id,
        loanNumber: loan.loanNumber,
        status: loan.status,
        allGuarantorsAccepted,
      },
    };
  } else {
    // REJECTION: Notify borrower to replace this specific guarantor
    await createNotification({
      userId: loan.userId,
      type: "loan",
      title: "Guarantor Request Declined",
      message: `${guarantorRequest.guarantorName} declined your guarantor request. Please select an eligible replacement guarantor to proceed.`,
      data: {
        loanId: loan._id,
        loanNumber: loan.loanNumber,
        rejectedGuarantorId: guarantorRequest._id,
        rejectedGuarantorName: guarantorRequest.guarantorName,
        action: "replace_guarantor",
      },
    });

    return {
      message: "Guarantee rejected. The borrower has been notified to select a replacement guarantor.",
      guarantorRequest,
      loan: {
        id: loan._id,
        loanNumber: loan.loanNumber,
        status: loan.status,
      },
    };
  }
};

const GuarantorService = {
  search,
  getByLoan,
  getSummaryStats,
  getDetails,
  getPending,
  expireStaleGuarantorRequests,
  respondToRequest,
};

module.exports = { GuarantorService };
