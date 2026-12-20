const mongoose = require("mongoose");
const { blockDeletion } = require("../Utilis/recordGuards");

const savingsSchema = blockDeletion(new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Users",
      required: true,
      index: true,
    },
    amount: {
      type: Number,
      required: [true, "Amount is required"],
      min: [100, "Minimum savings amount is 100"],
    },
    type: {
      type: String,
      enum: ["deposit", "withdrawal", "loan_repayment"],
      default: "deposit",
    },
    // Distinguishes deposit sub-types (e.g. minutes checkout, savings deposit).
    category: {
      type: String,
      default: null,
    },
    method: {
      type: String,
      enum: ["bank_transfer", "card", "wallet", "flutterwave", "paystack", "flutterwave_payout", "Bank Transfer", "Card", "Wallet"],
      default: "Bank Transfer",
    },
    status: {
      type: String,
      enum: ["completed", "pending", "failed", "pending_approval", "approved", "rejected"],
      default: "pending",
    },
    monthlyTarget: {
      type: Number,
      default: 5000,
    },
    fee: { type: Number, default: 0 },
    penaltyFee: { type: Number, default: 0 }, // Track 10% early withdrawal penalty separately
    lockPeriodDays: { type: Number, default: 30 }, // Default 30-day lock period
    maturityDate: { type: Date, default: null },
    isLocked: { type: Boolean, default: true },
    
    // Partial unique index: only documents that actually carry a string
    // value are indexed, so multiple records with no reference may coexist.
    // (sparse alone does not exclude explicit null values.)
    reference: { type: String, default: null, unique: true, partialFilterExpression: { reference: { $type: "string" } } },
    // Provider transaction reference (Flutterwave — field name kept
    // for backward compatibility with existing records/queries).
    flutterwaveRef: { type: String, default: null },
    // Provider transaction id used as the hard duplicate-processing guard for
    // loan repayments. unique+sparse means two documents can never share a
    // real transactionId, even under a race condition — this backs up the
    // application-level "already processed?" checks with a DB-level constraint.
    // Partial unique index (see `reference` above): only real transaction ids
    // are indexed, so multiple records awaiting settlement may coexist.
    transactionId: { type: String, default: null, unique: true, partialFilterExpression: { transactionId: { $type: "string" } } },

    // For withdrawal requests
    bankDetails: {
      bankCode: { type: String, default: null },
      bankName: { type: String, default: null },
      accountNumber: { type: String, default: null },
      accountName: { type: String, default: null },
    },
    // For loan repayments
    loanId: { type: mongoose.Schema.Types.ObjectId, ref: "Loans", default: null },

    rejectionReason: { type: String, default: null },
    approvedAt: { type: Date, default: null },
    rejectedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    totalDeducted: { type: Number, default: null },
    payoutFailedAt: { type: Date, default: null },
    // Separate historical display date for transaction-history views.
    // Must not replace createdAt/paidAt audit timestamps on financial records.
    historyDisplayAt: { type: Date, default: null },
    historyDisplayMigration: { type: String, default: null },
  },
  { timestamps: true }
));

const Savings = mongoose.model("Savings", savingsSchema);
module.exports = Savings;