import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';

import { Schema, Spec } from 'fudokit';
import type { Checker } from 'fudokit';
import { Cases } from 'fudokit/testing';
import { expect, test } from 'vitest';

import { pay, transactional } from './billing.ts';
import { bounds, capabilities, Client, Payment } from './payment.ts';
import { bookingBounds, Guest, reservations } from './reservation.ts';
import { sqlitePayments } from './sqlite.ts';

const saved = readFileSync(new URL('../fixtures/payment/scenario.json', import.meta.url), 'utf8');

export function workflow(checker: Checker) {
  const ctx = Cases.for(Client);
  const adapter = sqlitePayments(transactional);
  const suite = ctx.driver(adapter);

  test('payment retries', { timeout: 30_000 }, async ({ signal }) => {
    await expect(suite.assert({ checker, signal, ...bounds })).resolves.toBeUndefined();
  });

  test('reports a missing model obligation before opening the application', { timeout: 30_000 }, async ({ signal }) => {
    const Door = Spec.define('Door', {
      input: Schema.boolean(),
      state: { open: Schema.boolean() },
      rules: ({ open }, initiallyOpen) => [
        Spec.init(open.eq(initiallyOpen)),
        Spec.action('Close', { updates: [Spec.set(open, false)] }),
        Spec.reachable('Opens', open),
      ],
    });
    const projection = Spec.project(Door, {
      commands: ['Close'],
      observations: ['open'],
      outcomes: { Close: 'atomic' },
      hidden: [],
      excluded: [],
      observeAt: 'outcome',
    });
    const driver = {
      revision: '1',
      setup(): never {
        throw new Error('Must not open a session');
      },
    };
    const checking = Cases.for(projection)
      .driver(driver)
      .assert({ checker, signal, maxCommands: 1, maxCases: 1 }, Door(false));
    await expect(checking).rejects.toThrow('Unreachable: Opens');
    await expect(checking).rejects.toMatchObject({
      report: { _tag: 'ModelFailed', cases: [] },
    });
  });

  test('independent design check', { timeout: 30_000 }, async ({ signal }) => {
    await expect(Spec.assert(Payment(), { checker, signal })).resolves.toBeUndefined();
  });

  test.for([{ name: 'dropped acknowledgement', scenario: saved }])(
    '$name',
    { timeout: 30_000 },
    async ({ scenario }, { signal }) => {
      await expect(suite.assert({ checker, signal, cases: [scenario] })).resolves.toBeUndefined();
    },
  );

  test('distinguishes invalid observations from an initial mismatch', { timeout: 30_000 }, async ({ signal }) => {
    let opened = 0;
    const driver: Cases.Driver<typeof Client> = {
      ...adapter,
      async setup(options) {
        const session = await adapter.setup(options);
        if (++opened === 1) {
          return session;
        }
        return {
          ...session,
          async observe(completion) {
            const snapshot = await session.observe(completion);
            return completion?.attempt === 2 ? { ...snapshot, commits: -1 } : snapshot;
          },
        };
      },
    };
    const report = await ctx.driver(driver).check({ checker, signal, cases: [saved, saved, saved] });
    expect(report).toMatchObject({
      _tag: 'InvalidInput',
      cases: [{ status: 'Matched' }, { status: 'Error' }, { status: 'Unattempted' }],
      queries: { history: 1, localization: 0 },
      cause: {
        issues: [{ path: ['attempts', 1, 'observed', 'commits'] }],
        attempts: [{ attempt: 1, fired: 'dropReply' }],
        pending: { attempt: 2 },
      },
    });
    expect(report.cause).toBeInstanceOf(Spec.InputError);
    expect(new Cases.CaseError(report).message).toMatch(
      /Case 2 of 3 \(supplied\).*commits.*observation 2.*outside the observed domain.*1 case not attempted/su,
    );

    const history = report.cases[0]?.history;
    if (!history) {
      throw new Error('Expected a completed first case');
    }
    const invalid = await ctx.validate({
      checker,
      driver: capabilities,
      signal,
      scenario: saved,
      history: { ...history, initial: { ...history.initial, receipt: 'private' } },
    });
    expect(invalid).toMatchObject({
      _tag: 'InvalidInput',
      queries: { history: 0 },
      cause: { issues: [{ path: ['initial', 'receipt'] }] },
    });
    expect(invalid.cause).toBeInstanceOf(Spec.InputError);
    const message = new Cases.CaseError(invalid).message;
    expect(message).toMatch(/Case 1 of 1.*receipt.*observation 0/u);
    expect(message).not.toContain('private');

    const mismatch = await ctx.validate({
      checker,
      driver: capabilities,
      signal,
      scenario: saved,
      history: { ...history, initial: { ...history.initial, commits: 1, receipt: 'r1' } },
    });
    const error = new Cases.CaseError(mismatch);
    expect(error.message).toBe(
      'Case 1 of 1 (supplied): initial state mismatch at observation 0.\nSequence: Pay [dropReply] → Pay',
    );
    expect(error.report.cases[0]?.validation).toMatchObject({
      _tag: 'Mismatch',
      index: 0,
      observed: { receipt: 'r1' },
    });
  });

  test('finds a split write, reproduces it and replays against the fix', { timeout: 60_000 }, async ({ signal }) => {
    const broken = ctx.driver(sqlitePayments(pay));
    const report = await broken.check({ checker, signal, ...bounds });
    expect(report._tag).toBe('Mismatch');
    const failure = report.cases.find(result => result.status === 'Mismatch');
    if (!failure) {
      throw new Error('No mismatch to replay');
    }
    expect(failure.validation).toMatchObject({ index: 1 });
    const error = new Cases.CaseError(report);
    expect(error.message).toBe(
      'Case 2 of 4 (generated): Pay mismatch at observation 1. Reported outcome: Interrupted.\n' +
        'Sequence: Pay [afterMutation] → Pay\n2 cases not attempted.\n' +
        'Scope: maxCommands=2, maxCases=8, endOn=[Respond].',
    );
    expect(error.report).toBe(report);
    expect(inspect(error, { depth: null })).not.toMatch(/payload|commits/u);
    expect(error.toJSON()).toEqual({ name: 'CaseError', message: error.message });
    // Counting receipts alone would miss this durable debit and its duplicate on retry.
    expect(failure.history?.attempts.map(a => a.observed.commits)).toEqual([1, 2]);
    // The suite deliberately stops at the first mismatch. Exercise the other inputs separately.
    const remaining = report.cases.filter(c => c.status === 'Unattempted').map(c => c.scenario);
    expect(remaining.map(c => c.steps.map(step => step.control))).toEqual([
      ['dropReply', null],
      [null, null],
    ]);
    const rest = await broken.check({ checker, signal, cases: remaining });
    expect(rest._tag).toBe('Passed');
    expect(rest.cases.map(c => c.status)).toEqual(['Matched', 'Matched']);
    expect(rest.queries).toMatchObject({ generation: 0, history: 2 });
    const cases = [Cases.canonical(failure.scenario)];
    const replay = await broken.check({ checker, signal, cases });
    expect(replay.queries).toMatchObject({ model: 1, generation: 0, history: 1 });
    expect(replay.generation).toBeUndefined();
    if (failure.validation?._tag !== 'Mismatch') {
      throw new Error('Expected the original mismatch');
    }
    const { index, reason, observed } = failure.validation;
    const repeated = replay.cases[0];
    expect(repeated?.validation).toMatchObject({ _tag: 'Mismatch', index, reason, observed });
    expect(repeated?.history?.attempts.slice(0, index)).toEqual(failure.history?.attempts.slice(0, index));

    // A transaction that returns a different receipt fails later, not at the interrupted write.
    const inconsistent = sqlitePayments((db, store, payment) => ({
      ...transactional(db, store, payment),
      id: 'unrelated',
    }));
    const changed = await ctx.driver(inconsistent).check({ checker, signal, cases });
    expect(changed.cases[0]?.validation).toMatchObject({ _tag: 'Mismatch', index: 2 });
    expect(new Cases.CaseError(changed).message).toBe(
      'Case 1 of 1 (supplied): Pay mismatch at observation 2. Reported outcome: Respond.\n' +
        'Sequence: Pay [afterMutation] → Pay',
    );
    const fixed = await suite.check({ checker, signal, cases });
    expect(fixed._tag).toBe('Passed');
    expect(fixed.cases[0]?.history?.attempts.map(a => a.observed.commits)).toEqual([0, 1]);
    expect(fixed.queries.generation).toBe(0);
  });

  test('accounts for the complete bounded input set and actual controls', { timeout: 30_000 }, async ({ signal }) => {
    const endOn = [...bounds.endOn];
    const checking = suite.check({ checker, signal, maxCommands: bounds.maxCommands, endOn });
    endOn.length = 0; // Reusing the caller's array must not change the selected scope.
    const report = await checking;
    expect(report._tag).toBe('Passed');
    expect(report.generation?.bounds).toEqual({ maxCommands: 2, maxCases: 32, endOn: ['Respond'] });
    expect(report.queries.model).toBe(1);
    expect(report.queries.generation).toBeLessThanOrEqual(5);
    expect(report.queries.history).toBe(4);
    expect(report.queries.localization).toBe(0);
    expect(report.cases.map(c => c.history?.attempts.map(a => a.fired))).toEqual([
      [null],
      ['afterMutation', null],
      ['dropReply', null],
      [null, null],
    ]);
  });

  test('missing control cannot reduce the suite to a pass', { timeout: 30_000 }, async ({ signal }) => {
    const driver = { ...adapter, supportedControls: ['afterMutation'] };
    await expect(ctx.driver(driver).assert({ checker, signal, ...bounds })).rejects.toMatchObject({
      name: 'CaseError',
      report: { _tag: 'Incomplete' },
    });
  });

  test('room hold and competing claim use the same suite API', { timeout: 30_000 }, async ({ signal }) => {
    const report = await Cases.for(Guest)
      .driver(reservations)
      .check({ checker, signal, ...bookingBounds });
    expect(report._tag).toBe('Passed');
    expect(report.cases.map(c => c.history?.attempts[1]?.observed.owner)).toEqual(['other', 'booked']);
    expect(report.cases.some(c => c.history?.attempts[1]?.fired === 'delay')).toBe(true);
  });
}
