/* Read-only guarantor/loan live-database audit. No mutations, no PII output. */
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const mongoose = require("mongoose");

async function main() {
  const uri = process.env.MONGO_URL || process.env.MONGODB_URI || process.env.MONGO_URI || "";
  if (!uri) throw new Error("MONGO_URL is not set");
  const { configureMongoDns } = require("../Utilis/mongoAtlas");
  if (typeof configureMongoDns === "function") configureMongoDns();
  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  const Loan = db.collection("loans");
  const Guarantor = db.collection("guarantors");
  const Users = db.collection("users");
  const Notification = db.collection("notifications");
  const counts = {};
  for (const name of ["users", "loans", "guarantors", "savings", "savingstransactions", "scorehistories", "notifications", "auditlogs", "recoveryobligations", "recoverypayments"]) {
    try { counts[name] = await db.collection(name).countDocuments(); } catch { counts[name] = -1; }
  }

  const loans = await Loan.find({}, { projection: { _id: 1, userId: 1, status: 1, guarantors: 1 } }).toArray();
  const guarantors = await Guarantor.find({}, { projection: { _id: 1, loanId: 1, applicantId: 1, guarantorUserId: 1, status: 1, verificationToken: 1, tokenExpiresAt: 1, isReplaced: 1 } }).toArray();
  const userIds = new Set((await Users.find({}, { projection: { _id: 1 } }).toArray()).map((u) => String(u._id)));
  const loanIds = new Set(loans.map((l) => String(l._id)));
  const now = new Date();

  const orphanedGuarantorLoanRefs = guarantors.filter((g) => !loanIds.has(String(g.loanId))).length;
  const orphanedApplicantRefs = guarantors.filter((g) => !userIds.has(String(g.applicantId))).length;
  const orphanedGuarantorUserRefs = guarantors.filter((g) => !g.guarantorUserId || !userIds.has(String(g.guarantorUserId))).length;
  const orphanedLoanBorrowerRefs = loans.filter((l) => !userIds.has(String(l.userId))).length;

  const tokenCounts = {};
  for (const g of guarantors) { if (g.verificationToken) tokenCounts[g.verificationToken] = (tokenCounts[g.verificationToken] || 0) + 1; }
  const duplicateVerificationTokens = Object.values(tokenCounts).filter((n) => n > 1).length;

  const invitationKeyCounts = {};
  for (const g of guarantors.filter((x) => !x.isReplaced)) { const k = `${g.loanId}|${g.guarantorUserId}`; invitationKeyCounts[k] = (invitationKeyCounts[k] || 0) + 1; }
  const duplicateActiveInvitations = Object.values(invitationKeyCounts).filter((n) => n > 1).length;

  const statusCounts = (arr, key = "status") => arr.reduce((m, x) => { const k = x[key] || "unknown"; m[k] = (m[k] || 0) + 1; return m; }, {});
  const loanStatusCounts = statusCounts(loans);
  const guarantorStatusCounts = statusCounts(guarantors);
  const expiredPending = guarantors.filter((g) => g.status === "pending" && g.tokenExpiresAt && new Date(g.tokenExpiresAt).getTime() < now.getTime()).length;
  const pendingWithoutExpiry = guarantors.filter((g) => g.status === "pending" && !g.tokenExpiresAt).length;
  const withdrawnLoans = loans.filter((l) => l.status === "withdrawn").length;
  const pendingGuarantorsOnWithdrawnLoans = guarantors.filter((g) => g.status === "pending" && loans.some((l) => String(l._id) === String(g.loanId) && l.status === "withdrawn")).length;
  const withdrawnButCountedActive = loans.filter((l) => l.status === "withdrawn").length && guarantors.filter((g) => g.status === "pending" && loans.some((l) => String(l._id) === String(g.loanId) && l.status === "withdrawn")).length;

  const indexes = {};
  for (const name of ["loans", "guarantors", "savings", "savingstransactions", "scorehistories", "notifications"]) { try { indexes[name] = (await db.collection(name).indexes()).length; } catch { indexes[name] = 0; } }

  console.log(JSON.stringify({
    readOnly: true, connected: true, nodeEnv: process.env.NODE_ENV || "", databaseName: db.databaseName, protocol: (() => { try { return new URL(uri).protocol.replace(":", ""); } catch { return "unknown"; } })(), hostMasked: "***",
    counts, loanStatusCounts, guarantorStatusCounts, withdrawnLoans, pendingGuarantorsOnWithdrawnLoans, withdrawnButCountedActive,
    orphanedGuarantorLoanRefs, orphanedApplicantRefs, orphanedGuarantorUserRefs, orphanedLoanBorrowerRefs, duplicateVerificationTokens, duplicateActiveInvitations, expiredPending, pendingWithoutExpiry,
    notificationsForGuarantors: await Notification.countDocuments({ type: "guarantor" }), indexes,
    note: "Sanitized counts only; no member PII, financial amounts, tokens, secrets, or raw records emitted."
  }, null, 2));
  await mongoose.connection.close();
}
main().catch((e) => { console.error("READ_ONLY_AUDIT_FAILED", e.message); process.exit(1); });