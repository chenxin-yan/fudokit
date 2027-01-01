import type { Checker } from 'fudokit';

import { fixedSuite } from './cases.test-d.ts';

// No Cases import here: declarations must be portable across an adapter module boundary.
export const run = (checker: Checker) => fixedSuite.check({ checker, maxCommands: 1 });
export const { check, assert } = fixedSuite;
