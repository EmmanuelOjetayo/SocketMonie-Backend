const test = require("node:test");
const assert = require("node:assert/strict");

const { upload, avatarUpload, MAX_UPLOAD_FILE_SIZE } = require("../Config/cloudinary");

test("KYC and avatar uploads accept up to 10MB", () => {
  assert.equal(MAX_UPLOAD_FILE_SIZE, 10 * 1024 * 1024);
  assert.equal(upload.limits?.fileSize, 10 * 1024 * 1024);
  assert.equal(avatarUpload.limits?.fileSize, 10 * 1024 * 1024);
});
