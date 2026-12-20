const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const {
  blockDeletion,
  blockMutation,
  APPEND_ONLY_DELETE_METHODS,
  APPEND_ONLY_UPDATE_METHODS,
} = require("../Utilis/recordGuards");

const makeModel = (name, mutation = false) => {
  const schema = new mongoose.Schema({ label: String });
  if (mutation) blockMutation(schema, "Test audit");
  else blockDeletion(schema, "Test financial");
  return { schema, Model: mongoose.model(name, schema) };
};

test("financial deletion guard blocks every delete path", async () => {
  const { Model } = makeModel("GuardFinancialDelete");

  const available = APPEND_ONLY_DELETE_METHODS.filter((method) => typeof Model[method] === "function");
  assert.ok(available.length > 0);
  for (const method of available) {
    await assert.rejects(
      () => Model[method]({}).exec(),
      (error) => error.name === "ImmutableRecordError" && /deletion is not permitted/i.test(error.message)
    );
  }
});

test("audit mutation guard blocks query updates and document modification after creation", async () => {
  const { schema, Model } = makeModel("GuardAuditMutation", true);
  const doc = new Model({ label: "created" });

  // New documents are allowed through the save hook (no mutation guard on create).
  await schema.s.hooks.execPre("save", doc, []);

  doc.isNew = false;
  await assert.rejects(
    () => schema.s.hooks.execPre("save", doc, []),
    (error) => error.name === "ImmutableRecordError" && /modification is not permitted/i.test(error.message)
  );

  const availableUpdates = APPEND_ONLY_UPDATE_METHODS.filter((method) => typeof Model[method] === "function");
  assert.ok(availableUpdates.length > 0);
  for (const method of availableUpdates) {
    await assert.rejects(
      () => Model[method]({}, { $set: { label: "changed" } }).exec(),
      (error) => error.name === "ImmutableRecordError" && /modification is not permitted/i.test(error.message)
    );
  }
});

test("production audit and financial models register the immutability hooks", async () => {
  const AuditLog = require("../Models/AuditLogModel");
  const Savings = require("../Models/SavingsModel");
  const FinancialLedger = require("../Models/FinancialLedgerModel");

  for (const method of APPEND_ONLY_DELETE_METHODS) {
    assert.ok(AuditLog.schema.s.hooks._pres.has(method), `AuditLog missing ${method} guard`);
    assert.ok(Savings.schema.s.hooks._pres.has(method), `Savings missing ${method} guard`);
    assert.ok(FinancialLedger.schema.s.hooks._pres.has(method), `FinancialLedger missing ${method} guard`);
  }
  for (const method of APPEND_ONLY_UPDATE_METHODS) {
    assert.ok(AuditLog.schema.s.hooks._pres.has(method), `AuditLog missing ${method} guard`);
  }
});
