const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");

const { logPaymentVerification, maskReference } = require("../Utilis/paymentLogger");

test("payment logger redacts transaction references and emits structured JSON", () => {
  assert.equal(maskReference("DEP_123456789"), "DEP_...6789");
  assert.equal(maskReference(""), null);

  const lines = [];
  const originalLog = console.log;
  console.log = (line) => lines.push(line);
  try {
    logPaymentVerification({
      outcome: "signature_verified",
      reference: "DEP_123456789",
      event: "charge.completed",
      reason: "ok",
    });
  } finally {
    console.log = originalLog;
  }

  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.category, "payment_verification");
  assert.equal(entry.outcome, "signature_verified");
  assert.equal(entry.reference, "DEP_...6789");
  assert.ok(entry.at);
});

test("server enforces request body limits", () => {
  const source = readFileSync("Server/app.js", "utf8");
  assert.match(source, /REQUEST_BODY_LIMIT/);
  assert.match(source, /express\.json\(\{[\s\S]*?limit: REQUEST_BODY_LIMIT/);
  assert.match(source, /express\.urlencoded\(\{[\s\S]*?limit: REQUEST_BODY_LIMIT/);
});

test("server applies explicit CSP and security headers", () => {
  const source = readFileSync("Server/app.js", "utf8");
  assert.match(source, /helmet\(\{/);
  assert.match(source, /contentSecurityPolicy/);
  assert.match(source, /frameAncestors: \["'none'"\]/);
  assert.match(source, /objectSrc: \["'none'"\]/);
});

test("webhook processing logs verification outcomes", () => {
  const serviceSource = readFileSync("Services/PaymentService.js", "utf8");
  const controllerSource = readFileSync("Controllers/PaymentController.js", "utf8");
  assert.match(serviceSource, /logPaymentVerification\(\{\s*outcome: "invalid_signature"/);
  assert.match(serviceSource, /logPaymentVerification\(\{\s*outcome: "signature_verified"/);
  assert.match(controllerSource, /logPaymentVerification\(\{/);
});
