import { CheckerError } from './Checker.ts';
import type { Instance, ActionOf, StateOf } from './model/builder.ts';
import { build, modelOf } from './model/builder.ts';
import { resolveInstance } from './model/projection.ts';
import type { Boundary, Conformance, Outcomes } from './model/projection.ts';
import { InputError } from './Schema.ts';
import type { Report as ModelReport } from './Spec.ts';
import { execute } from './testing/driver.ts';
import type { Driver, RuntimeDriver, CapabilitiesOf, ControlsOf, Outcome } from './testing/driver.ts';
import { generateCases } from './testing/generate.ts';
import type { Generation } from './testing/generate.ts';
import { validateHistory } from './testing/history.ts';
import type { Validation } from './testing/history.ts';
import { caseDiagnostic } from './testing/mismatch.ts';
import type { Bounds as ResolvedBounds, Capabilities, History, Scenario } from './testing/types.ts';
import { canonical, identity, ObservationError, prepare, readHistory } from './testing/wire.ts';
import { diagnostic as modelDiagnostic } from './verification/assert.ts';
import { checkModel } from './verification/check.ts';
import type { RunOptions } from './verification/check.ts';
import { typed } from './verification/traces.ts';

export type { Driver, Generation, Validation, History, Scenario, ModelReport };
// Keep inferred suites nameable when the projection is imported from a separate model file.
export type { Conformance, Instance, ResolvedBounds, RunOptions };
export type { Domain, FieldOutput } from './Schema.ts';
export type { Json, Path } from './canonical.ts';
export type { Evidence, Loop, QueryObservation, Step } from './Checker.ts';
export type { Fairness, Scalar } from './model/nodes.ts';
export type { TlaTsEvidence } from './tla-ts/evidence.ts';
export type { Artifacts } from './tla/compile.ts';
export type { TlcEvidence } from './tlc/evidence.ts';
export { HistoryCheckError } from './testing/history.ts';
export type { Diagnostic } from './testing/history.ts';
export { ModelCheckError } from './verification/check.ts';
export type { ModelChecks } from './verification/check.ts';
export type { Finding, Progress, Reachability } from './verification/report.ts';
export type { Attempt, Control, Input, Request, Search } from './testing/types.ts';
export type { ModelEvidence } from './testing/wire.ts';
export { canonical, parse, scenarioId, modelEvidence, readModelEvidence } from './testing/wire.ts';

export type { CapabilitiesOf };
export type { Context, SessionOf } from './testing/driver.ts';

type For<I extends Instance> = Conformance<Awaited<ReturnType<typeof build<I>>>>;
type Source = Scenario | string | Uint8Array;
type Goals<P extends Conformance> = {
  [K in keyof Outcomes<P> & string]: Outcome<K, Outcomes<P>[K]>;
}[keyof Outcomes<P> & string];

/** Generation limits. The case budget defaults to 32; exceeding it never passes a partial suite. */
export type Bounds<P extends Conformance = Conformance> = {
  readonly maxCommands: number;
  readonly maxCases?: number;
  readonly endOn?: ReadonlyArray<string extends Goals<P> ? string : [Goals<P>] extends [never] ? string : Goals<P>>;
};

type Plan<P extends Conformance = Conformance> = Bounds<P> & { readonly cases?: never };
type Replay = {
  readonly cases: ReadonlyArray<Source>;
  readonly maxCommands?: never;
  readonly maxCases?: never;
  readonly endOn?: never;
};
type Select<P extends Conformance = Conformance> = Plan<P> | Replay;
type Options<I extends Instance> = RunOptions & {
  readonly projection: For<I> & Conformance<I>;
  readonly driver: Capabilities;
};
type External = { readonly scenario: Source; readonly history: History | string | Uint8Array };

export interface Result {
  readonly scenario: Scenario;
  readonly status: 'Unattempted' | 'Error' | 'Cancelled' | Validation['_tag'];
  readonly history?: History;
  readonly validation?: Validation;
}

interface SuiteEvidence<I extends Instance> {
  model?: ModelReport<I>;
  generation?: Generation;
}

// Keep inferred reports nameable without exposing the model builder's generic defaults.
export type AnyInstance = Instance;

export interface Report<I extends Instance = AnyInstance> extends Readonly<SuiteEvidence<I>> {
  readonly _tag:
    | 'Passed'
    | 'Mismatch'
    | 'Incomplete'
    | 'Inconclusive'
    | 'ModelFailed'
    | 'InvalidInput'
    | 'Error'
    | 'Cancelled';
  readonly scenarios: ReadonlyArray<Scenario>;
  readonly cases: ReadonlyArray<Result>;
  readonly queries: Readonly<{ model: number; generation: number; history: number; localization: number }>;
  readonly gaps: ReadonlyArray<string>;
  readonly cause?: unknown;
}

function checkCapabilities(boundary: Boundary, driver: Capabilities) {
  const requiredAims = new Map<string, string>();
  for (const [name, choices] of Object.entries(driver.inputs ?? {})) {
    if (!boundary.payloads.includes(name) || !Array.isArray(choices) || !choices.length) {
      throw new InputError([{ path: ['inputs', name], message: 'Expected choices for a payload command' }]);
    }
  }
  for (const [name, control] of Object.entries(driver.controls ?? {})) {
    const path = ['controls', name];
    const { command, aim, attempts, required = true } = control;
    if (!name || !Object.hasOwn(boundary.outcomes, command)) {
      throw new InputError([{ path, message: 'Expected a named control on a projected command' }]);
    }
    const allowed = boundary.outcomes[command];
    if (aim !== undefined && !(allowed === 'atomic' ? aim === command : allowed?.includes(aim))) {
      throw new InputError([{ path: [...path, 'aim'], message: 'Unknown completion for this command' }]);
    }
    if (
      !Array.isArray(attempts) ||
      !attempts.length ||
      attempts.some((n: number) => !Number.isSafeInteger(n) || n < 1)
    ) {
      throw new InputError([{ path: [...path, 'attempts'], message: 'Expected positive attempt positions' }]);
    }
    if (required && aim !== undefined) {
      requiredAims.set(name, aim);
    }
  }
  return requiredAims;
}

function authorize(scenario: Scenario, driver: Capabilities, gaps: Array<string>) {
  for (const [index, { command, control }] of scenario.steps.entries()) {
    const { name } = command;
    const path = ['steps', index];
    if (Object.hasOwn(command, 'payload')) {
      const choices = driver.inputs && Object.hasOwn(driver.inputs, name) ? driver.inputs[name] : undefined;
      if (!choices?.some(input => canonical(input) === canonical(command.payload))) {
        throw new InputError([
          { path: [...path, 'command', 'payload'], message: 'Request not authorized by driver inputs' },
        ]);
      }
    }
    if (control !== null) {
      const spec = driver.controls && Object.hasOwn(driver.controls, control) ? driver.controls[control] : undefined;
      if (spec?.command !== name || !spec.attempts.includes(index + 1)) {
        throw new InputError([{ path: [...path, 'control'], message: 'Control not authorized for this attempt' }]);
      }
      if (!driver.supportedControls?.includes(control)) {
        gaps.push(`Unsupported control: ${control}`);
      }
    }
  }
}

export type Exchange = (scenario: string, signal: AbortSignal) => Promise<string | Uint8Array>;
type Preflight = (scenarios: ReadonlyArray<string>) => void | Promise<void>;
export type ExternalSuite<I extends Instance = AnyInstance> = (
  exchange: Exchange,
  options?: {
    readonly cases?: ReadonlyArray<string>;
    readonly signal?: AbortSignal;
    readonly preflight?: Preflight;
  },
) => Promise<Report<I>>;

type Operation =
  | ({
      readonly kind: 'external';
      readonly driver: Capabilities;
      readonly exchange: Exchange;
      readonly preflight: Preflight | undefined;
    } & Select)
  | ({ readonly kind: 'check'; readonly driver: RuntimeDriver } & Select)
  | ({ readonly kind: 'generate'; readonly driver: Capabilities } & Select)
  | ({ readonly kind: 'validate'; readonly driver: Capabilities } & External);

async function run<I extends Instance>(args: [] | [I], options: Options<I> & Operation): Promise<Report<I>> {
  const { checker, projection, driver, timeoutMs, signal = new AbortController().signal } = options;
  const queries = { model: 0, generation: 0, history: 0, localization: 0 };
  const cases: Array<Result> = [];
  const gaps: Array<string> = [];
  const evidence: SuiteEvidence<I> = {};
  const report = (_tag: Report<I>['_tag']): Report<I> => ({
    _tag,
    ...evidence,
    scenarios: cases.map(result => result.scenario),
    cases,
    queries,
    gaps,
  });
  function count(kind: keyof typeof queries): RunOptions {
    return {
      timeoutMs,
      signal,
      checker: {
        run(artifacts, settings) {
          queries[kind]++;
          if (kind === 'history') {
            kind = 'localization';
          }
          return checker.run(artifacts, settings);
        },
      },
    };
  }

  let active: Result | undefined;
  let index = 0;
  try {
    signal.throwIfAborted();
    if (typeof checker?.run !== 'function') {
      throw new InputError([{ path: ['checker'], message: 'Supply an explicit checker' }]);
    }
    const selection = select(options);
    const instance = resolveInstance<I>(projection, args);
    const built = await build(instance, { signal });
    const model = modelOf(built);
    const boundary = await projection(built);
    const pendingAims = checkCapabilities(boundary, driver);
    const id = identity(built, boundary, driver.revision);
    const raw = await checkModel(model, count('model'));
    evidence.model = typed<StateOf<I>, ActionOf<I>>(model, raw);
    if (raw._tag !== 'Passed') {
      return report(raw._tag === 'Inconclusive' ? 'Inconclusive' : 'ModelFailed');
    }

    let sources: ReadonlyArray<Source>;
    if ('cases' in selection) {
      sources = selection.cases;
    } else {
      const generation = await generateCases(
        model,
        boundary,
        driver,
        selection.bounds,
        count('generation'),
        raw.reachability,
      );
      evidence.generation = generation;
      gaps.push(...generation.gaps);
      sources = generation.sequences.map(steps => ({ format: 'scenario/1', ...id, steps }));
    }

    // Validate and authorize the entire suite before opening even the first session.
    const plans = [];
    for (const source of sources) {
      signal.throwIfAborted();
      const plan = await prepare(source, id, boundary, signal);
      authorize(plan.scenario, driver, gaps);
      plans.push(plan);
      cases.push({ status: 'Unattempted', scenario: plan.scenario });
    }
    signal.throwIfAborted();
    if (evidence.generation?._tag === 'Inconclusive') {
      return report('Inconclusive');
    }
    if (!plans.length || gaps.length || evidence.generation?._tag === 'Incomplete') {
      return report('Incomplete');
    }
    if (options.kind === 'generate') {
      return report('Passed');
    }

    if (options.kind === 'external') {
      await options.preflight?.(plans.map(plan => canonical(plan.scenario)));
    }
    for (const plan of plans) {
      signal.throwIfAborted();
      const { scenario } = plan;
      active = { scenario, status: 'Error' };
      let history: History;
      if (options.kind === 'check') {
        history = await execute(options.driver, plan, boundary, signal);
      } else {
        const data =
          options.kind === 'validate' ? options.history : await options.exchange(canonical(scenario), signal);
        signal.throwIfAborted();
        history = await readHistory(data, scenario, boundary);
      }
      active = { ...active, history };
      const validation = await validateHistory(model, boundary, history, count('history'));
      cases[index++] = { scenario, history, validation, status: validation._tag };
      active = undefined;
      switch (validation._tag) {
        case 'Matched':
          break;
        case 'Mismatch':
          return report('Mismatch');
        case 'Inconclusive':
          return report('Inconclusive');
        case 'Unavailable':
          gaps.push(`Case ${index}, request ${validation.index} unavailable on observed branch`);
          break;
      }
      // An unavailable request still has a verified prefix. Never credit its unverified suffix.
      for (const { attempt, fired, outcome } of history.attempts) {
        if (validation._tag === 'Unavailable' && attempt >= validation.index) {
          break;
        }
        if (fired !== null && pendingAims.get(fired) === outcome) {
          pendingAims.delete(fired);
        }
      }
    }
    // Only generated executions promise coverage. An explicit replay checks just its supplied history.
    if (evidence.generation) {
      for (const [name, aim] of pendingAims) {
        gaps.push(`No verified attempt with control ${name} produced ${aim}`);
      }
    }
    return report(gaps.length ? 'Incomplete' : 'Passed');
  } catch (error) {
    if (active) {
      cases[index] = { ...active, status: signal.aborted ? 'Cancelled' : 'Error' };
    }
    const tag = signal.aborted
      ? 'Cancelled'
      : error instanceof Error && (error.name === 'InputError' || error.name === 'InvalidModel')
        ? 'InvalidInput'
        : 'Error';
    return { ...report(tag), cause: error };
  }
}

// Copy the case list or generation limits before asynchronous work. Preflight decodes each source.
function select(options: Operation): { cases: ReadonlyArray<Source> } | { bounds: ResolvedBounds } {
  if (options.kind === 'validate') {
    return { cases: [options.scenario] };
  }
  if (options.cases === undefined) {
    return { bounds: bounds(options) };
  }
  if (options.kind === 'generate') {
    throw new InputError([{ path: ['cases'], message: 'Generation does not accept replay inputs' }]);
  }
  if (
    !Array.isArray(options.cases) ||
    !options.cases.length ||
    options.maxCommands !== undefined ||
    options.maxCases !== undefined ||
    options.endOn !== undefined
  ) {
    throw new InputError([{ path: ['cases'], message: 'Supply a nonempty cases list without generation bounds' }]);
  }
  return { cases: Array.from<Source>(options.cases) };
}

function bounds({ maxCommands, maxCases = 32, endOn }: Bounds): ResolvedBounds {
  if (maxCommands === undefined) {
    throw new InputError([{ path: ['maxCommands'], message: 'Supply a command limit or explicit cases' }]);
  }
  if (endOn === undefined) {
    return { maxCommands, maxCases };
  }
  if (!Array.isArray(endOn)) {
    throw new InputError([{ path: ['endOn'], message: 'Expected a list of projected outcomes' }]);
  }
  return { maxCommands, maxCases, endOn: Object.freeze(Array.from<string>(endOn)) };
}

type InstanceArgs<I, P extends Conformance> = [P] extends [() => Promise<Boundary>]
  ? [] | [instance: I]
  : [instance: I];
type Run<P extends Conformance> = RunOptions & Select<P>;
type Adapter<P extends Conformance> = { readonly driver: CapabilitiesOf<P> };
type Generate<P extends Conformance> = RunOptions & Adapter<P> & Plan<P>;

export interface Suite<I extends Instance, P extends Conformance> {
  /** Generate bounded scenarios or execute exactly the supplied inputs. */
  readonly check: (options: Run<P>, ...args: InstanceArgs<I, P>) => Promise<Report<I>>;
  /** Require a pass. The exception retains the report without rerunning the checker. */
  readonly assert: (options: Run<P>, ...args: InstanceArgs<I, P>) => Promise<void>;
}

export interface Projected<I extends Instance, P extends Conformance> {
  /** Connect an implementation without opening a session. */
  driver<const T extends ControlsOf<P> = Record<never, never>, const S extends string = string>(
    driver: Driver<P, T, S>,
  ): Suite<I, P>;
  /** Derive portable inputs without opening application resources. */
  generate(options: Generate<P>, ...args: InstanceArgs<I, P>): Promise<Report<I>>;
  /** Check a supplied history without running the application. */
  validate(options: RunOptions & Adapter<P> & External, ...args: InstanceArgs<I, P>): Promise<Report<I>>;
  /** Exchange only authorized wire data with an external adapter. */
  external(options: Omit<Generate<P>, 'signal'>, ...args: InstanceArgs<I, P>): ExternalSuite<I>;
}

/** Bind the projection first so setup and its handlers are contextually typed. */
function forProjection<I extends Instance, P extends For<I>>(projection: P & Conformance<I>): Projected<I, P> {
  return {
    driver(driver) {
      function check(options: Run<P>, ...args: InstanceArgs<I, P>) {
        return run<I>(args, { ...options, projection, driver, kind: 'check' });
      }
      return {
        check,
        async assert(options, ...args) {
          const report = await check(options, ...args);
          if (report._tag !== 'Passed') {
            throw new CaseError(report);
          }
        },
      };
    },

    generate(options, ...args) {
      return run<I>(args, { ...options, projection, kind: 'generate' });
    },

    validate(options, ...args) {
      return run<I>(args, { ...options, projection, kind: 'validate' });
    },

    external(options, ...args) {
      const { checker, timeoutMs, driver, ...plan } = options;
      return (exchange, request) => {
        const { cases, signal, preflight } = request ?? {};
        return run<I>(args, {
          ...(cases === undefined ? plan : { cases }),
          checker,
          timeoutMs,
          driver,
          projection,
          signal,
          preflight,
          exchange,
          kind: 'external',
        });
      };
    },
  };
}

export { forProjection as for };

function diagnostic(report: Report) {
  const model = report.model;
  if (model && model._tag !== 'Passed') {
    return `Model ${modelDiagnostic(model)}`;
  }
  const detail =
    report.cause instanceof CheckerError || (report._tag === 'InvalidInput' && report.cause instanceof ObservationError)
      ? report.cause.message
      : undefined;
  const fallback = report.cause === undefined ? 'see report for evidence' : 'see error.cause';
  return caseDiagnostic(report, detail ?? fallback, `${report._tag}: `);
}

export class CaseError extends Error {
  readonly report: Report;
  constructor(report: Report) {
    super(diagnostic(report), { cause: report.cause });
    this.name = 'CaseError';
    this.report = report;
    // Node prints enumerable properties of uncaught errors, including the full execution history.
    Object.defineProperty(this, 'report', { enumerable: false });
  }

  // Vitest serializes even non-enumerable error properties for CI unless we supply a summary.
  toJSON() {
    return { name: this.name, message: this.message };
  }
}
