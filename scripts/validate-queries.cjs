// Read only checks for queries.json and the copy contract in index.html.
// Usage: node scripts/validate-queries.cjs [root]   (root defaults to the repository root)
// FAIL findings set exit code 1. WARN findings never change the exit code.
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ARGS = process.argv.slice(2);
const VERBOSE = ARGS.includes("--verbose");
const ROOT = path.resolve(ARGS.find(a => !a.startsWith("--")) || path.join(__dirname, ".."));
const SRC_LINE = "// Source: goxdr.fyi, CC BY 4.0";
let fails = 0, warns = 0, TOTAL = 0;

function report(sev, id, rule, msg) {
  if (sev === "FAIL") fails++; else warns++;
  console.log(`${sev} ${id == null ? "file" : "id=" + id} rule=${rule} ${msg}`);
}
const fail = (id, rule, msg) => report("FAIL", id, rule, msg);
const warn = (id, rule, msg) => report("WARN", id, rule, msg);

// ---- load files
let data;
(function header() {
  let kv = "unknown";
  try { kv = require("@kusto/language-service-next/package.json").version; } catch (e) { /* reported when the parser loads */ }
  console.log(`validate-queries node=${process.version} kusto-parser=${kv} root=${ROOT}`);
})();
try {
  data = JSON.parse(fs.readFileSync(path.join(ROOT, "queries.json"), "utf8"));
} catch (e) {
  fail(null, "json-parse", "queries.json does not parse: " + e.message);
  summary();
}
if (!Array.isArray(data)) { fail(null, "json-root", "queries.json root is not an array"); summary(); }
TOTAL = data.length;
let html = "";
try { html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8"); }
catch (e) { fail(null, "html-read", "index.html cannot be read: " + e.message); }

function summary() {
  console.log(`SUMMARY entries=${TOTAL} fail=${fails} warn=${warns}`);
  process.exit(fails ? 1 : 0);
}

// ---- 2. schema
const REQUIRED = ["id", "name", "cat", "sub", "plat", "tables", "tags", "sev", "desc", "kql", "added"];
const ALLOWED = new Set([...REQUIRED, "updated"]);
const STR = ["name", "cat", "sub", "plat", "sev", "desc", "kql", "added"];
for (const q of data) {
  const id = q && q.id;
  if (!q || typeof q !== "object" || Array.isArray(q)) { fail(null, "schema", "entry is not an object"); continue; }
  for (const k of Object.keys(q)) if (!ALLOWED.has(k)) fail(id, "schema", `unknown field ${k}`);
  for (const k of REQUIRED) if (q[k] === undefined || q[k] === null) fail(id, "schema", `missing field ${k}`);
  if (!Number.isSafeInteger(q.id) || q.id <= 0) fail(id, "schema", "id must be a positive safe integer");
  for (const k of STR) if (q[k] !== undefined && q[k] !== null && typeof q[k] !== "string") fail(id, "schema", `${k} must be a string`);
  for (const k of ["tables", "tags"]) {
    if (q[k] === undefined || q[k] === null) continue;
    if (!Array.isArray(q[k]) || q[k].some(x => typeof x !== "string" || !x.trim())) fail(id, "schema", `${k} must be an array of non empty strings`);
  }
  if (q.updated !== undefined && typeof q.updated !== "string") fail(id, "schema", "updated must be a string");
}

// Entries that are not plain objects were reported above. The remaining rules skip them.
data = data.filter(q => q && typeof q === "object" && !Array.isArray(q));

// ---- 3. unique ids
const seen = new Map();
for (const q of data) {
  if (!q || q.id == null) continue;
  seen.set(q.id, (seen.get(q.id) || 0) + 1);
}
for (const [id, n] of seen) if (n > 1) fail(id, "unique-id", `id appears ${n} times`);

// ---- 4. dates
function realDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + "T00:00:00Z");
  return !isNaN(d) && d.toISOString().slice(0, 10) === s ? d : null;
}
for (const q of data) {
  if (!q || q.id == null) continue;
  const a = realDate(q.added);
  if (q.added !== undefined && !a) fail(q.id, "date", `added is not a real YYYY-MM-DD date: ${q.added}`);
  if (q.updated !== undefined) {
    const u = realDate(q.updated);
    if (!u) fail(q.id, "date", `updated is not a real YYYY-MM-DD date: ${q.updated}`);
    else if (a && u < a) fail(q.id, "date", `updated ${q.updated} is before added ${q.added}`);
  }
}

// ---- 5. campaign references
function extractCampaigns(src) {
  const marker = "const CAMPAIGNS = ";
  const i = src.indexOf(marker);
  if (i < 0) return null;
  const start = i + marker.length;
  let depth = 0, inStr = false, esc = false, j = start;
  for (; j < src.length; j++) {
    const c = src[j];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "[") depth++;
    else if (c === "]") { depth--; if (depth === 0) { j++; break; } }
  }
  try { const v = JSON.parse(src.slice(start, j)); return Array.isArray(v) ? v : undefined; } catch (e) { return undefined; }
}
if (html) {
  const camps = extractCampaigns(html);
  if (camps === null) fail(null, "campaigns", "CAMPAIGNS literal not found in index.html");
  else if (camps === undefined) fail(null, "campaigns", "CAMPAIGNS literal in index.html is not valid JSON");
  else {
    const ids = new Set(data.map(q => String(q.id)));
    for (const c of camps) {
      if (!c || typeof c !== "object") { fail(null, "campaigns", "a campaign entry is not an object"); continue; }
      for (const s of (Array.isArray(c.stages) ? c.stages : [])) {
        if (!s || typeof s !== "object") { fail(null, "campaigns", `campaign ${c.key} has a stage that is not an object`); continue; }
        if (!ids.has(String(s.id))) fail(null, "campaign-ref", `campaign ${c.key} references missing id ${s.id}`);
      }
    }
  }
}

// ---- 6. em dash in library text
const EMDASH = /\u2014/;
for (const q of data) {
  for (const k of ["name", "cat", "sub", "sev", "desc", "kql"]) if (typeof q[k] === "string" && EMDASH.test(q[k])) fail(q.id, "em-dash", `em dash in ${k}`);
  for (const k of ["tables", "tags"]) if (Array.isArray(q[k]) && q[k].some(x => typeof x === "string" && EMDASH.test(x))) fail(q.id, "em-dash", `em dash in ${k}`);
}

// ---- 7. Kusto syntax
let K = null;
try {
  require("@kusto/language-service-next/bridge");
  require("@kusto/language-service-next");
  K = global.Kusto.Language;
} catch (e) { fail(null, "kusto-load", "Kusto parser could not be loaded: " + e.message); }
if (K) {
  for (const q of data) {
    if (typeof q.kql !== "string") continue;
    try {
      const dg = K.KustoCode.Parse(q.kql).GetSyntaxDiagnostics();
      const reported = new Set();
      for (let i = 0; i < dg.Count; i++) {
        const x = dg.getItem ? dg.getItem(i) : dg.get(i);
        const key = `${x.Message}@${x.Start}`;
        if (String(x.Severity) === "Error" && !reported.has(key)) { reported.add(key); fail(q.id, "kusto-syntax", `${x.Message} (position ${x.Start})`); }
      }
    } catch (e) { fail(q.id, "kusto-syntax", "parser exception: " + e.message); }
  }
}

// ---- 8. source line must not live in data
if (data.some(q => typeof q.kql === "string" && q.kql.includes(SRC_LINE))) {
  for (const q of data) if (typeof q.kql === "string" && q.kql.includes(SRC_LINE)) fail(q.id, "source-in-data", "queries.json kql contains the copy source line");
}

// ---- 9. copy contract in index.html (source level)
if (html) {
  const contract = (expr, expected, found) => fail(null, "copy-contract", `expr=${expr} expected=${expected} found=${found}`);
  const lit = html.match(/const SRC_LINE = "([^"]*)";/);
  if (!lit) contract("SRC_LINE", SRC_LINE, "not found");
  else if (lit[1] !== SRC_LINE) contract("SRC_LINE", SRC_LINE, lit[1]);
  const copyRe = /copyText\(SRC_LINE \+ "\\n" \+ q\.kql,/;
  if (!copyRe.test(html)) {
    const near = (html.match(/copyText\(q?[^\n]{0,60}KQL copied[^\n]{0,10}/) || html.match(/^.*"KQL copied".*$/m) || ["not found"])[0].trim().slice(0, 100);
    contract("copyKql", 'copyText(SRC_LINE + "\\n" + q.kql,', near);
  } else if (VERBOSE) console.log("INFO copyKql contract line matched");
  const packRe = /return SRC_LINE \+ "\\n\\n" \+ \[\.\.\.PACK\]/;
  if (!packRe.test(html)) {
    const near = (html.match(/function packText\(\)\{[\s\S]{0,120}/) || ["not found"])[0].replace(/\s+/g, " ").slice(0, 100);
    contract("packText", 'return SRC_LINE + "\\n\\n" + [...PACK]', near);
  } else if (VERBOSE) console.log("INFO packText contract line matched");
}

// ---- warnings
const BANNED = /\b(delve|leverag\w*|robust|comprehensive|seamless\w*|utili[sz]\w*|pivotal|holistic|actionable|impactful|realm|tapestry|landscape|crucial|furthermore|moreover|intricate)\b/i;
const VENDOR = /\b(Google|Amazon|AWS|Cisco|CrowdStrike|Okta|Palo Alto|SentinelOne|Splunk|IBM|Oracle|VMware|Fortinet|Zscaler|Proofpoint|Sophos|Trend Micro|McAfee|Elastic|Netskope)\b/gi;
// Reviewed hits: product or data source names that are legitimate detection context.
const VENDOR_OK = [
  { id: 167, token: "amazon", reason: "Amazon Q CLI, a product that the hunt covers" },
  { id: 189, token: "aws", reason: "AWS CloudTrail data source" },
  { id: 190, token: "vmware", reason: "VMware appears as a tag for the targeted software" },
  { id: 193, token: "aws", reason: "AWS CloudTrail data source" },
  { id: 194, token: "aws", reason: "AWS keys named as the stolen credential type" },
  { id: 203, token: "aws", reason: ".aws/credentials file path" }
];
const vendorUsed = new Set();

function commentsOf(kql) {
  const out = [];
  for (const l of kql.split("\n")) {
    const m = l.match(/(?:^|\s)\/\/\s?(.*)$/);
    if (m && /^\s*\/\//.test(l)) out.push(m[1]);
  }
  return out;
}
function leadBlock(kql) {
  const out = [];
  for (const l of kql.split("\n")) { if (/^\s*\/\//.test(l)) out.push(l); else break; }
  return out;
}
const kqlOf = q => (typeof q.kql === "string" ? q.kql : "");
const listOf = v => (Array.isArray(v) ? v.filter(x => typeof x === "string") : []);
function proseOf(q) {
  return [["name", q.name], ["cat", q.cat], ["sub", q.sub], ["tags", listOf(q.tags).join(" ")], ["desc", q.desc], ["kql comment", commentsOf(kqlOf(q)).join(" ")]]
    .filter(([, v]) => typeof v === "string");
}
for (const q of data) {
  for (const [field, text] of proseOf(q)) {
    const b = text.match(BANNED);
    if (b) warn(q.id, "banned-word", `${field}: ${b[0]}`);
    for (const m of text.matchAll(VENDOR)) {
      const tok = m[0].toLowerCase();
      const hit = VENDOR_OK.findIndex(o => o.id === q.id && o.token === tok && (!o.field || o.field === field));
      if (hit >= 0) vendorUsed.add(hit);
      else warn(q.id, "vendor-name", `${field}: ${m[0]}`);
    }
    if (/, and /.test(text)) {
      const i = text.indexOf(", and ");
      warn(q.id, "comma-and", `${field}: ...${text.slice(Math.max(0, i - 25), i + 30).replace(/\s+/g, " ")}...`);
    }
  }
  const hasDesc = typeof q.desc === "string" && q.desc.includes("not an alert");
  const hasKql = leadBlock(kqlOf(q)).some(l => l.includes("not an alert"));
  if (hasDesc && !hasKql) warn(q.id, "header-mismatch", "desc says not an alert but the leading KQL comment block does not");
  if (!hasDesc && hasKql) warn(q.id, "header-mismatch", "leading KQL comment block says not an alert but desc does not");
  // regex literals
  const re = /matches regex\s+(@"((?:[^"]|"")*)"|@'((?:[^']|'')*)'|"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/g;
  let m;
  while ((m = re.exec(kqlOf(q)))) {
    let body;
    if (m[2] !== undefined) body = m[2].replace(/""/g, '"');
    else if (m[3] !== undefined) body = m[3].replace(/''/g, "'");
    else body = (m[4] !== undefined ? m[4] : m[5]).replace(/\\(.)/g, "$1");
    const raw = m[0].slice(0, 80);
    body = body.replace(/^\(\?i\)/, "");
    try { new RegExp(body); } catch (e) { warn(q.id, "regex-compile", `${e.message} in literal ${raw}`); }
  }
  // let bound verbatim literals (WARN only)
  const letRe = /let\s+\w+\s*=\s*(@"((?:[^"]|"")*)"|@'((?:[^']|'')*)')\s*;/g;
  let lm;
  while ((lm = letRe.exec(kqlOf(q)))) {
    const body = (lm[2] !== undefined ? lm[2].replace(/""/g, '"') : lm[3].replace(/''/g, "'")).replace(/^\(\?i\)/, "");
    try { new RegExp(body); } catch (e) { warn(q.id, "regex-compile", `${e.message} in let literal ${lm[0].slice(0, 80)}`); }
  }
  // declared tables
  for (const t of listOf(q.tables)) {
    if (!kqlOf(q).toLowerCase().includes(t.toLowerCase())) warn(q.id, "table-absent", `tables[] lists ${t} but the KQL text does not contain it`);
  }
}

VENDOR_OK.forEach((o, i) => { if (!vendorUsed.has(i)) warn(o.id, "ignore-stale", `vendor ignore entry for ${o.token} no longer matches anything`); });

// backslash count against HEAD^
let baseline = null;
try {
  baseline = JSON.parse(execFileSync("git", ["show", "HEAD^:queries.json"], { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 }).toString("utf8"));
} catch (e) { /* handled below */ }
if (!Array.isArray(baseline)) console.log("WARN file rule=baseline baseline unavailable; skipped backslash comparison"), warns++;
else {
  const prev = new Map(baseline.map(q => [q.id, q]));
  const count = s => (String(s).match(/\\/g) || []).length;
  for (const q of data) {
    const p = prev.get(q.id);
    if (!p) continue;
    const a = count(p.kql), b = count(kqlOf(q));
    if (b < a) warn(q.id, "backslash-drop", `backslash count fell from ${a} to ${b} against HEAD^`);
  }
}

summary();
