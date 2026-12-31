import { readFileSync } from 'node:fs';

import { Schema, Spec } from 'fudokit';
import type { Checker } from 'fudokit';
import { Tlc } from 'fudokit/checker';
import { Cases } from 'fudokit/testing';
import { describe, expect, test } from 'vite-plus/test';

import { transactional } from './billing.ts';
import { bounds, Client, Payment, definePayment, clientFor, capabilities } from './payment.ts';
import { sqlitePayments } from './sqlite.ts';

const jar = process.env.TLA2TOOLS_JAR;
const checker = Tlc.checker();
const saved = readFileSync(new URL('../fixtures/payment/scenario.json', import.meta.url), 'utf8');
const driver = sqlitePayments(transactional);
const ctx = Cases.for(Client);
const suite = ctx.driver(driver);

test('includes the checker setup failure in the suite diagnostic', async () => {
  const broken = Tlc.checker({ jar: 'absent-checker.jar' });
  const report = await suite.check({ checker: broken, cases: [saved] }, Payment());
  expect(report._tag).toBe('Error');
  expect(new Cases.CaseError(report).message).toContain('absent-checker.jar');
});

test('requires exactly one nonempty case source', async () => {
  for (const bound of [{ maxCommands: 1 }, { maxCases: 1 }, { endOn: ['Respond'] }] as const) {
    const invalid = { checker, cases: [saved], ...bound };
    // @ts-expect-error sources are mutually exclusive, even for variables
    expect(await suite.check(invalid)).toMatchObject({ _tag: 'InvalidInput', queries: { model: 0 } });
  }
  expect((await suite.check({ checker, cases: [] }))._tag).toBe('InvalidInput');
});

test('checks the selected completion names against the projection', async () => {
  const stale = { ...bounds, endOn: ['Refunded'] } as const;
  // @ts-expect-error Refunded is not an outcome in this projection
  const result = await ctx.generate({ checker, driver: capabilities, ...stale, signal: AbortSignal.abort() });
  expect(result._tag).toBe('Cancelled');
});

test('propagates a cancelled operation without launching a checker', async () => {
  const reason = new Error('stop');
  const result = await suite.check({ checker, signal: AbortSignal.abort(reason), cases: [saved] });
  expect(result).toMatchObject({ _tag: 'Cancelled', cause: reason, queries: { model: 0 } });
});

test('builds once per implicit run and reuses only an explicit snapshot', async () => {
  let builds = 0;
  const Flag = Spec.define('Flag', {
    state: { on: Schema.boolean() },
    rules: ({ on }) => {
      builds++;
      return [Spec.init(on.eq(false)), Spec.action('Set', { updates: [Spec.set(on, true)] })];
    },
  });
  const client = Spec.project(Flag, {
    commands: ['Set'],
    observations: ['on'],
    outcomes: { Set: 'atomic' },
    hidden: [],
    excluded: [],
    observeAt: 'outcome',
  });
  const flag = Cases.for(client).driver({
    revision: '1',
    setup(): never {
      throw new Error('Unexpected setup');
    },
  });
  expect(builds).toBe(0);
  const stop: Checker = {
    run() {
      throw new Error('Stop after model construction');
    },
  };
  const options = { checker: stop, maxCommands: 1 };
  await flag.check(options);
  expect(builds).toBe(1);
  await flag.check(options);
  expect(builds).toBe(2);
  const snapshot = await Spec.build(Flag());
  expect(await flag.check(options, snapshot)).toMatchObject({ _tag: 'Error', queries: { model: 1 } });
  expect(builds).toBe(3);
});

describe.skipIf(!jar)('reference provider controls', () => {
  test('removing loss from the model removes only the lost reply case', { timeout: 30_000 }, async ({ signal }) => {
    const Reliable = definePayment(false);
    const report = await Cases.for(clientFor(Reliable)).generate({ checker, signal, driver: capabilities, ...bounds });
    expect(report._tag).toBe('Passed');
    expect(report.scenarios.map(s => s.steps.map(step => step.control))).toEqual([
      [null],
      ['afterMutation', null],
      [null, null],
    ]);
    expect(report.generation?.controls).toContainEqual({
      name: 'dropReply',
      required: false,
      supported: true,
      reachable: false,
    });
  });

  test('never opens a partial suite when an explicit cap stops generation', async ({ signal }) => {
    let opened = false;
    const limited = ctx.driver({
      ...capabilities,
      setup(): never {
        opened = true;
        throw new Error('Unexpected setup');
      },
    });
    const report = await limited.check({ checker, signal, ...bounds, maxCases: 1 });
    expect(report).toMatchObject({
      _tag: 'Incomplete',
      generation: { _tag: 'Incomplete', bounds: { maxCases: 1 } },
      queries: { history: 0 },
      cases: [],
    });
    expect(opened).toBe(false);
  });

  test('preflights later cases before opening the first database', async () => {
    let opened = false;
    const guarded = {
      ...driver,
      setup() {
        opened = true;
        throw new Error('unexpected setup');
      },
    };
    const stale = saved.replace('payment-42/1', 'new-revision');
    const report = await ctx.driver(guarded).check({ checker, cases: [saved, stale] });
    expect(report._tag).toBe('InvalidInput');
    expect(report.cause).toBeInstanceOf(Spec.InputError);
    const Reliable = definePayment(false);
    const foreign = await ctx.driver(guarded).check({ checker, cases: [saved] }, Reliable());
    expect(foreign).toMatchObject({ _tag: 'InvalidInput', queries: { model: 0 } });
    const changed = await Cases.for(clientFor(Reliable))
      .driver(guarded)
      .check({ checker, cases: [saved] });
    expect(changed).toMatchObject({ _tag: 'InvalidInput', cause: { issues: [{ path: ['instanceId'] }] } });
    expect(opened).toBe(false);
  });

  test('does not start a third case after an application failure', async () => {
    let opened = 0;
    const failure = new Error('service down');
    const failSecond: Cases.Driver<typeof Client> = {
      ...driver,
      setup(ctx) {
        if (++opened === 2) {
          throw failure;
        }
        return driver.setup(ctx);
      },
    };
    const report = await ctx.driver(failSecond).check({ checker, cases: [saved, saved, saved] });
    expect(report._tag).toBe('Error');
    expect(report.cause).toMatchObject({ _tag: 'DriverError', cause: failure });
    expect(report.cases.map(c => c.status)).toEqual(['Matched', 'Error', 'Unattempted']);
    expect(opened).toBe(2);
  });

  test('stops during generation without opening a case or reporting exhaustion', async () => {
    const controller = new AbortController();
    const reason = new Error('stop generation');
    const cancelling: Checker = {
      run(artifacts, options) {
        const pending = checker.run(artifacts, options);
        if (artifacts.names.invariants.NoWitness !== undefined) {
          controller.abort(reason);
        }
        return pending;
      },
    };
    const result = await suite.check({ checker: cancelling, signal: controller.signal, ...bounds });
    expect(result).toMatchObject({ _tag: 'Cancelled', cause: reason, cases: [], queries: { model: 1, generation: 1 } });
  });

  test('keeps independently running checks isolated and reports a history timeout without rerunning', async () => {
    let calls = 0;
    const timeout: Checker = {
      run(artifacts, settings) {
        calls++;
        return checker.run(artifacts, calls === 2 ? { ...settings, timeoutMs: 1 } : settings);
      },
    };
    await Promise.all([
      expect(suite.assert({ checker: timeout, cases: [saved, saved] })).rejects.toMatchObject({
        name: 'CaseError',
        message: expect.stringContaining('history check timed out'),
        report: { _tag: 'Inconclusive', cases: [{ status: 'Inconclusive' }, { status: 'Unattempted' }] },
      }),
      suite.assert({ checker, cases: [saved] }),
    ]);
    expect(calls).toBe(2);
  });
});
