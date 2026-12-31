import type { Validation } from './history.ts';
import type { Bounds, History, Scenario } from './types.ts';

function label(name: string) {
  return /^[\w.-]+$/u.test(name) ? name : JSON.stringify(name);
}

export function mismatch({ steps }: Scenario, observation: number, outcome: string | undefined) {
  const step = steps[observation - 1];
  const subject = step ? label(step.command.name) : 'initial state';
  const sequence = steps.map(({ command, control }) =>
    control === null ? label(command.name) : `${label(command.name)} [${label(control)}]`,
  );
  const reported = outcome === undefined ? '' : ` Reported outcome: ${label(outcome)}.`;
  return `${subject} mismatch at observation ${observation}.${reported}\nSequence: ${sequence.join(' → ')}`;
}

interface Suite {
  readonly _tag: string;
  readonly gaps: ReadonlyArray<string>;
  readonly generation?: { readonly bounds: Bounds };
  readonly cases: ReadonlyArray<{
    readonly status: string;
    readonly scenario: Scenario;
    readonly history?: History;
    readonly validation?: Validation;
  }>;
}

// Rust formats the verdict separately; the TypeScript assertion supplies its own prefix.
export function caseDiagnostic({ _tag, cases, generation, gaps }: Suite, detail: string, prefix = '') {
  const status = _tag === 'InvalidInput' ? 'Error' : _tag;
  const index = cases.findIndex(c => c.status === status);
  const result = cases[index];
  const lines = [];
  if (result) {
    const position = `${index + 1} of ${cases.length} (${generation ? 'generated' : 'supplied'})`;
    if (result.validation?._tag === 'Mismatch') {
      const at = result.validation.index;
      const outcome = result.history?.attempts[at - 1]?.outcome;
      lines.push(`Case ${position}: ${mismatch(result.scenario, at, outcome)}`);
    } else if (result.validation?._tag === 'Inconclusive' && result.validation.stop.reason === 'timeout') {
      lines.push(`Case ${position}: ${prefix}history check timed out. Consider increasing timeoutMs.`);
    } else {
      lines.push(`Case ${position}: ${prefix}${detail}`);
    }
  } else if ((_tag === 'Incomplete' || _tag === 'Inconclusive') && gaps.length) {
    // Gaps can precede a later driver or checker failure. Only summarize them for a suite-wide stop.
    lines.push(`${prefix}${gaps.join('\n')}`);
  } else {
    lines.push(prefix + detail);
  }
  // A failed preflight may have prepared only a prefix of the supplied cases.
  if (result || _tag === 'Incomplete') {
    const skipped = cases.filter(c => c.status === 'Unattempted').length;
    if (skipped) {
      lines.push(`${skipped} ${skipped === 1 ? 'case' : 'cases'} not attempted.`);
    }
  }
  if (generation) {
    const { maxCommands, maxCases, endOn } = generation.bounds;
    const filter = endOn ? `, endOn=[${endOn.map(label).join(', ')}]` : '';
    lines.push(`Scope: maxCommands=${maxCommands}, maxCases=${maxCases}${filter}.`);
  }
  return lines.join('\n');
}
