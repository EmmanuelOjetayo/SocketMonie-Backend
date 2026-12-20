const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-session-revocation-secret";

const Users = require("../Models/UserModel");
const genJWT = require("../Utilis/genJWT");
const { AuthRepository } = require("../Repositories/AuthRepository");

const originalFindById = Users.findById;
const originalFindOneAndUpdate = Users.findOneAndUpdate;
const originalBumpTokenVersion = AuthRepository.bumpTokenVersion;

test.afterEach(() => {
  Users.findById = originalFindById;
  Users.findOneAndUpdate = originalFindOneAndUpdate;
  AuthRepository.bumpTokenVersion = originalBumpTokenVersion;
});

const makeRes = () => ({
  statusCode: null,
  body: null,
  cookiesCleared: [],
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
  clearCookie(name, options) {
    this.cookiesCleared.push({ name, options });
    return this;
  },
});

test("genJWT embeds the token version claim", () => {
  const token = genJWT("user-1", 7);
  const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] });
  assert.equal(decoded.id, "user-1");
  assert.equal(decoded.v, 7);
});

test("routeProtect accepts a token with the current token version", async () => {
  const routeProtect = require("../Middleware/AuthMiddleware");
  const token = genJWT("user-1", 2);
  Users.findById = () => ({
    select: async () => ({ _id: "user-1", tokenVersion: 2, status: "completed" }),
  });
  const req = { cookies: { socketmoni_token: token }, headers: {} };
  const res = makeRes();
  let nextCalled = false;

  await routeProtect(req, res, () => { nextCalled = true; });

  assert.equal(nextCalled, true);
  assert.equal(req.user.tokenVersion, 2);
});

test("routeProtect rejects a stale token version", async () => {
  const routeProtect = require("../Middleware/AuthMiddleware");
  const token = genJWT("user-1", 1);
  Users.findById = () => ({
    select: async () => ({ _id: "user-1", tokenVersion: 2, status: "completed" }),
  });
  const req = { cookies: { socketmoni_token: token }, headers: {} };
  const res = makeRes();
  let nextCalled = false;

  await routeProtect(req, res, () => { nextCalled = true; });

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 401);
  assert.match(res.body.message, /revoked/i);
});

test("legacy tokens without a version claim remain accepted", async () => {
  const routeProtect = require("../Middleware/AuthMiddleware");
  const token = jwt.sign({ id: "user-1" }, process.env.JWT_SECRET, { expiresIn: "1h" });
  Users.findById = () => ({
    select: async () => ({ _id: "user-1", tokenVersion: 2, status: "completed" }),
  });
  const req = { cookies: { socketmoni_token: token }, headers: {} };
  const res = makeRes();
  let nextCalled = false;

  await routeProtect(req, res, () => { nextCalled = true; });

  assert.equal(nextCalled, true);
});

test("password reset increments tokenVersion and clears OTP state", async () => {
  let capturedUpdate = null;
  Users.findOneAndUpdate = async (filter, update) => {
    capturedUpdate = update;
    return { _id: "user-1" };
  };

  await AuthRepository.resetPassword("user@example.com", "otp-hash", "new-password-hash");

  assert.equal(capturedUpdate.$inc.tokenVersion, 1);
  assert.equal(capturedUpdate.$set.password, "new-password-hash");
  assert.equal(capturedUpdate.$set.resetPasswordOTP, null);
  assert.equal(capturedUpdate.$set.resetPasswordAttempts, 0);
});

test("logout bumps tokenVersion for the authenticated session", async () => {
  let bumpedUserId = null;
  AuthRepository.bumpTokenVersion = async (userId) => {
    bumpedUserId = userId;
    return { _id: userId };
  };
  delete require.cache[require.resolve("../Controllers/AuthController")];
  const { Logout } = require("../Controllers/AuthController");
  const token = genJWT("user-1", 0);
  const req = { cookies: { socketmoni_token: token }, headers: {} };
  const res = makeRes();
  let nextCalled = false;

  await Logout(req, res, () => { nextCalled = true; });

  assert.equal(bumpedUserId, "user-1");
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 200);
  assert.equal(res.cookiesCleared.length, 1);
});
