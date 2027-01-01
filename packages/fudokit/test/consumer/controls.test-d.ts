import { Cases } from 'fudokit/testing';
import { expectTypeOf } from 'vite-plus/test';

import { Guest, reservations } from './reservation.ts';

const guest = Cases.for(Guest);

const pause = { command: 'Reserve', attempts: [1] } as const;
export function bind<T extends { pause: typeof pause }>(controls: T) {
  return guest.driver({
    ...reservations,
    controls,
    supportedControls: ['pause'],
    setup() {
      const session = reservations.setup();
      return {
        ...session,
        commands: {
          ...session.commands,
          Confirm(ctx) {
            expectTypeOf(ctx.control).toEqualTypeOf<null>();
            return session.commands.Confirm(ctx);
          },
        },
      };
    },
  });
}

export function bindNumbered<T extends { 1: typeof pause }>(controls: T) {
  return guest.driver({ ...reservations, controls, supportedControls: ['1'] });
}

// A shared adapter can support either configuration, but not an undeclared name.
declare const configured: { pause: typeof pause } | typeof reservations.controls;
guest.driver({ ...reservations, controls: configured, supportedControls: ['pause', 'delay'] });
// Either branch can carry extra keys. Don't rule out a control based on only one branch.
type SharedSession = Cases.SessionOf<typeof Guest, typeof configured, 'pause' | 'delay'>;
expectTypeOf<SharedSession['commands']['Confirm']>().parameter(0).toEqualTypeOf<Cases.Context<'pause' | 'delay'>>();

guest.driver({
  ...reservations,
  controls: configured,
  // @ts-expect-error Neither configuration declares this control.
  supportedControls: ['typo'],
});

declare const optional: { pause?: typeof pause };
// Optional controls and numeric keys still belong to a particular command.
guest.driver({
  ...reservations,
  controls: {
    ...optional,
    1: { command: 'Confirm', attempts: [1] },
    delay: { command: 'Confirm', attempts: [2], aim: 'Denied' },
    expire: { command: 'Confirm', attempts: [2], required: false },
  },
  supportedControls: ['pause', 'delay', '1'],
  async setup({ signal }) {
    expectTypeOf(signal).toEqualTypeOf<AbortSignal>();
    return {
      commands: {
        Reserve(room, ctx) {
          expectTypeOf(room).toEqualTypeOf<'A'>();
          expectTypeOf(ctx.control).toEqualTypeOf<'pause' | null>();
          return 'Held';
        },
        Confirm(ctx) {
          expectTypeOf(ctx.control).toEqualTypeOf<'delay' | '1' | null>();
          return 'Denied';
        },
      },
      observe: () => ({ owner: 'free' }),
      close() {},
    };
  },
});

guest.driver({
  ...reservations,
  controls: { delay: { command: 'Confirm', attempts: [2] } },
  // @ts-expect-error The support list must not add names to the inferred control table.
  supportedControls: ['delay', 'dleay'],
});

guest.driver({
  revision: '1',
  inputs: reservations.inputs,
  // @ts-expect-error Supporting a literal control requires declaring it.
  supportedControls: ['missing'],
  setup: () => reservations.setup(),
});

// Keep broad driver annotations and dynamic support lists usable.
const adapter: Cases.Driver<typeof Guest> = reservations;
// A consumer must be able to emit a declaration for setup's inferred return type.
export const open = (driver: Cases.Driver<typeof Guest>, signal: AbortSignal) => driver.setup({ signal });
guest.driver(adapter);
const supportedControls: Array<string> = ['delay'];
guest.driver({
  ...reservations,
  supportedControls,
  async setup(options) {
    const session = await adapter.setup(options);
    return {
      ...session,
      commands: {
        ...session.commands,
        Confirm(ctx) {
          expectTypeOf(ctx.control).toEqualTypeOf<string | null>();
          return 'Booked';
        },
      },
    };
  },
});
