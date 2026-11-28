import { z } from "zod";
import { STATEMENT_DATE_FORMATS } from "@/lib/dates";
import { isCurrencyCode } from "@/lib/money";

/**
 * Zod schemas for the synthetic fixture manifest (fixtures/synthetic/manifest.json).
 * The same shapes are reused by demo mode in Build 1.
 */

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");
const currency = z.string().refine(isCurrencyCode, "Expected an ISO 4217 currency code");
const decimal = z.string().regex(/^-?\d+\.\d{2}$/, "Expected a plain decimal with 2 places");

export const fixtureSetSchema = z.enum(["demo", "acceptance"]);

export const accountKindSchema = z.enum([
  "bank",
  "credit_card",
  "debit_card",
  "forex_card",
  "wallet",
  "savings",
  "investment",
  "loan",
  "cash",
]);

export const statementFormatSchema = z.object({
  description: z.string().min(1),
  delimiter: z.enum([",", ";", "\t"]),
  columns: z.array(z.string().min(1)).min(3),
  dateFormat: z.enum(STATEMENT_DATE_FORMATS),
  decimalSeparator: z.enum([".", ","]),
  amountConvention: z.enum(["separate-debit-credit", "signed-positive-is-debit", "signed-negative-is-debit"]),
});

export const manifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    synthetic: z.literal(true),
    notice: z.string().includes("SYNTHETIC"),
    generatedBy: z.string(),
    profiles: z.array(
      z.object({
        id: z.string().min(1),
        fixtureSet: fixtureSetSchema,
        name: z.string().min(1),
        profileName: z.string().min(1),
        baseCurrency: currency,
        country: z.string().length(2),
        timezone: z.string().min(1),
        livingArrangement: z.string(),
      }),
    ),
    accounts: z.array(
      z.object({
        id: z.string().min(1),
        profileId: z.string().min(1),
        alias: z.string().min(1),
        kind: accountKindSchema,
        currency,
        // Only the last four digits are ever stored — never full account or card numbers.
        last4: z.string().regex(/^\d{4}$/),
        format: z.string().nullable(),
      }),
    ),
    formats: z.record(z.string(), statementFormatSchema),
    files: z.array(
      z.object({
        path: z.string().regex(/^(demo|acceptance)\/[a-z0-9-]+\.csv$/),
        fixtureSet: fixtureSetSchema,
        accountId: z.string(),
        format: z.string(),
        period: z.object({ start: isoDate, end: isoDate }),
        rows: z.number().int().positive(),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
        openingBalance: decimal.optional(),
        closingBalance: decimal.optional(),
      }),
    ),
    scenarios: z.array(
      z.object({
        id: z.string().min(1),
        fixtureSet: fixtureSetSchema,
        title: z.string().min(1),
        expectedHandling: z.string().min(1),
        refs: z.array(z.object({ file: z.string(), row: z.number().int().positive() })),
      }),
    ),
  })
  .superRefine((manifest, ctx) => {
    const accountIds = new Set(manifest.accounts.map((a) => a.id));
    const profileIds = new Set(manifest.profiles.map((p) => p.id));
    const filePaths = new Set(manifest.files.map((f) => f.path));
    for (const account of manifest.accounts) {
      if (!profileIds.has(account.profileId)) ctx.addIssue({ code: "custom", message: `Account ${account.id} has unknown profile` });
      if (account.format && !(account.format in manifest.formats)) {
        ctx.addIssue({ code: "custom", message: `Account ${account.id} uses unknown format ${account.format}` });
      }
    }
    for (const file of manifest.files) {
      if (!accountIds.has(file.accountId)) ctx.addIssue({ code: "custom", message: `${file.path} has unknown account` });
      if (!(file.format in manifest.formats)) ctx.addIssue({ code: "custom", message: `${file.path} has unknown format` });
      if (file.period.start > file.period.end) ctx.addIssue({ code: "custom", message: `${file.path} has an inverted period` });
    }
    for (const scenario of manifest.scenarios) {
      for (const ref of scenario.refs) {
        if (!filePaths.has(ref.file)) ctx.addIssue({ code: "custom", message: `Scenario ${scenario.id} references unknown file` });
      }
    }
    if (new Set(manifest.scenarios.map((s) => s.id)).size !== manifest.scenarios.length) {
      ctx.addIssue({ code: "custom", message: "Scenario ids must be unique" });
    }
  });

export type FixtureManifest = z.infer<typeof manifestSchema>;

const minor = z.number().int();

export const acceptanceExpectedSchema = z.object({
  schemaVersion: z.literal(1),
  synthetic: z.literal(true),
  profileId: z.string(),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  currency,
  userDecisions: z.array(z.object({ scenario: z.string(), decision: z.string() }).passthrough()).min(1),
  expected: z.object({
    categoryExpensesMinor: z.object({
      food: minor,
      transport: minor,
      shopping: minor,
      household: minor,
      rent: minor,
      miscellaneous: minor,
    }),
    totalExpensesMinor: minor,
    totalIncomeMinor: minor,
    netSavingsMinor: minor,
    savingsRatePercent: z.number(),
    investmentContributionsMinor: minor,
    outstandingReceivablesMinor: minor,
    outstandingPayablesMinor: minor,
    creditCardRepaymentSpendingMinor: z.literal(0),
    reimbursementIncomeMinor: z.literal(0),
  }),
  invariants: z.array(z.string()).min(1),
});

export type AcceptanceExpected = z.infer<typeof acceptanceExpectedSchema>;
