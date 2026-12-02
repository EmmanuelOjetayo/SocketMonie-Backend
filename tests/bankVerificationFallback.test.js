const test = require("node:test");
const assert = require("node:assert/strict");

const flutterwavePath = require.resolve("../Utilis/Flutterwave");
const paymentServicePath = require.resolve("../Services/PaymentService");
const userServicePath = require.resolve("../Services/UserService");
const { UserRepository } = require("../Repositories/UserRepository");

function loadPaymentServiceWith(verifyAccount) {
  const flw = require(flutterwavePath);
  const original = flw.verifyAccount;
  flw.verifyAccount = verifyAccount;
  delete require.cache[paymentServicePath];
  const { PaymentService } = require(paymentServicePath);
  return { PaymentService, restore: () => { flw.verifyAccount = original; delete require.cache[paymentServicePath]; } };
}

test("5xx Flutterwave failure returns manual_required, never invalid account", async () => {
  const { PaymentService, restore } = loadPaymentServiceWith(async () => { const e = new Error("Service Unavailable"); e.response = { status: 503, data: { message: "Service Unavailable" } }; throw e; });
  try {
    const result = await PaymentService.verifyBankAccount("0123456789", "058");
    assert.equal(result.status, "success");
    assert.equal(result.verification_status, "manual_required");
    assert.equal(result.data, null);
    assert.equal(result.accountNumber, "0123456789");
    assert.equal(result.bankCode, "058");
  } finally { restore(); }
});

test("network timeout returns manual_required", async () => {
  const { PaymentService, restore } = loadPaymentServiceWith(async () => { const e = new Error("timeout of 30000ms exceeded"); e.code = "ECONNABORTED"; throw e; });
  try { const result = await PaymentService.verifyBankAccount("0123456789", "058"); assert.equal(result.verification_status, "manual_required"); } finally { restore(); }
});

test("genuine 4xx invalid account stays an error", async () => {
  const { PaymentService, restore } = loadPaymentServiceWith(async () => { const e = new Error("Invalid account number"); e.response = { status: 400, data: { message: "Invalid account number" } }; throw e; });
  try { await assert.rejects(() => PaymentService.verifyBankAccount("0123456789", "058"), (err) => err.statusCode === 400 && /invalid account/i.test(err.message)); } finally { restore(); }
});

test("provider credential 401/403 remains a configuration error, not manual fallback", async () => {
  const { PaymentService, restore } = loadPaymentServiceWith(async () => { const e = new Error("Invalid API key"); e.response = { status: 401, data: { message: "Invalid API key" } }; throw e; });
  try { await assert.rejects(() => PaymentService.verifyBankAccount("0123456789", "058"), (err) => err.statusCode === 401); } finally { restore(); }
});

test("successful Flutterwave verification keeps resolved name", async () => {
  const { PaymentService, restore } = loadPaymentServiceWith(async () => ({ data: { account_name: "JANE DOE", account_number: "0123456789", bank_code: "058" } }));
  try { const result = await PaymentService.verifyBankAccount("0123456789", "058"); assert.equal(result.accountName, "JANE DOE"); assert.equal(result.verification_status, undefined); } finally { restore(); }
});

test("manual account name is saved as unverified/manual source", async () => {
  const original = UserRepository.UpdateDetails;
  let saved = null;
  UserRepository.UpdateDetails = async (id, update) => { saved = update; return { _id: id, ...update }; };
  delete require.cache[userServicePath];
  const { UserService } = require(userServicePath);
  try {
    const res = await UserService.BankDetailService({ bankName: "GTBank", bankCode: "058", accountNumber: "0123456789", accountName: "  Jane   Doe  ", verificationStatus: "manual", verificationSource: "manual" }, "user-1");
    assert.equal(res.bankDetails.verified, false);
    assert.equal(res.bankDetails.verificationStatus, "manual");
    assert.equal(res.bankDetails.verification_status, "manual");
    assert.equal(res.bankDetails.verificationSource, "manual");
    assert.equal(res.bankDetails.accountName, "Jane Doe");
    assert.equal(res.bankDetails.accountNumber, "0123456789");
    assert.equal(saved.bankDetails.account_name, "Jane Doe");
  } finally { UserRepository.UpdateDetails = original; delete require.cache[userServicePath]; }
});

test("manual name cannot be elevated to Flutterwave verified", async () => {
  const original = UserRepository.UpdateDetails;
  let saved = null;
  UserRepository.UpdateDetails = async (id, update) => { saved = update; return { _id: id, ...update }; };
  delete require.cache[userServicePath];
  const { UserService } = require(userServicePath);
  try {
    await UserService.BankDetailService({ bankName: "GTBank", bankCode: "058", accountNumber: "0123456789", accountName: "Jane Doe", verificationStatus: "manual", verificationSource: "manual" }, "user-1");
    assert.equal(saved.bankDetails.verified, false);
    assert.equal(saved.bankDetails.verificationSource, "manual");
  } finally { UserRepository.UpdateDetails = original; delete require.cache[userServicePath]; }
});

test("invalid manual account name is rejected", async () => {
  const original = UserRepository.UpdateDetails;
  UserRepository.UpdateDetails = async () => { throw new Error("should not save"); };
  delete require.cache[userServicePath];
  const { UserService } = require(userServicePath);
  try { await assert.rejects(() => UserService.BankDetailService({ bankName: "GTBank", bankCode: "058", accountNumber: "0123456789", accountName: "<script>x</script>", verificationStatus: "manual", verificationSource: "manual" }, "user-1"), (err) => err.statusCode === 400); } finally { UserRepository.UpdateDetails = original; delete require.cache[userServicePath]; }
});