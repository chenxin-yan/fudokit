import { expect, it } from 'vite-plus/test';

import { Expr, Schema, Spec } from '../../src/index.ts';
import { Cases } from '../../src/testing.ts';
import { conformance } from '../support/providers.ts';

const Request = Spec.define('Request', {
  state: { busy: Schema.boolean() },
  rules: ({ busy }) => [
    Spec.init(busy.eq(false)),
    Spec.action('Send', { when: Expr.not(busy), updates: [Spec.set(busy, true)] }),
    Spec.action('Reply', { when: busy, updates: [Spec.set(busy, false)] }),
    Spec.action('Late', { when: busy, updates: [Spec.set(busy, false)] }),
  ],
});
const projection = Spec.project(Request, {
  commands: ['Send'],
  observations: ['busy'],
  outcomes: { Send: ['Late', 'Reply'] },
  observeAt: 'outcome',
  hidden: [],
  excluded: [],
});
const requests = Cases.for(projection);
const capabilities = { revision: '1', supportedControls: ['delay'] };
const delay = { command: 'Send', attempts: [1], aim: 'Late' } as const;
const driver: Cases.Driver<typeof projection> = {
  ...capabilities,
  controls: { delay },
  setup() {
    return {
      commands: {
        Send(ctx) {
          if (ctx.control) {
            ctx.fired();
          }
          // Only the uncontrolled request happens to get a late reply.
          return ctx.control ? 'Reply' : 'Late';
        },
      },
      observe: () => ({ busy: false }),
      close: () => {},
    };
  },
};
const bounds = { maxCommands: 1, maxCases: 2 };

conformance('required control coverage', (_, checker) => {
  it('explains how to recover from a case limit before setup', async () => {
    const suite = requests.driver({
      ...driver,
      setup(): never {
        throw new Error('Must not open a session');
      },
    });
    const report = await suite.check({ checker, maxCommands: 1, maxCases: 1 });
    expect(report).toMatchObject({ _tag: 'Incomplete', cases: [], queries: { generation: 2, history: 0 } });
    expect(new Cases.CaseError(report).message).toBe(
      'Incomplete: Found at least 2 distinct input sequences, exceeding maxCases=1. ' +
        'No cases ran. Increase maxCases or narrow the search with maxCommands or endOn.\n' +
        'Scope: maxCommands=1, maxCases=1.',
    );
  });

  it('requires the aimed outcome on the controlled attempt, not on replay', { timeout: 30_000 }, async ({ signal }) => {
    const suite = requests.driver(driver);
    const report = await suite.check({ checker, signal, ...bounds });
    expect(report.cases.map(c => c.status)).toEqual(['Matched', 'Matched']);
    expect(report._tag).toBe('Incomplete');
    expect(new Cases.CaseError(report).message).toContain('delay');
    expect(report.gaps).toEqual(['No verified attempt with control delay produced Late']);
    const replay = await suite.check({ checker, signal, cases: report.scenarios });
    expect(replay._tag).toBe('Passed');
    expect(replay.queries.generation).toBe(0);
  });

  it('credits a matched control before a later unavailable request', { timeout: 30_000 }, async ({ signal }) => {
    const Lease = Spec.define('Lease', {
      state: { phase: Schema.literals('free', 'held', 'done') },
      rules: ({ phase }) => [
        Spec.init(phase.eq('free')),
        Spec.action('Hold', { when: phase.eq('free'), updates: [Spec.set(phase, 'held')] }),
        Spec.action('Expire', { when: phase.eq('held'), updates: [Spec.set(phase, 'done')] }),
        Spec.action('Use', { when: phase.eq('held'), updates: [Spec.set(phase, 'done')] }),
        Spec.terminal(phase.eq('done')),
      ],
    });
    const client = Spec.project(Lease, {
      commands: ['Hold', 'Use'],
      observations: ['phase'],
      outcomes: { Hold: 'atomic', Use: 'atomic' },
      hidden: ['Expire'],
      excluded: [],
      observeAt: 'after',
    });
    const suite = Cases.for(client).driver({
      revision: '1',
      controls: { pause: { command: 'Hold', attempts: [1], aim: 'Hold' } },
      supportedControls: ['pause'],
      setup() {
        let expired = false;
        return {
          commands: {
            Hold(ctx) {
              if (ctx.control) {
                ctx.fired();
                expired = true;
              }
              return 'Hold' as const;
            },
            Use() {
              return 'Use' as const;
            },
          },
          observe: result => ({ phase: !result ? 'free' : expired || result.outcome === 'Use' ? 'done' : 'held' }),
          close() {},
        };
      },
    });
    const result = await suite.check({ checker, signal, maxCommands: 2, endOn: ['Use'] });
    expect(result.generation?.bounds.maxCases).toBe(32);
    expect(result._tag).toBe('Incomplete');
    expect(result.gaps).toHaveLength(1);
    expect(result.gaps[0]).toContain('request 2 unavailable');
  });

  it.for([true, false])(
    'checks external outcomes when required is %s',
    { timeout: 30_000 },
    async (required, { signal }) => {
      const suite = requests.external({
        checker,
        ...bounds,
        driver: { ...capabilities, controls: { delay: { ...delay, required } } },
      });
      const result = await suite(
        async input => {
          const scenario = JSON.parse(input);
          const { instanceId, projectionId, revision, steps } = scenario;
          return JSON.stringify({
            format: 'history/1',
            instanceId,
            projectionId,
            revision,
            scenarioId: Cases.scenarioId(scenario),
            initial: { busy: false },
            attempts: [
              {
                attempt: 1,
                command: steps[0].command,
                outcome: 'Reply',
                fired: steps[0].control,
                observed: { busy: false },
              },
            ],
          });
        },
        { signal },
      );
      expect(result._tag).toBe(required ? 'Incomplete' : 'Passed');
    },
  );
});
