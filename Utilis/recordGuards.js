/**
 * Database-level guards for append-only financial and audit records.
 *
 * Application code must never delete financial history or audit events. These
 * schema hooks provide a defense-in-depth guarantee even if a future service
 * mistakenly calls a delete method directly.
 *
 * Mongoose 9/Kareem hook functions throw instead of accepting a `next`
 * callback.
 */
const APPEND_ONLY_DELETE_METHODS = [
  "deleteOne",
  "deleteMany",
  "findOneAndDelete",
  "findOneAndRemove",
  "findByIdAndDelete",
];

const APPEND_ONLY_UPDATE_METHODS = [
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "findByIdAndUpdate",
  "replaceOne",
];

const makeImmutableError = (label, operation) => {
  const error = new Error(`${label} records are append-only; ${operation} is not permitted.`);
  error.name = "ImmutableRecordError";
  error.statusCode = 403;
  return error;
};

/** Block every deletion path for a schema. */
const blockDeletion = (schema, label = "Financial") => {
  APPEND_ONLY_DELETE_METHODS.forEach((method) => {
    schema.pre(method, function preventDeletion() {
      throw makeImmutableError(label, "deletion");
    });
  });
  return schema;
};

/** Block document removal and all query-level updates for a schema. */
const blockMutation = (schema, label = "Audit log") => {
  blockDeletion(schema, label);
  schema.pre("save", function preventMutation() {
    if (this.isNew) return;
    throw makeImmutableError(label, "modification");
  });
  APPEND_ONLY_UPDATE_METHODS.forEach((method) => {
    schema.pre(method, function preventUpdate() {
      throw makeImmutableError(label, "modification");
    });
  });
  return schema;
};

module.exports = {
  APPEND_ONLY_DELETE_METHODS,
  APPEND_ONLY_UPDATE_METHODS,
  makeImmutableError,
  blockDeletion,
  blockMutation,
};
