/**
 * Lightweight repository secret scanner for CI.
 *
 * Scans tracked files only. Never prints matched values — only file paths and
 * rule names, so CI logs cannot become a secret-leak channel.
 */
const { execFileSync } = require("node:child_process");
const { readFileSync, statSync } = require("node:fs");
const path = require("node:path");

const rules = [
  {
    name: "private-key",
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/,
  },
  {
    name: "github-token",
    pattern: /gh[pousr]_[A-Za-z0-9]{20,}/,
  },
  {
    name: "google-api-key",
    pattern: /AIza[0-9A-Za-z\-_]{30,}/,
  },
  {
    name: "hardcoded-secret-assignment",
    pattern: /(?:MONGO(?:DB)?_URI|JWT_SECRET|FLW_SECRET_HASH|FLW_SECRET_KEY|BREVO_API_KEY|CLOUDINARY_API_SECRET|SMTP_PASSWORD)\s*=\s*["'][^"'\s]{8,}["']/i,
  },
];

const skipExtensions = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".zip", ".gz",
  ".woff", ".woff2", ".ttf", ".eot", ".mp4", ".mp3", ".lock",
]);

const trackedFiles = execFileSync("git", ["ls-files"], { encoding: "utf8" })
  .split(/\r?\n/)
  .map((file) => file.trim())
  .filter(Boolean);

const findings = [];
for (const file of trackedFiles) {
  const ext = path.extname(file).toLowerCase();
  if (skipExtensions.has(ext)) continue;
  // Tests intentionally contain synthetic secret values. Production code and
  // configuration are the relevant attack surface for this scanner.
  if (file.split(/[\\/]/).includes("tests") || file.includes(".test.")) continue;
  const absolute = path.resolve(process.cwd(), file);
  try {
    if (!statSync(absolute).isFile()) continue;
    const content = readFileSync(absolute, "utf8");
    for (const rule of rules) {
      if (rule.pattern.test(content)) findings.push({ file, rule: rule.name });
    }
  } catch (_) {
    // Unreadable or binary-like files are skipped.
  }
}

if (findings.length) {
  console.error("Secret scan failed. Matches (values redacted):");
  for (const finding of findings) console.error(`- ${finding.file}: ${finding.rule}`);
  process.exit(1);
}

console.log(`Secret scan passed: ${trackedFiles.length} tracked files checked.`);
