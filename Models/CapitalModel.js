const mongoose = require("mongoose");

const CapitalSchema = new mongoose.Schema(
  {
    source: { type: String, required: true, trim: true },
    capitalType: { type: String, default: "capital_injection" }, // annual_opening|capital_injection|capital_withdrawal|revenue|expense|expense_reversal|asset|other
    description: { type: String, default: "", trim: true },
    notes: { type: String, default: "", trim: true },
    amount: { type: Number, required: true },
    referenceId: { type: mongoose.Schema.Types.ObjectId, default: null },
    referenceType: { type: String, default: "" },
    reference: { type: String, default: "", index: true },
    adminId: { type: mongoose.Schema.Types.ObjectId, ref: "Users", required: true },
    financialYear: { type: String, default: "", index: true },
    transactionDate: { type: Date, default: Date.now },
    dateOfEntry: { type: Date, default: Date.now },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Users", default: null },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Capital", CapitalSchema);