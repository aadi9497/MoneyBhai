import rawManifest from "../../../fixtures/synthetic/manifest.json";
import { manifestSchema } from "./schema";

/** Parsed at build time — an invalid manifest fails the build rather than rendering bad data. */
export const fixtureManifest = manifestSchema.parse(rawManifest);

export interface AccountFixtureSummary {
  id: string;
  alias: string;
  kind: string;
  currency: string;
  last4: string;
  statements: number;
  rows: number;
  months: string[];
}

export function demoAccountSummaries(): AccountFixtureSummary[] {
  return fixtureManifest.accounts
    .filter((account) => account.profileId === "demo-sam")
    .map((account) => {
      const files = fixtureManifest.files.filter((f) => f.accountId === account.id);
      return {
        id: account.id,
        alias: account.alias,
        kind: account.kind,
        currency: account.currency,
        last4: account.last4,
        statements: files.length,
        rows: files.reduce((sum, f) => sum + f.rows, 0),
        months: files.map((f) => f.period.start.slice(0, 7)),
      };
    });
}

export const demoScenarioCount = () => fixtureManifest.scenarios.filter((s) => s.fixtureSet === "demo").length;
