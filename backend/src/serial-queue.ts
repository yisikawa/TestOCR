export interface SerialQueue {
  run<T>(task: () => Promise<T>): Promise<T>;
}

// Runs tasks one at a time in submission order. A rejected task does not stop
// the queue; the returned promise rejects while later tasks still run.
export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      const run = tail.then(task, task);
      tail = run.then(() => undefined, () => undefined);
      return run;
    },
  };
}
