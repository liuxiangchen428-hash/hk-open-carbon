#!/usr/bin/env node
// Runs inside the fetch-sources GitHub Actions workflow.
// For each requested source id: download the document, convert PDFs to text
// with pdftotext (or strip tags from HTML), and print it between markers:
//
//   ===HKOC-BEGIN <id>=== {json metadata}
//   ...text...
//   ===HKOC-END <id>===
//
// Env: IDS (comma-separated), URLS (space-separated, unregistered pages), PAGES (e.g. "10-25"),
// USE_ARCHIVE ("true"/"false"), GREP (keep only the first line and lines matching this pattern).

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gunzipSync, brotliDecompressSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCsv } from './lib/validate.mjs';

const UA = 'Mozilla/5.0 (compatible; hk-open-carbon source fetcher; +https://github.com/liuxiangchen428-hash/hk-open-carbon)';
const MAX_BYTES = 200 * 1024 * 1024;

const srcIds = (process.env.IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const urls = (process.env.URLS ?? '').split(/\s+/).filter((u) => /^https:\/\//.test(u));
const ids = [...srcIds, ...urls.map((_, i) => `url-${i + 1}`)];
const pages = (process.env.PAGES ?? '').trim();
const useArchive = process.env.USE_ARCHIVE === 'true';
const grep = (process.env.GREP ?? '').trim();
if (!ids.length) { console.error('No ids given'); process.exit(1); }
if (pages && !/^\d+(-\d+)?$/.test(pages)) { console.error(`Bad page range "${pages}"`); process.exit(1); }

// Document text could contain lines GitHub reads as workflow commands ("::..."); turn them off.
const stopToken = createHash('sha256').update(String(Date.now()) + Math.random()).digest('hex').slice(0, 16);
console.log(`::stop-commands::${stopToken}`);

const registry = new Map(parseCsv(readFileSync('sources/registry.csv', 'utf8')).map((r) => [r.id, r]));
urls.forEach((url, i) => registry.set(`url-${i + 1}`, { id: `url-${i + 1}`, url }));
const work = mkdtempSync(join(tmpdir(), 'hkoc-'));

function htmlToText(html, base) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    // Keep link targets so documents linked from a listing page can be found.
    .replace(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => {
      let abs = href;
      try { abs = new URL(href, base).href; } catch {}
      return `${text} [${abs}]`;
    })
    .replace(/<(br|\/p|\/div|\/tr|\/h\d|\/li)[^>]*>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
}

// Wayback "id_" copies can be the stored compressed body with no
// Content-Encoding header. Decompress gzip/brotli; return null if the body is
// still not PDF, ZIP or valid UTF-8 text.
function decodeBody(buf, meta) {
  const isText = (b) => { try { new TextDecoder('utf-8', { fatal: true }).decode(b); return true; } catch { return false; } };
  if (/^(%PDF-|PK)/.test(buf.subarray(0, 5).toString('latin1'))) return buf;
  if (buf[0] === 0x1f && buf[1] === 0x8b) { try { meta.decoded = 'gzip'; return gunzipSync(buf); } catch { return null; } }
  if (isText(buf)) return buf;
  try { const out = brotliDecompressSync(buf); if (isText(out)) { meta.decoded = 'br'; return out; } } catch {}
  return null;
}

let failures = 0;
for (const id of ids) {
  const src = registry.get(id);
  const meta = { id, ok: false };
  try {
    if (!src) throw new Error('id not in sources/registry.csv');
    // Wayback "id_" form returns the original bytes without the archive banner.
    const archiveRaw = src.archive_url ? src.archive_url.replace(/\/web\/(\d{14})\//, '/web/$1id_/') : '';
    // Try the original link first; if the site refuses (common for bot-blocking
    // sites), fall back to the Internet Archive copy.
    const archivePlain = src.archive_url || '';
    const candidates = useArchive ? [archiveRaw, archivePlain] : [src.url, archiveRaw, archivePlain];
    const tries = candidates.filter(Boolean);
    if (!tries.length) throw new Error(useArchive ? 'no archive_url recorded' : 'no url');
    let res, body;
    meta.attempts = [];
    for (const u of tries) {
      try {
        res = await fetch(u, { headers: { 'User-Agent': UA }, redirect: 'follow' });
        meta.attempts.push(`${u} -> HTTP ${res.status}`);
        // Images (for example map tiles): report type, size and checksum only.
        if (res.ok && /^image\//i.test(res.headers.get('content-type') ?? '')) {
          const img = Buffer.from(await res.arrayBuffer());
          Object.assign(meta, { ok: true, kind: 'image', url: u, http_status: res.status, content_type: res.headers.get('content-type'), bytes: img.length, sha256: createHash('sha256').update(img).digest('hex') });
          break;
        }
        if (res.ok) {
          body = decodeBody(Buffer.from(await res.arrayBuffer()), meta);
          if (body) { meta.url = u; meta.from_archive = u !== src.url; break; }
          meta.attempts.push(`${u} -> body still compressed, trying next`);
          res = null;
        }
      } catch (e) {
        meta.attempts.push(`${u} -> ${e.message}${e.cause ? ` (${e.cause.code ?? ''} ${e.cause.message ?? ''})` : ''}`);
        res = null;
      }
    }
    if (meta.kind === 'image') {
      meta.chars = 0;
      console.log(`===HKOC-BEGIN ${id}=== ${JSON.stringify(meta)}`);
      console.log(`===HKOC-END ${id}===`);
      continue;
    }
    if (!res?.ok) throw new Error(`all downloads failed (${meta.attempts.join('; ')})`);
    meta.http_status = res.status;
    meta.final_url = res.url;
    meta.content_type = res.headers.get('content-type') ?? '';
    const buf = body;
    if (buf.length > MAX_BYTES) throw new Error(`file too large (${buf.length} bytes)`);
    meta.bytes = buf.length;
    meta.sha256 = createHash('sha256').update(buf).digest('hex');

    let text;
    const isPdf = buf.subarray(0, 5).toString('latin1') === '%PDF-';
    const isZip = buf.subarray(0, 2).toString('latin1') === 'PK';
    const looksXlsx = isZip && (/spreadsheet|excel/i.test(meta.content_type) || /\.xlsx(\?|$)/i.test(meta.final_url));
    if (looksXlsx) {
      const file = join(work, `${id}.xlsx`);
      writeFileSync(file, buf);
      text = execFileSync('python3', [new URL('./ci/xlsx_to_text.py', import.meta.url).pathname, file], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
      meta.kind = 'xlsx';
    } else if (isPdf) {
      const file = join(work, `${id}.pdf`);
      writeFileSync(file, buf);
      const info = execFileSync('pdfinfo', [file], { encoding: 'utf8' });
      meta.pdf_pages = Number(info.match(/^Pages:\s+(\d+)/m)?.[1] ?? 0);
      const args = ['-layout', '-enc', 'UTF-8'];
      if (pages) {
        const [first, last = first] = pages.split('-');
        args.push('-f', first, '-l', last);
        meta.pages = pages;
      }
      // Form feed separates pages; print a visible page marker instead.
      text = execFileSync('pdftotext', [...args, file, '-'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
      const start = pages ? Number(pages.split('-')[0]) : 1;
      text = text.split('\f').map((p, i) => `\n---- page ${start + i} ----\n${p}`).join('');
      meta.kind = 'pdf';
    } else if (isZip) {
      // Other ZIP files (for example a CSV or GeoJSON download): print each text file inside.
      const file = join(work, `${id}.zip`);
      writeFileSync(file, buf);
      const names = execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' }).split('\n').filter((n) => /\.(csv|json|geojson|txt)$/i.test(n));
      meta.zip_files = names;
      text = names.map((n) => `---- file ${n} ----\n${execFileSync('unzip', ['-p', file, n], { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 })}`).join('\n');
      meta.kind = 'zip';
    } else if (/xml/i.test(meta.content_type) && !/html/i.test(meta.content_type)) {
      // XML answers (for example the Address Lookup Service) keep their tags so fields stay apart.
      text = buf.toString('utf8');
      meta.kind = 'xml';
    } else if (/json/i.test(meta.content_type) || /^\s*[{[]/.test(buf.subarray(0, 200).toString('utf8'))) {
      text = buf.toString('utf8');
      meta.kind = 'json';
    } else {
      text = htmlToText(buf.toString('utf8'), meta.final_url);
      meta.kind = 'html';
    }
    // GREP: keep only the first line (a header) and lines matching this pattern, for very large tables.
    if (grep) {
      const re = new RegExp(grep, 'i');
      const lines = text.split('\n');
      text = lines.filter((l, i) => i === 0 || l.startsWith('---- file ') || re.test(l)).join('\n');
      meta.grep = grep;
      meta.lines_before_grep = lines.length;
    }
    meta.ok = true;
    meta.chars = text.length;
    console.log(`===HKOC-BEGIN ${id}=== ${JSON.stringify(meta)}`);
    console.log(text);
    console.log(`===HKOC-END ${id}===`);
  } catch (e) {
    failures++;
    meta.error = e.message;
    console.log(`===HKOC-BEGIN ${id}=== ${JSON.stringify(meta)}`);
    console.log(`===HKOC-END ${id}===`);
  }
}
console.log(`::${stopToken}::`);
console.log(`fetched ${ids.length - failures} of ${ids.length}`);
// Set the exit code instead of calling process.exit(), which can cut off large
// pending writes to stdout when it is a pipe.
process.exitCode = failures === ids.length ? 1 : 0;
