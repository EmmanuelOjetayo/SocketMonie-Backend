const test = require("node:test");
const assert = require("node:assert/strict");
const { toCents, fromCents, round2, sumMoney, safePercent } = require("../Utilis/money");

test("money sums in kobo avoid floating-point drift", () => { assert.equal(round2(0.1 + 0.2), 0.3); assert.equal(sumMoney([0.1, 0.2, 0.3]), 0.6); assert.equal(sumMoney(["0.01", 0.01, 0.01]), 0.03); });
test("money rounding and percent safe zero denominator", () => { assert.equal(toCents(19.999), 2000); assert.equal(fromCents(2000), 20); assert.equal(round2(1.005), 1.01); assert.equal(safePercent(50, 200), 25); assert.equal(safePercent(50, 0), 0); });
test("financial precision ignores invalid values", () => { assert.equal(sumMoney([null, undefined, "x", 10, 5]), 15); assert.equal(round2(NaN), 0); });