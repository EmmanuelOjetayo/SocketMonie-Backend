const axios = require("axios");

const FLW_SECRET_KEY = process.env.FLW_SECRET_KEY || process.env.FLWSECK || process.env.Flw_SECRET_KEY;
const FLW_PUBLIC_KEY = process.env.FLW_PUBLIC_KEY || process.env.FLWPUBK;
const FLW_BASE_URL = normalizeFlutterwaveBaseUrl(process.env.FLW_BASE_URL || "https://api.flutterwave.com/v3");
const FLW_SECRET_HASH = process.env.FLW_SECRET_HASH || process.env.FLW_WEBHOOK_SECRET || "";
// Split-payment subaccount id (RS_...). Server-owned: only ever written into
// the one-time checkout payload, never logged and never persisted.
const FLW_SUBACCOUNT_ID = process.env.FLW_SUBACCOUNT_ID || "";

/**
 * Normalize Flutterwave base URL. Accepts either host or host+/v3, strips
 * trailing slashes. Flutterwave API v3 is https://api.flutterwave.com/v3.
 */
function normalizeFlutterwaveBaseUrl(raw) {
  let s = String(raw || "https://api.flutterwave.com/v3").trim();
  if (!s) s = "https://api.flutterwave.com/v3";
  s = s.replace(/\/+$/, "");
  if (!/\/v3$/i.test(s)) {
    // If user accidentally set bare host, add /v3. If they set a custom path, leave it.
    try {
      const u = new URL(s);
      if (u.pathname === "" || u.pathname === "/") s = `${s}/v3`;
    } catch {
      if (!s.toLowerCase().endsWith("/v3")) s = `${s}/v3`;
    }
  }
  return s;
}

/**
 * Validates that the Flutterwave webhook secret hash is configured.
 * Throws an error if the secret hash is missing.
 */
const validateSecretHash = () => {
  if (!FLW_SECRET_HASH) {
    throw new Error("FLW_SECRET_HASH is not configured. Set FLW_SECRET_HASH or FLW_WEBHOOK_SECRET in your environment.");
  }
};

const client = axios.create({
  baseURL: FLW_BASE_URL,
  headers: {
    Authorization: `Bearer ${FLW_SECRET_KEY}`,
    "Content-Type": "application/json",
  },
  timeout: 20000,
});

function normalizeTransaction(raw = {}) {
  const txRef = raw.tx_ref || raw.txRef || raw.reference || null;
  return {
    status: "success",
    message: "Transaction fetched",
    data: {
      ...raw,
      id: raw.id,
      tx_ref: txRef,
      reference: txRef,
      flw_ref: raw.flw_ref || raw.flwRef || null,
      amount: Number(raw.amount ?? 0),
      charged_amount: Number(raw.charged_amount ?? raw.amount ?? 0),
      amount_settled: Number(raw.amount_settled ?? raw.amount ?? 0),
      currency: raw.currency || "NGN",
      status: raw.status,
      customer: raw.customer || {},
      meta: raw.meta || raw.metadata || {},
      metadata: raw.meta || raw.metadata || {},
      payment_type: raw.payment_type || raw.paymentType || null,
    },
  };
}

const flwError = (message, statusCode, flwResponse) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.flwResponse = flwResponse;
  return err;
};

const verifyTransactionById = async (transactionId) => {
  try {
    const response = await client.get(`/transactions/${encodeURIComponent(String(transactionId))}/verify`);
    const body = response.data;
    if (!body || body.status !== "success" || !body.data) {
      throw flwError(body?.message || "Flutterwave verification failed.", 400, body);
    }
    return normalizeTransaction(body.data);
  } catch (err) {
    if (err.statusCode) throw err;
    const flwMsg = err.response?.data?.message || err.message;
    throw flwError(flwMsg || "Flutterwave verification failed.", err.response?.status || 500, err.response?.data);
  }
};

const verifyTransactionByReference = async (txRef) => {
  try {
    const response = await client.get("/transactions/verify_by_reference", {
      params: { tx_ref: txRef },
    });
    const body = response.data;
    if (!body || body.status !== "success" || !body.data) {
      throw flwError(body?.message || "Flutterwave reference lookup failed.", 400, body);
    }
    const list = Array.isArray(body.data) ? body.data : [body.data];
    if (!list.length) throw flwError("Transaction not found for reference.", 404, body);
    list.sort((a, b) => Number(b.id || 0) - Number(a.id || 0));
    return normalizeTransaction(list[0]);
  } catch (err) {
    if (err.statusCode) throw err;
    const flwMsg = err.response?.data?.message || err.message;
    throw flwError(flwMsg || "Flutterwave reference lookup failed.", err.response?.status || 500, err.response?.data);
  }
};
const verifyPayment = async (referenceOrId) => {
  if (referenceOrId === undefined || referenceOrId === null || String(referenceOrId).trim() === "") {
    throw flwError("Payment reference is required.", 400);
  }
  const value = String(referenceOrId).trim();
  if (/^\d+$/.test(value)) return verifyTransactionById(value);
  return verifyTransactionByReference(value);
};

const initializePayment = async ({ email, phone_number = "", name = "", amount, currency = "NGN", tx_ref, redirect_url, meta = {}, title = "SocketMonnie", description = "" }) => {
  const response = await client.post("/payments", {
    tx_ref,
    amount: Number(amount),
    currency,
    redirect_url,
    // Flutterwave Standard endpoint expects the documented `phonenumber` key.
    // Sending BOTH `phonenumber` and `phone_number` (the previous duplicate)
    // is rejected by the API's strict validator as a malformed customer
    // object, and Flutterwave's telemetry endpoint surfaces that as
    // `key customer.id must not contain '.'`.
    customer: { email, phonenumber: phone_number, name },
    customizations: { title, description },
    meta,
  });
  return response.data;
};

const initiateTransfer = async (accountBank, accountNumber, amount, reference, narration = "SocketMonnie Payout", beneficiaryName = "") => {
  const response = await client.post("/transfers", {
    account_bank: accountBank,
    account_number: accountNumber,
    amount: Number(amount),
    currency: "NGN",
    debit_currency: "NGN",
    reference: reference || `SMP_${Date.now()}`,
    narration: beneficiaryName ? `${narration} - ${beneficiaryName}` : narration,
  });
  return response.data;
};

const getTransfer = async (transferId) => {
  const response = await client.get(`/transfers/${encodeURIComponent(String(transferId))}`);
  return response.data;
};

/**
 * Normalize a Flutterwave bank code to the exact string form FLW expects.
 * FLW codes are strings with leading zeros (e.g. "058", "011"). If a code
 * arrives as the number 58 (or string "58"), it must become "058" — never
 * send "58", and never send the internal bank `_id`.
 */
const normalizeBankCode = (code) => {
  const s = String(code ?? "").trim();
  if (/^\d+$/.test(s) && s.length < 3) return s.padStart(3, "0");
  return s;
};

const getBanks = async () => {
  const response = await client.get("/banks/NG");
  const body = response.data;
  const list = Array.isArray(body?.data) ? body.data : [];
  // IMPORTANT: expose the FLW `code` (string, leading zeros preserved) —
  // the frontend must send THIS value back to /accounts/resolve, never `id`.
  const mapped = list.map((b) => ({ name: b.name, code: normalizeBankCode(b.code), id: b.id }));
  console.log(
    `[BANK] DIAG: FLW /banks/NG OK | http: ${response.status} | total: ${mapped.length} | sample: ${JSON.stringify(mapped.slice(0, 5)).slice(0, 400)}`
  );
  return { status: "success", data: mapped };
};

/**
 * Mask an account number for logs: first 4 + last 4 visible so the real
 * input can be confirmed, full number never written to logs.
 */
const maskAccount = (num) => {
  const s = String(num || "");
  if (s.length <= 8) return `len=${s.length}`;
  return `${s.slice(0, 4)}****${s.slice(-4)} (len=${s.length})`;
};

const ACCOUNT_RESOLVE_TIMEOUT_MS = Math.max(1000, Number(process.env.FLW_ACCOUNT_RESOLVE_TIMEOUT_MS) || 30000);
const ACCOUNT_RESOLVE_MAX_RETRIES = Math.max(0, Math.min(5, Number(process.env.FLW_ACCOUNT_RESOLVE_MAX_RETRIES) || 2));
const TRANSIENT_FLW_CODES = new Set(["ECONNABORTED", "ETIMEDOUT", "ERR_NETWORK", "EAI_AGAIN", "ECONNRESET", "ENOTFOUND", "EPIPE"]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isTransientAccountResolveError = (err) => {
  const status = Number(err?.response?.status || err?.statusCode || 0);
  if (TRANSIENT_FLW_CODES.has(String(err?.code || "").toUpperCase())) return true;
  if (/timeout|timed out|network|socket hang up|econnreset/i.test(String(err?.message || ""))) return true;
  return status === 429 || status >= 500;
};

/**
 * POST /v3/accounts/resolve (Flutterwave bank account verification).
 * Both values MUST be strings — account_number especially, so leading zeros
 * are never stripped. Uses explicit JSON + auth headers, a longer per-attempt
 * timeout for this slower endpoint, and bounded retry for transient
 * timeouts/network/429/5xx. Never retry invalid-account/auth errors.
 */
const verifyAccount = async (accountNumber, bankCode) => {
  const bankCodeStr = normalizeBankCode(bankCode);
  const acctStr = String(accountNumber ?? "").replace(/\s+/g, "").trim();
  if (!acctStr || !bankCodeStr) {
    const err = new Error("Account number and bank code are required.");
    err.statusCode = 400;
    throw err;
  }

  const payload = { account_number: acctStr, account_bank: bankCodeStr };
  const headers = {
    Authorization: `Bearer ${String(FLW_SECRET_KEY || "").replace(/^Bearer\s+/i, "")}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  let lastErr = null;
  for (let attempt = 0; attempt <= ACCOUNT_RESOLVE_MAX_RETRIES; attempt++) {
    try {
      const response = await client.post("/accounts/resolve", payload, {
        headers,
        timeout: ACCOUNT_RESOLVE_TIMEOUT_MS,
      });
      const body = response.data || {};
      const raw = body.data || {};
      if (body.status && body.status !== "success") {
        const err = new Error(body.message || "Flutterwave account verification failed.");
        err.statusCode = 400;
        err.response = { status: 400, data: body };
        throw err;
      }
      const accountName = String(raw.account_name || raw.accountName || "").trim();
      if (!accountName) {
        const err = new Error(body.message || "Flutterwave did not return an account name.");
        err.statusCode = 400;
        err.response = { status: 400, data: body };
        throw err;
      }
      return {
        data: {
          account_number: String(raw.account_number || acctStr),
          account_name: accountName,
          bank_code: bankCodeStr,
        },
      };
    } catch (flwErr) {
      lastErr = flwErr;
      if (attempt >= ACCOUNT_RESOLVE_MAX_RETRIES || !isTransientAccountResolveError(flwErr)) break;
      await sleep(Math.min(250 * Math.pow(2, attempt), 2000));
    }
  }

  const status = lastErr?.response?.status || lastErr?.statusCode || "network";
  const msg = lastErr?.response?.data?.message || lastErr?.message || String(lastErr).slice(0, 400);
  console.error(
    `[BANK] FLW /accounts/resolve failed | http: ${status} | code: ${lastErr?.code || "—"} | msg: ${String(msg).slice(0, 300)}`
  );
  throw lastErr;
};

module.exports = {
  FLW_PUBLIC_KEY,
  FLW_SECRET_KEY,
  FLW_SECRET_HASH,
  FLW_SUBACCOUNT_ID,
  validateSecretHash,
  verifyPayment,
  verifyTransactionById,
  verifyTransactionByReference,
  initializePayment,
  initiateTransfer,
  getTransfer,
  getBanks,
  verifyAccount,
};
