/**
 * Structured, redacted payment verification logging.
 *
 * Never pass raw request bodies, signatures, secret hashes, account numbers,
 * OTPs, PINs, or full payment references into these helpers.
 */
const maskReference = (reference) => {
  const value = String(reference || "");
  if (value.length <= 8) return value ? `len=${value.length}` : null;
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
};

const logPaymentVerification = ({ outcome, reference = null, event = null, reason = null }) => {
  const entry = {
    at: new Date().toISOString(),
    category: "payment_verification",
    outcome,
    reference: maskReference(reference),
    event: event ? String(event).slice(0, 80) : null,
    reason: reason ? String(reason).slice(0, 200) : null,
  };
  console.log(JSON.stringify(entry));
};

module.exports = { logPaymentVerification, maskReference };
