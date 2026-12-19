// The service worker of the queue's end-to-end test (queue.spec.ts), bundled by it over a copy of
// the built extension: the extension's own queue, alarms and messages, with the test's steps
// in place of the empty list the build carries before tasks 3.2 to 3.4.

import { startQueue } from '../../src/background/queue';
import { TEST_STEPS } from './queue-steps';

startQueue(TEST_STEPS);
