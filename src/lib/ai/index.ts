/**
 * MoneyBhai runtime AI — provider-independent, server-side intelligence for
 * the deployed application. Deterministic engine stays authoritative.
 */
export * from "./types";
export * from "./config";
export * from "./providers";
export * from "./privacy";
export * from "./operations";
export * from "./runtime";
export * from "./assist";
export * from "./demo-datasets";
export { demoWorkspace, runDemoOperation } from "./demo";
export * from "./remote";
export * from "./result";
export * from "./diagnostics";
export * from "./statement-schema";
export * from "./transaction-classification";
export * from "./classification-assist";
export { APPROVED_CLASSIFICATION_FIXTURES, APPROVED_PROFILE_CONTEXTS } from "./approved-classification.generated";
export { APPROVED_FIXTURES, APPROVED_FIXTURE_SHA256 } from "./approved-fixtures.generated";
