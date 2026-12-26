import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scanner = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/privacy-scan.mjs');
const messageScanner = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/privacy-scan-message.mjs');

test('privacy scanner allows synthetic documentation and blocks customer identifiers', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-ledger-privacy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  const fixture = path.join(root, 'docs', 'example.md');
  fs.mkdirSync(path.dirname(fixture));

  fs.writeFileSync(fixture, 'Synthetic contact: Alex Example at alex@example.com.\n');
  execFileSync('git', ['add', 'docs/example.md'], { cwd: root });
  let result = spawnSync(process.execPath, [scanner, '--staged'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);

  const phone = ['604', '555', '1234'].join('-');
  fs.writeFileSync(fixture, `Customer contact: ${phone}\n`);
  execFileSync('git', ['add', 'docs/example.md'], { cwd: root });
  result = spawnSync(process.execPath, [scanner, '--staged'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /blocked publication/i);
  assert.doesNotMatch(result.stderr, /example\.md/);
});

test('privacy scanner blocks credentials, private data paths, and financial documentation amounts', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-ledger-privacy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  const staged = (name, contents) => {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
    execFileSync('git', ['add', name], { cwd: root });
    return spawnSync(process.execPath, [scanner, '--staged'], { cwd: root, encoding: 'utf8' });
  };
  assert.equal(staged('docs/example.md', 'Example revenue: $' + '12,345.67\n').status, 1);
  execFileSync('git', ['-c', 'user.name=Privacy Test', '-c', 'user.email=privacy@example.com', 'commit', '--no-verify', '-m', 'synthetic privacy scanner fixture'], { cwd: root, stdio: 'ignore' });
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  let revisionScan = spawnSync(process.execPath, [scanner, `--revision=${revision}`], { cwd: root, encoding: 'utf8' });
  assert.equal(revisionScan.status, 1);
  assert.match(revisionScan.stderr, /blocked publication/i);
  assert.equal(staged('private-reports/check.txt', 'synthetic only\n').status, 1);
  const token = ['sk', 'live', 'syntheticcanaryvalue123456'].join('_');
  assert.equal(staged('src/config.ts', `const token = '${token}';\n`).status, 1);
});

test('commit message scanner permits technical summaries and blocks private amounts', () => {
  const clean = spawnSync(process.execPath, [messageScanner], { input: 'fix: reconcile synthetic report calculations', encoding: 'utf8' });
  assert.equal(clean.status, 0);
  const privateAmount = '$' + '12,345.67';
  const blocked = spawnSync(process.execPath, [messageScanner], { input: `fix: record confidential balance ${privateAmount}`, encoding: 'utf8' });
  assert.equal(blocked.status, 1);
});

test('privacy scanner fails closed when a staged blob cannot be read', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-ledger-privacy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Privacy Test', '-c', 'user.email=privacy@example.com', 'commit', '--allow-empty', '--no-verify', '-m', 'synthetic baseline'], { cwd: root, stdio: 'ignore' });
  const fixture = path.join(root, 'docs', 'unreadable.md');
  fs.mkdirSync(path.dirname(fixture));
  fs.writeFileSync(fixture, 'synthetic content\n');
  execFileSync('git', ['add', 'docs/unreadable.md'], { cwd: root });
  execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${'1'.repeat(40)},docs/unreadable.md`], { cwd: root });
  const result = spawnSync(process.execPath, [scanner, '--staged'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /blocked publication/i);
});

test('privacy scanner blocks binary files until reviewed for synthetic data', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-ledger-privacy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  const target = path.join(root, 'docs', 'diagram.bmp');
  fs.mkdirSync(path.dirname(target));
  fs.writeFileSync(target, Buffer.from([0, 1, 2, 3]));
  execFileSync('git', ['add', 'docs/diagram.bmp'], { cwd: root });
  const result = spawnSync(process.execPath, [scanner, '--staged'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /blocked publication/i);
});

test('pre-push hook blocks a new branch containing a private commit message', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-ledger-pre-push-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'scripts');
  const hooks = path.join(root, '.githooks');
  fs.mkdirSync(scripts);
  fs.mkdirSync(hooks);
  fs.copyFileSync(scanner, path.join(scripts, 'privacy-scan.mjs'));
  fs.copyFileSync(messageScanner, path.join(scripts, 'privacy-scan-message.mjs'));
  fs.copyFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.githooks/pre-push'), path.join(hooks, 'pre-push'));
  const remote = path.join(root, 'remote.git');
  execFileSync('git', ['init', '--bare', '-q', remote]);
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Privacy Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'privacy@example.com'], { cwd: root });
  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: root });
  execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: root });
  fs.writeFileSync(path.join(root, 'README.md'), 'Synthetic project description.\n');
  execFileSync('git', ['add', 'README.md'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'docs: add synthetic project description'], { cwd: root, stdio: 'ignore' });
  const cleanPush = spawnSync('git', ['push', 'origin', 'HEAD:refs/heads/main'], { cwd: root, encoding: 'utf8' });
  assert.equal(cleanPush.status, 0, cleanPush.stderr);

  execFileSync('git', ['switch', '-c', 'feature/synthetic-private-message'], { cwd: root, stdio: 'ignore' });
  const amount = '$' + '12,345.67';
  execFileSync('git', ['commit', '--allow-empty', '--no-verify', '-m', `docs: record synthetic private amount ${amount}`], { cwd: root, stdio: 'ignore' });
  const blockedPush = spawnSync('git', ['push', 'origin', 'HEAD:refs/heads/new-sensitive-branch'], { cwd: root, encoding: 'utf8' });
  assert.notEqual(blockedPush.status, 0);
  assert.match(`${blockedPush.stdout}\n${blockedPush.stderr}`, /blocked a commit message/i);
  const refs = execFileSync('git', ['--git-dir', remote, 'for-each-ref', '--format=%(refname)'], { encoding: 'utf8' });
  assert.equal(refs.trim(), 'refs/heads/main');
});

test('server startup diagnostics do not log the resolved database path', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const source = fs.readFileSync(path.join(root, 'server', 'index.ts'), 'utf8');
  const diagnostic = source.split(/\r?\n/).find((line) => line.includes("event:'sqlite_database_open'"));
  assert.ok(diagnostic, 'startup diagnostic remains available');
  assert.doesNotMatch(diagnostic, /databasePath/);
});

test('pre-push scans every outgoing commit, including files deleted by the tip', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-ledger-pre-push-history-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'scripts');
  const hooks = path.join(root, '.githooks');
  fs.mkdirSync(scripts);
  fs.mkdirSync(hooks);
  fs.copyFileSync(scanner, path.join(scripts, 'privacy-scan.mjs'));
  fs.copyFileSync(messageScanner, path.join(scripts, 'privacy-scan-message.mjs'));
  fs.copyFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.githooks/pre-push'), path.join(hooks, 'pre-push'));
  const remote = path.join(root, 'remote.git');
  execFileSync('git', ['init', '--bare', '-q', remote]);
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Privacy Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'privacy@example.com'], { cwd: root });
  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: root });
  execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: root });
  fs.writeFileSync(path.join(root, 'README.md'), 'Synthetic baseline.\n');
  execFileSync('git', ['add', 'README.md'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'docs: add synthetic baseline'], { cwd: root, stdio: 'ignore' });
  assert.equal(spawnSync('git', ['push', 'origin', 'HEAD:refs/heads/main'], { cwd: root }).status, 0);

  execFileSync('git', ['switch', '-c', 'feature/synthetic-clean-tip'], { cwd: root, stdio: 'ignore' });
  const sensitivePath = path.join(root, 'docs', 'case-file-customer-name.md');
  fs.mkdirSync(path.dirname(sensitivePath), { recursive: true });
  fs.writeFileSync(sensitivePath, 'Synthetic contact 604-555-0147; balance $12,345.67\n');
  execFileSync('git', ['add', 'docs/case-file-customer-name.md'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'docs: add synthetic fixture'], { cwd: root, stdio: 'ignore' });
  fs.rmSync(sensitivePath);
  execFileSync('git', ['add', '-u'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'docs: remove synthetic fixture'], { cwd: root, stdio: 'ignore' });
  const blocked = spawnSync('git', ['push', 'origin', 'HEAD:refs/heads/clean-tip'], { cwd: root, encoding: 'utf8' });
  assert.notEqual(blocked.status, 0);
  assert.doesNotMatch(`${blocked.stdout}\n${blocked.stderr}`, /case-file-customer-name/);
  assert.match(`${blocked.stdout}\n${blocked.stderr}`, /blocked publication/i);
  const refs = execFileSync('git', ['--git-dir', remote, 'for-each-ref', '--format=%(refname)'], { encoding: 'utf8' });
  assert.equal(refs.trim(), 'refs/heads/main');
});
