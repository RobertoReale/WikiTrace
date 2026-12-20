// The graph worker (BRIEF.md section 12, PLAN.md task 4.4): building, clustering and layout run
// here, never on a page's thread (PLAN.md section 2, invariant 4). Built into a file of its own,
// `graph-worker.js`, which the page starts with `new Worker`: the layout library's own worker is
// built from a Blob, which the extension avoids. The protocol is in ./protocol.ts, the work in
// ./runner.ts.

import type { FromGraphWorker, ToGraphWorker } from './protocol';
import { GraphRunner } from './runner';

// The project's TypeScript library is the DOM's; this is the worker's side of it.
const scope = self as unknown as {
  postMessage(message: FromGraphWorker, transfer: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<ToGraphWorker>) => void): void;
};

const runner = new GraphRunner({
  post: (message, transfer = []) => {
    scope.postMessage(message, transfer);
  },
});

scope.addEventListener('message', (event) => {
  runner.receive(event.data);
});
