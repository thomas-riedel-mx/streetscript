// Two ways to get the same thing: start the preferred one, and start the other when the preferred one
// fails or has not answered after a while. The first success wins and the loser is cancelled.

export type Hedged<A, B> = { from: 'first'; value: A } | { from: 'second'; value: B };

export function hedge<A, B>(
  first: (signal: AbortSignal) => Promise<A>,
  second: (signal: AbortSignal) => Promise<B>,
  delayMs: number,
  outer?: AbortSignal,
): Promise<Hedged<A, B>> {
  return new Promise((resolve, reject) => {
    const a = new AbortController();
    const b = new AbortController();
    let done = false;
    let secondStarted = false;
    let firstFailed = false;
    let secondError: unknown;
    let secondFailed = false;
    const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
    const settle = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn();
    };
    const startSecond = () => {
      if (done || secondStarted) return;
      secondStarted = true;
      second(b.signal).then(
        (value) => settle(() => (a.abort(), resolve({ from: 'second', value }))),
        (err) => {
          secondFailed = true;
          secondError = err;
          // the preferred way may still be running: wait for it
          if (firstFailed) settle(() => reject(err));
        },
      );
    };
    const timer = setTimeout(startSecond, delayMs);
    if (outer?.aborted) return settle(() => reject(abortError()));
    outer?.addEventListener('abort', () => settle(() => (a.abort(), b.abort(), reject(abortError()))));
    first(a.signal).then(
      (value) => settle(() => (b.abort(), resolve({ from: 'first', value }))),
      () => {
        firstFailed = true;
        if (secondFailed) settle(() => reject(secondError));
        else startSecond();
      },
    );
  });
}
