import { Cases } from 'fudokit/testing';

// Leave return types inferred: a downstream package must be able to emit and read these declarations.
export const partialModel = (error: Cases.ModelCheckError) => error.partial;
export const partialHistory = (error: Cases.HistoryCheckError) => error.partial;
export const fullEvidence = (error: Cases.HistoryCheckError) => error.partial.full.evidence;
export const fullArtifacts = (error: Cases.HistoryCheckError) => error.partial.full.evidence.artifacts;
export const fairness = (error: Cases.ModelCheckError) => error.partial.progress[0]?.fairness;
export const provider = (error: Cases.HistoryCheckError) =>
  error.partial.full.evidence._tag === 'Tlc' ? error.partial.full.evidence : undefined;
export const modelTrace = (error: Cases.ModelCheckError) =>
  'trace' in error.partial.safety ? error.partial.safety.trace : undefined;
export const loop = (error: Cases.ModelCheckError) =>
  'loop' in error.partial.safety ? error.partial.safety.loop : undefined;
export const wire = Cases.parse('{}');
export const steps = (scenario: Cases.Scenario) => scenario.steps;
export const attempts = (history: Cases.History) => history.attempts;
export const commands = (scenario: Cases.Scenario) => scenario.steps.map(step => step.command);
export const observations = (history: Cases.History) => history.attempts.map(attempt => attempt.observed);
export const diagnostics = (validation: Cases.Validation) => validation.diagnostics;
export const timeout = (validation: Cases.Validation) =>
  validation._tag === 'Inconclusive' ? validation.stop : undefined;
export const mismatches = (report: Cases.Report) =>
  report.cases.flatMap(({ validation }) => (validation?._tag === 'Mismatch' ? [validation] : []));
export const failure = (error: Cases.CaseError) => error.report;
export const wrap = (report: Cases.Report) => ({ report, model: report.model });
export const evidence = (v: Cases.Validation) => v.full.evidence;
export const queryEvidence = (q: Cases.QueryObservation) => q.evidence;
export const diagnosticEvidence = (d: Cases.Diagnostic) => d.result.evidence;
export const paths = (e: Cases.ModelEvidence) => e.paths;
export const closingEdge = (e: Cases.ModelEvidence) => e.loop;
export const progress = (r: Cases.Report) => r.model?.progress;
export const artifacts = (q: Cases.QueryObservation) => q.evidence.artifacts;
export const tlc = (q: Cases.QueryObservation) => (q.evidence._tag === 'Tlc' ? q.evidence : undefined);
export const tlaTs = (q: Cases.QueryObservation) => (q.evidence._tag === 'TlaTs' ? q.evidence : undefined);
