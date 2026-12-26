import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mode = process.argv.includes('--staged') ? 'staged' : 'tracked';
const revisionArg = process.argv.find((arg) => arg.startsWith('--revision='));
const revision = revisionArg?.slice('--revision='.length);
const commitsArg = process.argv.find((arg) => arg.startsWith('--commits='));
const excludeArg = process.argv.find((arg) => arg.startsWith('--exclude='));
const commits = commitsArg?.slice('--commits='.length);
const privatePath = /(^|\/)(?:\.env(?:\..*)?|private(?:-reports)?|customer-data|customer-documents|financial-exports|actual-data-screenshots|backups?|receipts|uploads|attachments)(?:\/|$)|\.(?:sqlite(?:-(?:shm|wal|journal))?|db(?:-(?:shm|wal|journal))?|backup|bak|dump|csv|xlsx?|pdf|pem|p12|pfx|key)$/i;
const root = process.cwd();
const run = (args, options = {}) => execFileSync('git', args, { cwd: root, encoding: 'utf8', ...options });
let paths;
const revisionFileOids = new Map();
const revisionBlobs = new Map();
if (commits) {
  try {
    const args = ['rev-list', commits];
    if (excludeArg) args.push(`^${excludeArg.slice('--exclude='.length)}`);
    const commitList = run(args).trim().split(/\r?\n/).filter(Boolean);
    for (const commit of commitList) {
      const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), `--revision=${commit}`], { cwd: root, encoding: 'utf8' });
      if (result.status !== 0) throw new Error('commit scan failed');
    }
    console.log(`Privacy scan passed (${commitList.length} outgoing commits).`);
    process.exit(0);
  } catch {
    console.error('Privacy scan blocked publication (outgoing commit history needs private review).');
    process.exit(1);
  }
} else if (revision) {
  const entries = run(['ls-tree', '-r', '-z', revision], { encoding: 'buffer' }).toString('utf8').split('\0').filter(Boolean);
  for (const entry of entries) {
    const tab = entry.indexOf('\t');
    const header = entry.slice(0, tab).split(' ');
    if (header[1] === 'blob') revisionFileOids.set(entry.slice(tab + 1), header[2]);
  }
  paths = [...revisionFileOids.keys()];
  const oids = [...new Set([...revisionFileOids].filter(([file]) => !privatePath.test(file)).map(([, oid]) => oid))];
  if (oids.length) {
    const output = run(['cat-file', '--batch'], { encoding: 'buffer', input: Buffer.from(`${oids.join('\n')}\n`), maxBuffer: 256 * 1024 * 1024 });
    let cursor = 0;
    for (const oid of oids) {
      const lineEnd = output.indexOf(10, cursor);
      const size = Number(output.toString('utf8', cursor, lineEnd).split(' ')[2]);
      cursor = lineEnd + 1;
      revisionBlobs.set(oid, output.subarray(cursor, cursor + size));
      cursor += size + 1;
    }
  }
} else {
  paths = (mode === 'staged'
    ? run(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], { encoding: 'buffer' })
    : run(['ls-files', '-z'], { encoding: 'buffer' })).toString().split('\0').filter(Boolean);
}

const credentialPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9_]{30,}\b/,
  /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/,
  /(?:api[_-]?key|access[_-]?token|client[_-]?secret)\s*[:=]\s*['"][^'"\s]{12,}/i,
  /https?:\/\/[^\s/:]+:[^\s/@]+@/i,
];
const personalPatterns = [
  /\b[A-Z0-9._%+-]+@(?!example\.com\b|example\.org\b|localhost\b)[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /\b(?!\d{3}[- .]?555[- .]?01\d{2}\b)\d{3}[- .]?\d{3}[- .]?\d{4}\b/,
  /\b\d{3}-\d{2}-\d{4}\b/,
  /[A-Z]:\\Users\\[^\\\s]+/i,
];
const vinPattern = /\b[A-HJ-NPR-Z0-9]{17}\b/i;
const findings = [];

for (const file of paths) {
  if (privatePath.test(file)) {
    findings.push('prohibited private-data path');
    continue;
  }
  let bytes;
  try {
    bytes = revision
      ? revisionBlobs.get(revisionFileOids.get(file))
      : mode === 'staged'
      ? run(['show', `:${file}`], { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 })
      : fs.readFileSync(path.join(root, file));
  } catch {
    if (revision || mode === 'staged') findings.push('privacy scan could not read staged or pushed content');
    continue;
  }
  if (!bytes) {
    findings.push('privacy scan could not read staged or pushed content');
    continue;
  }
  if (bytes.includes(0)) {
    findings.push('binary files require an independent synthetic-data review');
    continue;
  }
  const text = bytes.toString('utf8');
  if (credentialPatterns.some((pattern) => pattern.test(text))) findings.push('possible credential or secret');
  if (personalPatterns.some((pattern) => pattern.test(text))) findings.push('possible personal identifier or private computer path');
  if (/^(?:docs\/|README\.md$|AGENTS\.md$)/i.test(file) && vinPattern.test(text)) findings.push('possible vehicle identifier');
  if (/^(?:docs\/|README\.md$|AGENTS\.md$)/i.test(file) && /(?:\b(?:CAD|USD)\s?|\$\s?)\d[\d,]*(?:\.\d{2})\b/.test(text)) findings.push('currency amounts in public documentation require review');
}

if (findings.length) {
  console.error(`Privacy scan blocked publication (${findings.length} finding(s)); review locally.`);
  process.exit(1);
}
console.log(`Privacy scan passed (${paths.length} ${revision ? 'revision' : mode} files).`);
