const mongoose = require("mongoose");

const ExpenseSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    amount: { type: Number, required: true, min: [0.01, "Amount must be greater than 0"] },
    category: { type: String, required: true, trim: true, lowercase: true }, // custom categories allowed
    description: { type: String, default: "", trim: true },
    paymentMethod: { type: String, default: "bank_transfer", trim: true },
    reference: { type: String, unique: true, required: true, index: true, trim: true },
    receipt: { type: String, default: "", trim: true },
    supportingReference: { type: String, default: "", trim: true },
    expenseDate: { type: Date, default: Date.now },
    financialYear: { type: String, default: "", index: true },
    status: { type: String, enum: ["active", "reversed", "voided"], default: "active", index: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "Users", required: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Users", default: null },
    reversedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Users", default: null },
    reversalReason: { type: String, default: null },
    reversalAt: { type: Date, default: null },
    reversedAt: { type: Date, default: null },
    // retained for backward compatibility with existing records
    reversedAtLegacy: { type: Date, default: null },
    // modification history snapshots (not a full audit replacement; AuditLogs used too)
    history: [
      {
        action: String,
        at: { type: Date, default: Date.now },
        by: { type: mongoose.Schema.Types.ObjectId, ref: "Users" },
        snapshot: mongoose.Schema.Types.Mixed,
      },
    ],
  },
  { timestamps: true }
);

module.exports = mongoose.model("Expenses", ExpenseSchema);