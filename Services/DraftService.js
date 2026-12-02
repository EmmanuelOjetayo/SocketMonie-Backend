const AppError = require("../Utilis/AppError");
const { DraftRepository } = require("../Repositories/DraftRepository");
const { LoanRepository } = require("../Repositories/LoanRepository");
const {
  sanitizeDraftData,
  validateDraftPayload,
  expiresAtFor,
  DRAFT_INACTIVITY_DAYS,
} = require("../Utilis/draftSanitizer");

/**
 * Server-side draft persistence (owner-approved decision #4):
 * - User-scoped, authenticated; backend is the source of truth.
 * - Resume across sessions and devices.
 * - Incomplete drafts expire after 30 days of inactivity.
 * - NEVER persist passwords, OTPs, PINs, tokens or other secrets.
 *     (pure helpers live in Utilis/draftSanitizer.js — mongoose-free)
 */

/**
 * A loan_application draft saved at the "submitted" step pins the member to
 * the Thank-You screen. It is only valid while the referenced application is
 * still live (waiting_guarantor / pending_review / active / delinquency).
 * Once the loan is completed, fully repaid, withdrawn, rejected or deleted,
 * that draft is stale — leaving it would make an eligible member appear to
 * still have a pending application and block re-application in the UI.
 */
const isStaleSubmittedDraft = async (userId, data) => {
  const values = data && typeof data === "object" ? data : {};
  const looksSubmitted = Number(values.step) === 4 || Boolean(values.loanId);
  if (!looksSubmitted) return false;

  // A submitted draft must reference a still-live application. Missing loanId
  // (offline/mock submit) or a finished status both mean it is stale.
  let liveLoan = null;
  if (values.loanId) {
    try {
      liveLoan = await LoanRepository.findLiveLoanByIdForUser(values.loanId, userId);
    } catch {
      // Legacy/malformed loanId (e.g. non-ObjectId) — cannot be live.
      liveLoan = null;
    }
  }
  return !liveLoan;
};

const GetUserDraftService = async (userId, kind) => {
  const draft = await DraftRepository.findDraft(userId, kind);
  if (!draft) return null;

  // 30-day inactivity expiry — evaluated on read (cheap, no cron needed).
  if (expiresAtFor(draft.updatedAt) < Date.now()) {
    await DraftRepository.deleteDraft(userId);
    return null;
  }

  // Auto-heal stale submitted drafts. This also fixes records written before
  // this guard existed (no migration required).
  if (kind === "loan_application" && (await isStaleSubmittedDraft(userId, draft.data))) {
    await DraftRepository.deleteDraft(userId);
    return null;
  }

  return {
    kind: draft.kind,
    data: draft.data,
    updatedAt: draft.updatedAt,
  };
};

const SaveUserDraftService = async (userId, kind, data) => {
  try {
    validateDraftPayload(data);
  } catch (err) {
    throw new AppError(err.message.includes("too large") ? err.message : "Draft data must be a JSON-serializable object.", err.message.includes("too large") ? 413 : 400);
  }
  const sanitized = sanitizeDraftData(data);
  const draft = await DraftRepository.upsertDraft(userId, kind, sanitized);
  return {
    kind: draft.kind,
    data: draft.data,
    updatedAt: draft.updatedAt,
  };
};

const DeleteUserDraftService = async (userId) => {
  await DraftRepository.deleteDraft(userId);
  return true;
};

module.exports = {
  DraftService: { GetUserDraftService, SaveUserDraftService, DeleteUserDraftService, sanitizeDraftData },
};
