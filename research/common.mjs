import { closeSync, openSync, readFileSync, readSync, writeFileSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseQuestions } from './agent/answer.mjs';

export const isMain = (url) => process.argv[1] && url === pathToFileURL(process.argv[1]).href;
export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const root = fileURLToPath(new URL('../', import.meta.url));
export function revision() {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const head = git('rev-parse', 'HEAD');
  if (git('status', '--porcelain', '--untracked-files=no', '--', 'agent', 'research', 'power',
    'scripts', 'data', 'schema', 'sources', 'worker/src', 'package-lock.json') ||
    git('ls-files', '--others', '--exclude-standard', '--', 'data', 'schema', 'sources', 'power/data')) {
    throw new Error('Commit changes to the data and experiment code before running.');
  }
  return head;
}
export function questionsFrom(path, parse = parseQuestions) {
  const raw = readFileSync(path);
  return { questions: parse(raw.toString('utf8')), questions_sha256: sha(raw) };
}
export function atomic(path, text) {
  writeFileSync(path + '.tmp', text, { mode: 0o600 });
  renameSync(path + '.tmp', path);
}
export const json = (path) => JSON.parse(readFileSync(path, 'utf8'));

// Keep byte offsets so a large, multilingual transcript can be sorted without
// retaining its messages in memory. A final partial line is never a committed run.
export function* recordsFrom(path) {
  const fd = openSync(path, 'r');
  let start = 0, tail = Buffer.alloc(0);
  try {
    const block = Buffer.alloc(256 * 1024);
    for (;;) {
      const n = readSync(fd, block, 0, block.length, null);
      if (!n) break;
      const chunk = Buffer.concat([tail, block.subarray(0, n)]);
      let i = 0, end;
      while ((end = chunk.indexOf(10, i)) !== -1) {
        const bytes = end + 1 - i;
        yield { row: JSON.parse(chunk.toString('utf8', i, end)), start, bytes };
        start += bytes;
        i = end + 1;
      }
      tail = chunk.subarray(i);
    }
  } finally { closeSync(fd); }
}
export function csv(rows) {
  const keys = Object.keys(rows[0]);
  const field = (v) => {
    if (v == null) return '';
    const text = Array.isArray(v) ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
  };
  return [keys.join(','), ...rows.map((row) => keys.map((k) => field(row[k])).join(','))].join('\r\n') + '\r\n';
}
