import fs from 'node:fs';

const input = process.argv[2] ? fs.readFileSync(process.argv[2], 'utf8') : fs.readFileSync(0, 'utf8');
const patterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\b(?:AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9_]{30,}|sk_(?:live|test)_[A-Za-z0-9]{16,})\b/,
  /\b[A-Z0-9._%+-]+@(?!example\.com\b|example\.org\b|localhost\b)[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /\b\d{3}[- .]?\d{3}[- .]?\d{4}\b/,
  /\b\d{3}-\d{2}-\d{4}\b/,
  /\b[A-HJ-NPR-Z0-9]{17}\b/i,
  /[A-Z]:\\Users\\[^\\\s]+/i,
  /(?:\b(?:CAD|USD)\s?|\$\s?)\d[\d,]*(?:\.\d{2})\b/,
];

if (patterns.some((pattern) => pattern.test(input))) {
  console.error('Privacy scan blocked a commit message. Remove personal, financial, or credential information.');
  process.exit(1);
}
