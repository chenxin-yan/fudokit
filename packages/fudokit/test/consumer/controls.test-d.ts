import { Cases } from 'fudokit/testing';
import { expectTypeOf } from 'vite-plus/test';

import { Guest, reservations } from './reservation.ts';

const guest = Cases.for(Guest);

// Infer supported controls per command without annotating setup.
guest.driver({
  ...reservations,
  controls: {
    pause: { command: 'Reserve', attempts: [1] },
    delay: { command: 'Confirm', attempts: [2], aim: 'Denied' },
    expire: { command: 'Confirm', attempts: [2], required: false },
  },
  supportedControls: ['pause', 'delay'],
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
          expectTypeOf(ctx.control).toEqualTypeOf<'delay' | null>();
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
