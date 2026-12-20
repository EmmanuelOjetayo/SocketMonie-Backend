const mongoose = require("mongoose");
const { blockMutation } = require("../Utilis/recordGuards");

// Audit events are append-only: no admin or application path may edit or
// delete an entry after it has been recorded.
const AuditLogSchema = blockMutation(new mongoose.Schema(
  {
    actorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Users",
      required: true,
      index: true,
    },
    actorEmail: {
      type: String,
      default: null,
    },
    actorRole: {
      type: String,
      default: "member",
    },
    action: {
      type: String,
      required: true,
      index: true,
    },
    targetType: {
      type: String,
      default: "system", // e.g., "loan", "user", "savings", "tier", "system", "guarantor"
    },
    targetId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    ipAddress: {
      type: String,
      default: null,
    },
    userAgent: {
      type: String,
      default: null,
    },
  },
  { timestamps: true }
));

module.exports = mongoose.model("AuditLogs", AuditLogSchema);