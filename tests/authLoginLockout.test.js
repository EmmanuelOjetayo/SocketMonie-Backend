const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcrypt");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-login-lockout-secret";
process.env.AUTH_LOGIN_MAX_ATTEMPTS = "3";
process.env.AUTH_LOGIN_LOCK_MS = "60000";

const { AuthRepository } = require("../Repositories/AuthRepository");

const loadAuthService = () => {
  delete require.cache[require.resolve("../Services/AuthService")];
  return require("../Services/AuthService").AuthService;
};

const CORRECT_PASSWORD = "CorrectPass123!";
const PASSWORD_HASH = bcrypt.hashSync(CORRECT_PASSWORD, 10);
const EMAIL = "login-lockout@example.com";
const originalFindByEntity = AuthRepository.findByEntity;

let saveCount = 0;

const makeUser = () => {
  saveCount = 0;
  return {
    _id: "user-login-lockout",
    email: EMAIL,
    password: PASSWORD_HASH,
    isVerified: true,
    status: "completed",
    termsAccepted: true,
    privacyAccepted: true,
    loginAttempts: 0,
    loginLockUntil: null,
    save: async function save() {
      saveCount += 1;
      return this;
    },
    toObject() {
      return {
        _id: this._id,
        email: this.email,
        isVerified: this.isVerified,
        status: this.status,
        termsAccepted: this.termsAccepted,
        privacyAccepted: this.privacyAccepted,
        loginAttempts: this.loginAttempts,
        loginLockUntil: this.loginLockUntil,
      };
    },
  };
};

const useUser = (user) => {
  AuthRepository.findByEntity = async () => user;
  return loadAuthService();
};

test.afterEach(() => {
  AuthRepository.findByEntity = originalFindByEntity;
});

test("failed logins increment per-account counters without locking before the threshold", async () => {
  const user = makeUser();
  const AuthService = useUser(user);

  await assert.rejects(
    () => AuthService.LoginService({ email: EMAIL, password: "wrong-one" }),
    /Invalid email or password/i
  );
  assert.equal(user.loginAttempts, 1);
  assert.equal(user.loginLockUntil, null);

  await assert.rejects(
    () => AuthService.LoginService({ email: EMAIL, password: "wrong-two" }),
    /Invalid email or password/i
  );
  assert.equal(user.loginAttempts, 2);
  assert.equal(user.loginLockUntil, null);
});

test("login is locked after the configured number of failed attempts", async () => {
  const user = makeUser();
  const AuthService = useUser(user);

  for (const wrong of ["wrong-one", "wrong-two"]) {
    await assert.rejects(
      () => AuthService.LoginService({ email: EMAIL, password: wrong }),
      /Invalid email or password/i
    );
  }

  await assert.rejects(
    () => AuthService.LoginService({ email: EMAIL, password: "wrong-three" }),
    /Too many invalid login attempts/i
  );

  assert.equal(user.loginAttempts, 3);
  assert.ok(user.loginLockUntil instanceof Date);
  assert.ok(user.loginLockUntil.getTime() > Date.now());
});

test("a locked account rejects even the correct password until the lock expires", async () => {
  const user = makeUser();
  user.loginAttempts = 3;
  user.loginLockUntil = new Date(Date.now() + 60_000);
  const AuthService = useUser(user);

  await assert.rejects(
    () => AuthService.LoginService({ email: EMAIL, password: CORRECT_PASSWORD }),
    /Too many invalid login attempts/i
  );
  assert.equal(saveCount, 0);
});

test("successful login after lock expiry clears the counter and lock", async () => {
  const user = makeUser();
  user.loginAttempts = 3;
  user.loginLockUntil = new Date(Date.now() - 1_000);
  const AuthService = useUser(user);

  const result = await AuthService.LoginService({ email: EMAIL, password: CORRECT_PASSWORD });

  assert.ok(result.token);
  assert.equal(user.loginAttempts, 0);
  assert.equal(user.loginLockUntil, null);
  assert.ok(saveCount >= 1);
});

test("successful login clears partial failure state", async () => {
  const user = makeUser();
  user.loginAttempts = 2;
  const AuthService = useUser(user);

  const result = await AuthService.LoginService({ email: EMAIL, password: CORRECT_PASSWORD });

  assert.ok(result.token);
  assert.equal(user.loginAttempts, 0);
  assert.equal(user.loginLockUntil, null);
});

test("login response does not expose lockout counters or lock timestamps", async () => {
  const user = makeUser();
  user.loginAttempts = 1;
  const AuthService = useUser(user);

  const result = await AuthService.LoginService({ email: EMAIL, password: CORRECT_PASSWORD });

  assert.equal(Object.hasOwn(result.user, "loginAttempts"), false);
  assert.equal(Object.hasOwn(result.user, "loginLockUntil"), false);
  assert.equal(Object.hasOwn(result.user, "otpAttempts"), false);
  assert.equal(Object.hasOwn(result.user, "resetPasswordAttempts"), false);
});
