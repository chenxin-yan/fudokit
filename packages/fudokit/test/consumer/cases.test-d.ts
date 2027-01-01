import { Schema, Spec } from 'fudokit';
import type { Checker } from 'fudokit';
import { Cases } from 'fudokit/testing';
import { expectTypeOf, it } from 'vitest';

const state = { on: Schema.boolean() };
function rules({ on }: { on: Spec.State<boolean> }, initial = false) {
  return [Spec.init(on.eq(initial)), Spec.action('Set', { updates: [Spec.set(on, true)] })];
}
const Switch = Spec.define('Switch', { input: Schema.boolean(), state, rules });
const Fixed = Spec.define('Fixed', { state, rules: handles => rules(handles) });
const mapping = {
  commands: [{ name: 'Set', payload: Schema.literals('on') }],
  observations: ['on'],
  outcomes: { Set: 'atomic' },
  hidden: [],
  excluded: [],
  observeAt: 'outcome',
} as const;
const Client = Spec.project(Switch, mapping);
const fixed = Cases.for(Spec.project(Fixed, mapping));
const NoInput = Spec.define('Switch', { state, rules: handles => rules(handles) });
declare const choose: boolean;
const either = Cases.for(choose ? Client : Spec.project(NoInput, mapping));
const driver = { revision: '1', inputs: { Set: ['on'] } } as const satisfies Cases.CapabilitiesOf<typeof Client>;
const adapter: Cases.Driver<typeof Client> = {
  ...driver,
  async setup() {
    let on = false;
    return {
      commands: {
        Set(value) {
          on = value === 'on';
          return 'Set';
        },
      },
      observe: () => ({ on }),
      close() {},
    } satisfies Cases.SessionOf<typeof Client>;
  },
};

// A downstream adapter package must be able to emit and re-import all these inferred types.
export const ctx = Cases.for(Client);
export const suite = ctx.driver(adapter);
export const withControl = (required?: boolean) =>
  ctx.driver({
    ...adapter,
    controls: { slow: { command: 'Set', attempts: [1], required } },
    supportedControls: ['slow'],
  });
export const fixedSuite = fixed.driver(adapter);
export const run = (checker: Checker) => fixedSuite.check({ checker, maxCommands: 1 });
export const external = (checker: Checker) => ctx.external({ checker, driver, maxCommands: 1 }, Switch(false));
export const open = (signal: AbortSignal) => adapter.setup({ signal });

declare const checker: Checker;
declare const scenario: Cases.Scenario;
declare const history: Cases.History;
const bounds = { maxCommands: 1, endOn: ['Set'] } as const satisfies Cases.Bounds;
const options = { checker, ...bounds };
const generate = { ...options, driver };
const validate = { checker, driver, scenario, history };
const replay = { checker, cases: [scenario] } as const;

it('requires an instance or snapshot only for a parameterized projection', async () => {
  const instance = Switch(false);
  const snapshot = await Spec.build(instance);
  expectTypeOf(suite.check(options, instance)).toEqualTypeOf<Promise<Cases.Report<typeof instance>>>();
  await suite.assert(replay, snapshot);
  await ctx.generate(generate, snapshot);
  await ctx.validate(validate, instance);
  expectTypeOf(external(checker)).toEqualTypeOf<Cases.ExternalSuite<typeof instance>>();

  await fixedSuite.assert(options);
  await fixedSuite.check(replay, Fixed());
  await fixed.generate(generate);
  await fixed.validate(validate);
  fixed.external(generate, await Spec.build(Fixed()));

  // @ts-expect-error Both projections must allow omission, even when the instances have the same type.
  await either.generate(generate);

  // @ts-expect-error A parameterized suite cannot invent an input.
  await suite.check(options);
  // @ts-expect-error Replay also needs the model instance.
  await suite.assert(replay);
  // @ts-expect-error Generation needs the same instance as execution.
  await ctx.generate(generate);
  // @ts-expect-error Validation still checks model identity.
  await ctx.validate(validate);
  // @ts-expect-error External runs have the same instance requirement.
  ctx.external(generate);
  // @ts-expect-error Raw input must go through the definition.
  await suite.check(options, false);
  // @ts-expect-error The same commands do not make two definitions interchangeable.
  await fixedSuite.check(options, instance);
});

it('keeps checker and source selection local to a run', async () => {
  expectTypeOf(fixedSuite.assert(replay)).toEqualTypeOf<Promise<void>>();
  // @ts-expect-error No defaults at binding time.
  Cases.for(Client, options);
  // @ts-expect-error Capabilities alone cannot execute a suite.
  ctx.driver(driver);
  // @ts-expect-error Generation still requires the projected payload domain.
  await fixed.generate({ ...options, driver: { revision: '1' } });
  // @ts-expect-error An explicit checker is required, even on replay.
  await fixedSuite.check({ cases: [scenario] });
  // @ts-expect-error Standalone generation also checks completion names.
  await fixed.generate({ ...generate, endOn: ['Unset'] });
  // @ts-expect-error Generation needs an explicit depth.
  await fixedSuite.assert({ checker, maxCases: 1 });
  // @ts-expect-error Only modeled outcomes can end a generated case.
  await fixedSuite.check({ ...options, endOn: ['Unset'] });
  const mixed = { ...replay, maxCases: 1 };
  // @ts-expect-error Replay cannot silently ignore a generation limit.
  await fixedSuite.assert(mixed);
  // @ts-expect-error An end filter applies to generation only.
  await fixedSuite.check({ ...replay, endOn: ['Set'] as const });
});

it('locates handler and observation errors on the session, not setup', () => {
  type Session = Cases.SessionOf<typeof Client>;
  expectTypeOf<Session>().toEqualTypeOf<Awaited<ReturnType<typeof adapter.setup>>>();
  const session: Session = {
    commands: {
      // @ts-expect-error An atomic handler must return its command name.
      Set: () => 'Done',
    },
    // @ts-expect-error The observation field is boolean.
    observe: () => ({ on: 1 }),
    close() {},
  };
  expectTypeOf(session.commands.Set).parameter(0).toEqualTypeOf<'on'>();
});
