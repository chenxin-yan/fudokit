import { expect, it, vi } from 'vite-plus/test';

import { Schema, Spec } from '../../src/index.ts';
import { Cases } from '../../src/testing.ts';
import { identity, makeScenario } from '../../src/testing/wire.ts';
import { conformance } from '../support/providers.ts';

function defineSwitch() {
  return Spec.define('Switch', {
    state: { on: Schema.boolean() },
    rules: ({ on }) => [
      Spec.init(on.eq(false)),
      Spec.action('Set', { updates: [Spec.set(on, true)] }),
      Spec.action('Clear', { updates: [Spec.set(on, false)] }),
    ],
  });
}

const Switch = defineSwitch();
const projection = Spec.project(Switch, {
  commands: [{ name: 'Set', payload: Schema.boolean() }, 'Clear'],
  observations: ['on'],
  outcomes: { Set: 'atomic', Clear: 'atomic' },
  hidden: [],
  excluded: [],
  observeAt: 'outcome',
});

const switches = Cases.for(projection);
const capabilities = { revision: '1', inputs: { Set: [true] } };

class SwitchCommands {
  on = false;
  Set(value: boolean) {
    this.on = value;
    return 'Set' as const;
  }
  Clear() {
    this.on = false;
    return 'Clear' as const;
  }
}

conformance('method dispatch', (_, checker) => {
  it('rejects a snapshot from an identically shaped, same-name definition before setup', async () => {
    const OtherSwitch = defineSwitch();
    const setup = vi.fn<Cases.Driver<typeof projection>['setup']>();
    const suite = switches.driver({ ...capabilities, setup });
    const result = await suite.check({ checker, maxCommands: 1 }, await Spec.build(OtherSwitch()));
    expect(result).toMatchObject({ _tag: 'InvalidInput', queries: { model: 0 } });
    expect(setup).not.toHaveBeenCalled();
  });

  it.each(['class', 'object'])('preserves the %s receiver for payload and bare commands', async kind => {
    const built = await Spec.build(Switch());
    const scenario = makeScenario(identity(built, await projection(built), capabilities.revision), [
      { command: { name: 'Set', payload: true }, control: null },
      { command: { name: 'Clear' }, control: null },
    ]);
    const suite = switches.driver({
      ...capabilities,
      setup() {
        const commands =
          kind === 'class'
            ? new SwitchCommands()
            : {
                on: false,
                Set: SwitchCommands.prototype.Set,
                Clear: SwitchCommands.prototype.Clear,
              };
        return { commands, observe: () => ({ on: commands.on }), close: () => {} };
      },
    });
    const result = await suite.check({ checker, cases: [scenario] }, built);
    expect(result._tag).toBe('Passed');
    expect(result.cases[0]?.history?.attempts.map(a => a.observed.on)).toEqual([true, false]);
  });
});
