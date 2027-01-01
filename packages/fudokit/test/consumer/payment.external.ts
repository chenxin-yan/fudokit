import { Tlc } from 'fudokit/checker';
import { Cases } from 'fudokit/testing';

import { bounds, capabilities, Client } from './payment.ts';

export default Cases.for(Client).external({
  driver: capabilities,
  ...bounds,
  checker: Tlc.checker(),
  timeoutMs: 30_000,
});
