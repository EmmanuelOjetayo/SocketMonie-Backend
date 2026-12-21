const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");

const read = (path) => readFileSync(path, "utf8");

test("member object routes scope lookups by authenticated user", () => {
  const loanService = read("Services/LoanService.js");
  const paymentService = read("Services/PaymentService.js");
  const transactionService = read("Services/TransactionService.js");
  const notificationController = read("Controllers/NotificationController.js");
  const recoveryRepository = read("Repositories/RecoveryRepository.js");

  assert.match(loanService, /loan\.userId\.toString\(\) !== userId\.toString\(\)/);
  assert.match(paymentService, /reference,\s*userId/);
  assert.match(transactionService, /_id:\s*oid,\s*userId/);
  assert.match(notificationController, /userId:\s*req\.user\._id/);
  assert.match(recoveryRepository, /guarantorUserId/);
});

test("admin and finance routes are gated by role middleware", () => {
  const adminRoutes = read("Routes/AdminRoutes.js");
  const financeRoutes = read("Routes/FinanceRoutes.js");

  assert.match(adminRoutes, /router\.use\(requireRole\("super_admin"\)\)/);
  assert.match(financeRoutes, /authorize\("finance_manager"\)/);
});

test("guarantor response verifies token ownership before acting", () => {
  const guarantorService = read("Services/GuarantorService.js");
  assert.match(guarantorService, /guarantorUserId\.toString\(\) !== userId\.toString\(\)/);
});
