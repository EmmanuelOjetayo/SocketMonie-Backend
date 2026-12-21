const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-admin-mfa-secret";

const sendEmailPath = require.resolve("../Utilis/sendEmail");
const originalSendEmail = require(sendEmailPath);
const { AuthRepository } = require("../Repositories/AuthRepository");
const Users = require("../Models/UserModel");

const originalFindByEntity = AuthRepository.findByEntity;
const originalBumpTokenVersion = AuthRepository.bumpTokenVersion;
const originalFindById = Users.findById;

const CORRECT_PASSWORD = "AdminPass123!";
const PASSWORD_HASH = bcrypt.hashSync(CORRECT_PASSWORD, 10);
const EMAIL = "admin-mfa@example.com";

let sentEmails = [];
let bumpedUsers = [];
let AuthService;

const makeUser = (overrides = {}) => ({
  _id: "admin-user-1",
  fullName: "Admin User",
  email: EMAIL,
  password: PASSWORD_HASH,
  role: "super_admin",
  isVerified: true,
  status: "completed",
  termsAccepted: true,
  privacyAccepted: true,
  tokenVersion: 0,
  loginAttempts: 0,
  loginLockUntil: null,
  adminMfaOTP: null,
  adminMfaOTPExpiresAt: null,
  adminMfaAttempts: 0,
  adminMfaLockedUntil: null,
  save: async function save() { return this; },
  toObject() {
    return {
      _id: this._id,
      fullName: this.fullName,
      email: this.email,
      role: this.role,
      isVerified: this.isVerified,
      status: this.status,
      termsAccepted: this.termsAccepted,
      privacyAccepted: this.privacyAccepted,
      tokenVersion: this.tokenVersion,
      adminMfaOTP: this.adminMfaOTP,
      adminMfaAttempts: this.adminMfaAttempts,
      adminMfaLockedUntil: this.adminMfaLockedUntil,
    };
  },
  ...overrides,
});

const loadAuthService = (user) => {
  sentEmails = [];
  bumpedUsers = [];
  require.cache[sendEmailPath].exports = async (args) => {
    sentEmails.push(args);
    return { success: true, message: "sent" };
  };
  AuthRepository.findByEntity = async () => user;
  AuthRepository.bumpTokenVersion = async (userId) => {
    bumpedUsers.push(userId);
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    return user;
  };
  delete require.cache[require.resolve("../Services/AuthService")];
  AuthService = require("../Services/AuthService").AuthService;
  return AuthService;
};

const extractOtp = (html) => {
  const match = String(html || "").match(/letter-spacing:12px[^>]*>\s*(\d{6})\s*</);
  return match ? match[1] : null;
};

test.afterEach(() => {
  require.cache[sendEmailPath].exports = originalSendEmail;
  AuthRepository.findByEntity = originalFindByEntity;
  AuthRepository.bumpTokenVersion = originalBumpTokenVersion;
  Users.findById = originalFindById;
});

test("member login does not require admin MFA", async () => {
  const user = makeUser({ role: "member" });
  const service = loadAuthService(user);

  const result = await service.LoginService({ email: EMAIL, password: CORRECT_PASSWORD });

  assert.ok(result.token);
  assert.notEqual(result.mfaRequired, true);
  assert.equal(sentEmails.length, 0);
});

test("privileged login issues an MFA challenge and withholds the token", async () => {
  const user = makeUser();
  const service = loadAuthService(user);

  const result = await service.LoginService({ email: EMAIL, password: CORRECT_PASSWORD });

  assert.equal(result.mfaRequired, true);
  assert.equal(result.token, undefined);
  assert.equal(sentEmails.length, 1);
  assert.ok(user.adminMfaOTP);
  assert.ok(user.adminMfaOTPExpiresAt);
  assert.equal(bumpedUsers.length, 1);
});

test("correct MFA code clears the challenge and issues a token", async () => {
  const user = makeUser();
  const service = loadAuthService(user);
  await service.LoginService({ email: EMAIL, password: CORRECT_PASSWORD });
  const otp = extractOtp(sentEmails[0].html);
  assert.ok(otp);

  const result = await service.VerifyAdminMfaService({ email: EMAIL, otp });

  assert.ok(result.token);
  assert.equal(result.mfaVerified, true);
  assert.equal(user.adminMfaOTP, null);
  assert.equal(user.adminMfaOTPExpiresAt, null);
  assert.equal(user.adminMfaAttempts, 0);
  assert.equal(Object.hasOwn(result.user, "adminMfaOTP"), false);
});

test("incorrect MFA code increments attempts and does not issue a token", async () => {
  const user = makeUser();
  const service = loadAuthService(user);
  await service.LoginService({ email: EMAIL, password: CORRECT_PASSWORD });

  await assert.rejects(
    () => service.VerifyAdminMfaService({ email: EMAIL, otp: "000000" }),
    /Invalid sign-in verification code/i
  );
  assert.equal(user.adminMfaAttempts, 1);
  assert.equal(user.adminMfaOTPExpiresAt instanceof Date, true);
});

test("expired MFA code is rejected and cleared", async () => {
  const user = makeUser();
  const service = loadAuthService(user);
  await service.LoginService({ email: EMAIL, password: CORRECT_PASSWORD });
  user.adminMfaOTPExpiresAt = new Date(Date.now() - 1000);

  await assert.rejects(
    () => service.VerifyAdminMfaService({ email: EMAIL, otp: extractOtp(sentEmails[0].html) }),
    /expired/i
  );
  assert.equal(user.adminMfaOTP, null);
});

test("legacy privileged token without version claim is rejected", async () => {
  const routeProtect = require("../Middleware/AuthMiddleware");
  const token = jwt.sign({ id: "admin-user-1" }, process.env.JWT_SECRET, { expiresIn: "1h" });
  Users.findById = () => ({
    select: async () => ({ _id: "admin-user-1", role: "super_admin", tokenVersion: 0, status: "completed" }),
  });
  const req = { cookies: { socketmoni_token: token }, headers: {} };
  const res = {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  let nextCalled = false;

  await routeProtect(req, res, () => { nextCalled = true; });

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 401);
  assert.match(res.body.message, /verification/i);
});
