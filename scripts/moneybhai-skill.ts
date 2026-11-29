/**
 * Command-line runtime for the moneybhai-financial-reconciliation skill.
 *
 *   npm run skill -- <command> [--option value …]
 *
 * Every financial calculation happens in src/lib/finance and
 * src/lib/reconciliation (deterministic, integer minor units). This script
 * only reads local files, calls those functions and saves the workspace.
 * Original statements are read in place: only their SHA-256 fingerprint and
 * the extracted rows are stored. Nothing is uploaded anywhere.
 *
 * Run `npm run skill -- help` for the command list.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { parseCsvText } from "@/lib/finance/csv";
import { buildMonthView } from "@/lib/finance/reconcile";
import { looksTabular, sheetRows, suggestHistoricalMapping, suggestLabelMaps, type HistoricalMapping, type LabelMaps } from "@/lib/finance/workbook";
import { detectHeaderRow, normaliseHeaders } from "@/lib/finance/columns";
import { TYPE_LABELS } from "@/lib/format";
import { pdfTextPages, plainTextPages, type TextPage } from "@/lib/files/pdf";
import { readWorkbook, sha256HexBytes } from "@/lib/files/xlsx";
import { money, toDecimalString } from "@/lib/money";
import type { StatementDateFormat } from "@/lib/dates";
import {
  SKILL_NAME,
  analyseTabular,
  applyDecisions,
  applySuggestions,
  approveMonthFromPreview,
  buildConsolidatedWorkbook,
  buildOfficialModel,
  buildOutputs,
  buildPreview,
  clarificationsInput,
  confirmSourceGate,
  createWorkspace,
  decisionsInput,
  documentKind,
  ensureMonth,
  extractInterpreted,
  extractTabular,
  gateStatus,
  housingQuestionApplies,
  importGenericHistory,
  interpretedDocument,
  isMoneyBhaiWorkbook,
  layerOf,
  onboardingInput,
  parseInput,
  recordClarifications,
  recordPreview,
  renderPreviewMarkdown,
  reopenMonthWithReason,
  cancelRevisionWithReason,
  restoreMoneyBhaiWorkbook,
  suggestionsInput,
  updateInventory,
  validateConsolidatedWorkbook,
  type Workspace,
} from "@/lib/reconciliation";

// ---------------------------------------------------------------------------
// Arguments and workspace I/O
// ---------------------------------------------------------------------------

const [command = "help", ...rest] = process.argv.slice(2);
const args: Record<string, string | true> = {};
for (let i = 0; i < rest.length; i++) {
  const a = rest[i];
  if (!a.startsWith("--")) continue;
  const next = rest[i + 1];
  if (next !== undefined && !next.startsWith("--")) {
    args[a.slice(2)] = next;
    i++;
  } else args[a.slice(2)] = true;
}
const opt = (name: string): string | undefined => (typeof args[name] === "string" ? (args[name] as string) : undefined);
const need = (name: string): string => {
  const v = opt(name);
  if (!v) fail(`Missing --${name}.`);
  return v!;
};
const now = () => (process.env.MONEYBHAI_NOW ? new Date(process.env.MONEYBHAI_NOW) : new Date());

const WS_DIR = resolve(opt("workspace") ?? process.env.MONEYBHAI_WORKSPACE ?? "moneybhai-workspace");
const WS_FILE = join(WS_DIR, "workspace.json");

function fail(message: string): never {
  console.error(`✖ ${message}`);
  process.exit(1);
}

function load(): Workspace {
  if (!existsSync(WS_FILE)) fail(`No workspace at ${WS_DIR}. Start with: npm run skill -- init --input onboarding.json --month YYYY-MM`);
  const ws = JSON.parse(readFileSync(WS_FILE, "utf8")) as Workspace;
  if (ws.skill !== SKILL_NAME || ws.schemaVersion !== 1) fail(`${WS_FILE} is not a ${SKILL_NAME} v1 workspace.`);
  return ws;
}

function save(ws: Workspace) {
  mkdirSync(WS_DIR, { recursive: true });
  const tmp = `${WS_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(ws, null, 2));
  renameSync(tmp, WS_FILE);
}

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(resolve(path), "utf8"));
  } catch (error) {
    fail(`Cannot read JSON ${path}: ${(error as Error).message}`);
  }
};
const m = (minor: number, currency: string) => toDecimalString(money(minor, currency));

async function readDocument(path: string) {
  const file = resolve(path);
  if (!existsSync(file)) fail(`File not found: ${path}`);
  const bytes = new Uint8Array(readFileSync(file));
  const kind = documentKind(file);
  const fingerprint = await sha256HexBytes(bytes);
  return { file, name: basename(file), bytes, kind, fingerprint };
}

async function textPages(doc: Awaited<ReturnType<typeof readDocument>>): Promise<TextPage[]> {
  if (doc.kind === "text") return plainTextPages(new TextDecoder().decode(doc.bytes));
  const fonts = join(dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "standard_fonts/");
  return pdfTextPages(doc.bytes, { standardFontDataUrl: fonts });
}

async function tabularSheets(doc: Awaited<ReturnType<typeof readDocument>>) {
  if (doc.kind === "csv") {
    const text = new TextDecoder().decode(doc.bytes);
    return [{ name: null as string | null, rows: parseCsvText(text).rows, summaryRowIndices: new Set<number>(), searchable: text }];
  }
  const grids = await readWorkbook(doc.bytes);
  return grids.map((g) => {
    const s = sheetRows(g);
    return { name: g.name as string | null, rows: s.rows, summaryRowIndices: s.summaryRowIndices, searchable: s.rows.map((r) => r.join(" ")).join("\n") };
  });
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const commands: Record<string, () => Promise<void> | void> = {
  help() {
    console.log(`${SKILL_NAME} — commands (all accept --workspace DIR; default ./moneybhai-workspace)

  init --input onboarding.json --month YYYY-MM     Create the workspace from confirmed onboarding answers
  status [--month M]                               Inventory, gates and what is still needed
  month --month M                                  Open another month's session
  inspect --file F [--account A]                   Analyse a document (columns, questions / numbered text lines)
  extract --file F --account A --month M           Extract a document into the month
      CSV/XLSX: [--sheet S] [--document-type T] [--mapping override.json]
                [--date-format FMT --date-statement "…"] [--positive-means money_in|money_out --sign-statement "…"]
                [--use-posting-dates --posting-statement "…"] [--accept-balance-mismatch "…"]
                [--period-start D --period-end D (--period-evidence "text in file" | --period-statement "…")]
      PDF/text: --interpretation rows.json [--use-posting-dates --posting-statement "…"]
  source --month M --account A --action confirm_coverage|accept_gap|missing|no_activity|reopen --statement "…"
  sources-confirmed --month M --statement "…"      The user confirmed every source has been supplied
  classify --month M                               Current classification of every transaction (with IDs)
  suggest --input suggestions.json                 Store provisional interpreter classifications
  decide --input decisions.json                    Apply user decisions (each quotes the user)
  questions --month M                              Mandatory, interpreter and transaction-specific questions
  clarify --month M --input answers.json           Record answers (and add interpreter questions)
  preview --month M                                Complete itemised preview (recorded; prints its hash)
  approve --month M --preview-hash H --statement "…"   Approve the previewed month and write outputs
  reopen --month M --reason "…" --statement "…"   Start a draft revision of an approved month (the approved version stays official)
  cancel-revision --month M --statement "…"       Discard the draft revision; the approved version is unchanged
  export                                           Rebuild outputs and the workbook from the approved ledger
  history --file F.xlsx [--statement "…"] [--mapping m.json --labels l.json --default-account A]
                                                   Inspect / import a historical workbook`);
  },

  init() {
    if (existsSync(WS_FILE) && !args.force) fail(`A workspace already exists at ${WS_DIR}. Use another --workspace (or --force to replace it after the user confirms).`);
    const input = parseInput(onboardingInput, readJson(need("input")), "onboarding answers");
    const ws = createWorkspace(input, need("month"), now());
    save(ws);
    console.log(`✔ Workspace created at ${WS_DIR} for ${input.profile.alias} (${input.profile.baseCurrency}); session ${need("month")} opened with ${input.accounts.length} account(s).`);
  },

  month() {
    const ws = ensureMonth(load(), need("month"), now());
    save(ws);
    console.log(`✔ Session ${need("month")} is open.`);
  },

  status() {
    const ws = load();
    const months = opt("month") ? [opt("month")!] : Object.keys(ws.months).sort();
    const cur = ws.engine.profile.baseCurrency;
    console.log(`Profile: ${ws.engine.profile.name} · ${cur} · ${ws.engine.profile.timezone}`);
    console.log(`Approved months: ${Object.values(ws.engine.closures).filter((c) => c.state === "approved").map((c) => `${c.month} v${c.versions.at(-1)!.version}`).join(", ") || "none"}`);
    for (const month of months) {
      const s = ws.months[month];
      if (!s) fail(`No session for ${month}.`);
      const view = buildMonthView(ws.engine, month);
      const closure = ws.engine.closures[month];
      const official = closure?.versions.at(-1);
      console.log(`\n== ${month}: ${view.status}${s.kind === "historical_workbook" ? " (from historical workbook)" : ""} · ${view.transactions.length} transactions${official ? ` · official: approved v${official.version}${closure.state === "reopened" ? " — draft revision in progress (v" + official.version + " stays official until a revised preview is approved)" : ""}` : " · nothing official yet"}`);
      for (const item of Object.values(s.inventory)) {
        const a = ws.engine.accounts.find((x) => x.id === item.accountId);
        console.log(`  [${item.status}] ${a?.alias ?? item.accountId} (${item.accountId})${item.coverageStart ? ` ${item.coverageStart}–${item.coverageEnd}` : ""}${item.note ? ` — ${item.note}` : ""}`);
      }
      if (view.locked) continue;
      const g = gateStatus(ws, month);
      console.log(`  Source gate: ${g.sources.ok ? "✔" : "✖"}${g.sources.problems.map((p) => `\n    - ${p}`).join("")}`);
      console.log(`  Clarification gate: ${g.clarifications.ok ? "✔" : "✖"} (${g.clarifications.unanswered.length} unanswered, ${g.clarifications.generated.length} transaction-specific open)`);
      console.log(`  Previews shown: ${s.previews.length}${s.previews.length ? ` (latest v${s.previews.at(-1)!.version} ${s.previews.at(-1)!.hash})` : ""}`);
    }
  },

  async inspect() {
    const doc = await readDocument(need("file"));
    const ws = existsSync(WS_FILE) ? load() : null;
    const account = ws?.engine.accounts.find((a) => a.id === opt("account"));
    console.log(`File: ${doc.name} · ${doc.kind.toUpperCase()} · ${doc.bytes.length} bytes · sha256 ${doc.fingerprint}`);
    if (doc.kind === "pdf" || doc.kind === "text") {
      const pages = await textPages(doc);
      const total = pages.reduce((a, p) => a + p.lines.length, 0);
      if (total === 0) return void console.log("No extractable text — likely a scanned PDF. OCR is not supported; ask the user for a text-based export or the figures.");
      for (const p of pages) {
        console.log(`\n--- page ${p.page} (${p.lines.length} lines)`);
        for (const l of p.lines) console.log(`${String(l.line).padStart(3)} | ${l.text}`);
      }
      console.log(`\nInterpret these lines into an interpretation JSON (see references/data-schemas.md) citing page and line for every row; then run extract --interpretation.`);
      return;
    }
    for (const sheet of await tabularSheets(doc)) {
      const a = analyseTabular(sheet.rows, { country: ws?.engine.profile.country, accountKind: account?.kind, currency: account?.currency ?? ws?.engine.profile.baseCurrency ?? "USD", summaryRowIndices: sheet.summaryRowIndices });
      console.log(`\n=== ${sheet.name ? `Sheet “${sheet.name}”` : "Table"}: ${a.rowCount} readable rows, ${a.rowErrors.length} row errors; header at line ${a.suggestion.mapping.headerRow + 1}`);
      for (const c of a.columns) console.log(`  col ${c.index} “${c.header}” → ${c.role}  e.g. ${c.samples.slice(0, 3).map((s) => JSON.stringify(s)).join(", ")}`);
      console.log(`  Layout: ${a.suggestion.mapping.amountMode}; date format ${a.suggestion.mapping.dateFormat} (candidates ${a.suggestion.dateFormatCandidates.join(", ") || "none"}); positive means ${a.suggestion.mapping.positiveMeans}${a.suggestion.sign ? ` — ${a.suggestion.sign.reason}` : ""}`);
      if (a.periodFromRows) console.log(`  Rows span ${a.periodFromRows.start} – ${a.periodFromRows.end} (this does not prove statement coverage)`);
      if (a.questions.length) console.log(`  QUESTIONS FOR THE USER:\n${a.questions.map((q) => `   - ${q}`).join("\n")}`);
      for (const e of a.rowErrors.slice(0, 10)) console.log(`  row error ${e.rowRef}: ${e.message}`);
      console.log("  Preview:");
      for (const r of a.preview) console.log(`   ${r.txnDate} ${r.amountMinor < 0 ? "OUT" : "IN "} ${m(Math.abs(r.amountMinor), r.currency)} ${r.currency}  ${r.description}`);
    }
  },

  async extract() {
    let ws = load();
    const doc = await readDocument(need("file"));
    const month = need("month");
    const accountId = need("account");
    const t = now();
    const messages: string[] = [];
    if (doc.kind === "pdf" || doc.kind === "text") {
      const interpretation = parseInput(interpretedDocument, readJson(need("interpretation")), "document interpretation");
      const out = extractInterpreted(ws, {
        fileName: doc.name,
        fingerprint: doc.fingerprint,
        kind: doc.kind,
        pages: await textPages(doc),
        interpretation,
        accountId,
        month,
        usePostingDates: args["use-posting-dates"] ? { value: true, userStatement: need("posting-statement") } : undefined,
        now: t,
      });
      ws = out.ws;
      messages.push(...out.messages);
      if (out.document) messages.unshift(`✔ ${doc.name}: ${out.document.rowsRead} rows validated against their cited lines; ${out.document.imported} imported into ${month}.${out.document.statementTotals.map((s) => `\n  ${s.ok ? "✔" : "✖"} ${s.check}`).join("")}`);
    } else {
      const sheets = await tabularSheets(doc);
      const sheet = opt("sheet") ? sheets.find((s) => s.name === opt("sheet")) : sheets[0];
      if (!sheet) fail(`Sheet “${opt("sheet")}” not found. Sheets: ${sheets.map((s) => s.name).join(", ")}`);
      const out = extractTabular(ws, {
        fileName: doc.name,
        fingerprint: doc.fingerprint,
        kind: doc.kind as "csv" | "xlsx",
        sheet: doc.kind === "xlsx" ? sheet!.name : null,
        rows: sheet!.rows,
        summaryRowIndices: sheet!.summaryRowIndices,
        searchableText: sheet!.searchable,
        accountId,
        month,
        documentType: opt("document-type") ?? "statement",
        mappingOverride: opt("mapping") ? (readJson(opt("mapping")!) as object) : undefined,
        dateFormat: opt("date-format") ? { value: opt("date-format") as StatementDateFormat, userStatement: need("date-statement") } : undefined,
        positiveMeans: opt("positive-means") ? { value: opt("positive-means") as "money_in" | "money_out", userStatement: need("sign-statement") } : undefined,
        usePostingDates: args["use-posting-dates"] ? { value: true, userStatement: need("posting-statement") } : undefined,
        acceptBalanceMismatch: opt("accept-balance-mismatch") ? { value: true, userStatement: opt("accept-balance-mismatch")! } : undefined,
        period: opt("period-start") ? { start: need("period-start"), end: need("period-end"), evidence: opt("period-evidence"), userStatement: opt("period-statement") } : undefined,
        now: t,
      });
      ws = out.ws;
      messages.push(...out.messages);
      if (out.document) messages.unshift(`✔ ${doc.name}${out.document.sheet ? ` › ${out.document.sheet}` : ""}: ${out.document.rowsRead} rows read (balance check: ${out.document.balanceCheck}); ${out.document.imported} imported into ${month}.`);
    }
    save(ws);
    const item = ws.months[month].inventory[accountId];
    console.log([...messages, `Inventory for ${accountId}: ${item?.status}${item?.note ? ` — ${item.note}` : ""}`].join("\n"));
  },

  source() {
    const ws = updateInventory(load(), { month: need("month"), accountId: need("account"), action: need("action") as never, userStatement: need("statement"), now: now() });
    save(ws);
    const item = ws.months[need("month")].inventory[need("account")];
    console.log(`✔ ${need("account")}: ${item.status} — ${item.note}`);
  },

  "sources-confirmed"() {
    save(confirmSourceGate(load(), need("month"), need("statement"), now()));
    console.log("✔ Source collection confirmed by the user.");
  },

  classify() {
    const ws = load();
    const month = need("month");
    const view = buildMonthView(ws.engine, month);
    console.log(`${month}: ${view.transactions.length} transactions (ID · date · amount · account · description → classification [layer: source] reason)`);
    for (const v of view.transactions) {
      const c = v.classification;
      const s = ws.engine.suggestions?.[v.txn.id];
      console.log(`${v.txn.id} · ${v.txn.txnDate} · ${v.txn.amountMinor < 0 ? "-" : "+"}${m(Math.abs(v.txn.amountMinor), v.txn.currency)} ${v.txn.currency} · ${v.txn.accountId} · “${v.txn.description}”${v.txn.bankType ? ` [bank type: ${v.txn.bankType}]` : ""}${v.txn.bankCategory ? ` [bank category: ${v.txn.bankCategory}]` : ""}${v.txn.memo ? ` [memo: ${v.txn.memo}]` : ""}\n    → ${TYPE_LABELS[v.effectiveType]}${c.categoryId ? ` / ${c.categoryId}` : ""} [${layerOf(c.source)}: ${c.source}] ${c.reason}${s && c.source !== "ai_suggestion" ? `\n    (stored suggestion not applied: ${s.type}${s.categoryId ? ` / ${s.categoryId}` : ""})` : ""}`);
    }
  },

  suggest() {
    const input = parseInput(suggestionsInput, readJson(need("input")), "suggestions");
    const out = applySuggestions(load(), input, now());
    save(out.ws);
    console.log(`✔ ${out.messages.join("\n")}`);
  },

  decide() {
    const input = parseInput(decisionsInput, readJson(need("input")), "decisions");
    const out = applyDecisions(load(), input.decisions, now());
    save(out.ws);
    console.log(out.results.map((r) => `✔ ${r}`).join("\n"));
  },

  questions() {
    const ws = load();
    const month = need("month");
    const g = gateStatus(ws, month);
    const s = ws.months[month];
    console.log(`Mandatory / interpreter questions (${g.clarifications.unanswered.length} unanswered):`);
    const housingApplies = housingQuestionApplies(ws, month);
    for (const q of s.clarifications) {
      if (q.id === "mandatory:housing" && !housingApplies && !q.answer) {
        console.log(`  [not applicable] ${q.id}: no housing expenses are configured, the home is not shared and this month has no housing expense — not asked.`);
        continue;
      }
      console.log(`  [${q.answer ? "answered" : "OPEN"}] ${q.id}: ${q.question}${q.answer ? `\n      → “${q.answer}”` : ""}`);
    }
    console.log(`\nTransaction-specific questions (${g.clarifications.generated.length} open — each needs a user decision):`);
    for (const q of g.clarifications.generated) console.log(`  ${q.id}: ${q.question}\n      resolve with: ${q.resolveWith}`);
    if (!g.sources.ok) console.log(`\nSource gate open:\n${g.sources.problems.map((p) => `  - ${p}`).join("\n")}`);
  },

  clarify() {
    const input = parseInput(clarificationsInput, readJson(need("input")), "clarification answers");
    save(recordClarifications(load(), need("month"), input, now()));
    console.log(`✔ Recorded ${input.answers.length} answer(s) and ${input.add.length} new question(s).`);
  },

  preview() {
    let ws = load();
    const month = need("month");
    const p = buildPreview(ws, month, now());
    ws = recordPreview(ws, p);
    save(ws);
    const version = ws.months[month].previews.at(-1)!.version;
    const dir = join(WS_DIR, "previews");
    mkdirSync(dir, { recursive: true });
    const md = renderPreviewMarkdown(p, version);
    writeFileSync(join(dir, `${month}-v${version}.md`), md);
    writeFileSync(join(dir, `${month}-v${version}.json`), JSON.stringify(p, null, 2));
    console.log(md);
    console.log(`\nPreview v${version} saved to ${join(dir, `${month}-v${version}.md`)} · hash ${p.hash} · ${p.readyForApproval ? "READY for explicit approval" : "NOT ready"}`);
  },

  async approve() {
    const month = need("month");
    const ws = approveMonthFromPreview(load(), month, { previewHash: need("preview-hash"), userStatement: need("statement"), now: now() });
    save(ws);
    console.log(`✔ ${month} approved (version ${ws.engine.closures[month].versions.at(-1)!.version}). Writing official outputs…`);
    await exportOutputs(ws);
  },

  reopen() {
    const ws = reopenMonthWithReason(load(), need("month"), need("reason"), need("statement"), now());
    save(ws);
    const v = ws.engine.closures[need("month")].versions.at(-1)!.version;
    console.log(`✔ ${need("month")}: draft revision started. Approved v${v} remains the official record in every output until a revised preview is explicitly approved (it would become v${v + 1}). cancel-revision discards the draft.`);
  },

  "cancel-revision"() {
    const ws = cancelRevisionWithReason(load(), need("month"), need("statement"), now());
    save(ws);
    console.log(`✔ ${need("month")}: draft revision discarded. Approved v${ws.engine.closures[need("month")].versions.at(-1)!.version} is unchanged and official.`);
  },

  async export() {
    await exportOutputs(load());
  },

  async history() {
    let ws = load();
    const doc = await readDocument(need("file"));
    if (doc.kind !== "xlsx") fail("Historical workbooks must be .xlsx.");
    const grids = await readWorkbook(doc.bytes);
    if (isMoneyBhaiWorkbook(grids)) {
      if (!opt("statement")) return void console.log(`${doc.name} is a MoneyBhai consolidated workbook (sheets: ${grids.map((g) => g.name).join(", ")}). Its approved months can be restored exactly. Re-run with --statement "<user's confirmation>" to restore.`);
      const out = restoreMoneyBhaiWorkbook(ws, { fileName: doc.name, fingerprint: doc.fingerprint, sheets: grids, userStatement: need("statement"), accountMap: opt("account-map") ? (readJson(opt("account-map")!) as Record<string, string>) : undefined, now: now() });
      save(out.ws);
      console.log(`✔ Restored ${out.restoredMonths.join(", ") || "no months"}.${out.skippedMonths.map((s) => `\n  skipped ${s.month}: ${s.reason}`).join("")}${out.createdCategories.length ? `\n  categories recreated from the workbook: ${out.createdCategories.join(", ")}` : ""}\nThe original file was not modified.`);
      return;
    }
    const all = grids.map(sheetRows).filter((s) => s.rows.length > 1);
    const sigOf = (rows: string[][]) => normaliseHeaders(rows[detectHeaderRow(rows)] ?? []).join("|");
    const tabular = all.filter((s) => looksTabular(s.rows));
    const chosen = opt("sheets") ? opt("sheets")!.split(",").map((n) => n.trim()) : null;
    const first = opt("sheet") ? all.find((s) => s.name === opt("sheet")) : chosen ? all.find((s) => s.name === chosen[0]) : tabular[0];
    if (!first) fail(`No transaction table found. Sheets: ${all.map((s) => s.name).join(", ")}. Pass --sheet NAME.`);
    const sheets = chosen ? all.filter((s) => chosen.includes(s.name)) : tabular.filter((s) => sigOf(s.rows) === sigOf(first!.rows));
    if (chosen && sheets.length !== chosen.length) fail(`Unknown sheet in --sheets. Sheets: ${all.map((s) => s.name).join(", ")}`);
    if (!opt("mapping")) {
      const mapping = suggestHistoricalMapping(first!.rows);
      const labels = suggestLabelMaps(sheets, mapping, { categories: ws.engine.categories, accounts: ws.engine.accounts, typeLabels: TYPE_LABELS });
      const dir = join(WS_DIR, "history");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${doc.name}.mapping.json`), JSON.stringify(mapping, null, 2));
      writeFileSync(join(dir, `${doc.name}.labels.json`), JSON.stringify(labels, null, 2));
      console.log(`${doc.name}: generic workbook.`);
      for (const sh of all) console.log(`  “${sh.name}”: ${sh.rows.length} rows · ${looksTabular(sh.rows) ? "transaction table" : "not a transaction table (summary or notes — not imported)"} · headers: ${(sh.rows[detectHeaderRow(sh.rows)] ?? []).filter(Boolean).join(" | ")}`);
      console.log(`Sheets that would be imported: ${sheets.map((x) => `“${x.name}”`).join(", ")} (choose others with --sheets "A,B").`);
      const amountCols = [mapping.base.amountColumn, mapping.base.debitColumn, mapping.base.creditColumn].filter((c): c is number => c !== null);
      const computed = sheets.flatMap((sh) => [...(sh.formulaCells ?? new Map<number, ReadonlyMap<number, string>>())].filter(([r, cols]) => r > mapping.base.headerRow && !sh.summaryRowIndices.has(r) && amountCols.some((c) => cols.has(c))).map(([r, cols]) => {
        const c = amountCols.find((k) => cols.has(k))!;
        return `“${sh.name}” Excel row ${r + 1}: =${cols.get(c)} → ${sh.rows[r]?.[c] ?? ""}`;
      }));
      if (computed.length) console.log(`Transaction rows whose amount is a formula (${computed.length}) — imported with the formula in their provenance; a result that is not a whole number of minor units needs the user's exact amount (confirmedAmounts):\n  ${computed.slice(0, 40).join("\n  ")}${computed.length > 40 ? `\n  … and ${computed.length - 40} more` : ""}`);
      console.log(`Suggested mapping and label maps written to ${dir}. Review EVERY column role and label (types, categories, accounts, personal-share column) with the user, then re-run with --mapping, --labels, --default-account and --statement.\nImported months become drafts: each needs a preview and the user's explicit approval. The original workbook is never edited (its own layout is not reproduced — pending).`);
      return;
    }
    const out = importGenericHistory(ws, { fileName: doc.name, fingerprint: doc.fingerprint, sheets, mapping: readJson(need("mapping")) as HistoricalMapping, labels: readJson(need("labels")) as LabelMaps, defaultAccountId: need("default-account"), userStatement: need("statement"), now: now() });
    ws = out.ws;
    save(ws);
    console.log(`✔ Imported ${out.imported} rows from ${sheets.map((x) => `“${x.name}”`).join(", ")} as draft months: ${out.months.map((d) => `${d.month} (${d.openIssues} open items)`).join(", ") || "none"}.\nNothing is official yet: run preview for each month, show it, and approve only on the user's explicit approval.${out.errors.map((e) => `\n  ${e}`).join("")}`);
    if (out.computedAmounts.length) console.log(`ℹ ${out.computedAmounts.length} amount(s) were computed by workbook formulas (kept; the formula is in each row's provenance):${out.computedAmounts.map((c) => `\n  “${c.sheet}” Excel row ${c.excelRow}: =${c.formula}`).join("")}`);
    if (out.confirmedAmounts.length) console.log(`ℹ ${out.confirmedAmounts.length} amount(s) used as confirmed by the user:${out.confirmedAmounts.map((c) => `\n  “${c.sheet}” Excel row ${c.excelRow}: cell ${c.cellValue} → ${c.amount}`).join("")}`);
  },
};

async function exportOutputs(ws: Workspace) {
  const model = buildOfficialModel(ws, now());
  if (model.months.length === 0) fail("No approved months yet — nothing official to export.");
  const failed = model.validation.filter((v) => !v.ok);
  if (failed.length) fail(`Validation failed; no outputs written:\n${failed.map((f) => `- ${f.check}: expected ${f.expected}, got ${f.actual}`).join("\n")}`);
  const dir = join(WS_DIR, "outputs");
  const outputs = buildOutputs(ws, model);
  const bytes = await buildConsolidatedWorkbook(ws, model);
  const checks = await validateConsolidatedWorkbook(bytes, model);
  const bad = checks.filter((c) => !c.ok);
  if (bad.length) fail(`The generated workbook failed validation; nothing was written:\n${bad.map((c) => `- ${c.check}: expected ${c.expected}, got ${c.actual}`).join("\n")}`);
  // Earlier official outputs are archived, never overwritten.
  if (existsSync(dir) && readdirSync(dir).some((f) => f !== "archive")) {
    const archive = join(dir, "archive", model.generatedAt.replace(/[:.]/g, "-"));
    mkdirSync(archive, { recursive: true });
    for (const f of readdirSync(dir)) {
      if (f === "archive") continue;
      cpSync(join(dir, f), join(archive, f));
      rmSync(join(dir, f));
    }
  }
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(outputs)) writeFileSync(join(dir, name), JSON.stringify(content, null, 2));
  const safeAlias = ws.engine.profile.id.replace(/[^a-z0-9-]/gi, "-");
  const xlsx = join(dir, `MoneyBhai-${safeAlias}.xlsx`);
  writeFileSync(xlsx, bytes);
  writeFileSync(join(dir, "workbook-validation.json"), JSON.stringify(checks, null, 2));
  const L = model.lifetime;
  const revising = model.months.filter((x) => x.revisionInProgress).map((x) => `${x.month} (approved v${x.version} reported)`);
  if (revising.length) console.log(`ℹ Draft revisions in progress — their approved versions remain official: ${revising.join(", ")}`);
  console.log(`✔ Outputs written to ${dir}: ${Object.keys(outputs).join(", ")}, ${basename(xlsx)}`);
  console.log(`✔ Workbook re-opened and validated: ${checks.length}/${checks.length} checks passed; model validation ${model.validation.length}/${model.validation.length}.`);
  console.log(`Approved months: ${model.months.map((x) => `${x.month} v${x.version}`).join(", ")} · Lifetime income ${m(L.incomeMinor, model.currency)} · expenditure ${m(L.expensesMinor, model.currency)} · net savings ${m(L.netSavingsMinor, model.currency)} ${model.currency}`);
}

const run = commands[command];
if (!run) fail(`Unknown command "${command}". Run: npm run skill -- help`);
try {
  await run();
} catch (error) {
  fail((error as Error).message);
}
