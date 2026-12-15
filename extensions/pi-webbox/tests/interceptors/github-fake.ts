import { EventEmitter } from "node:events";

/**
 * The child-process protocol the github interceptor is written against, as one
 * fake both interceptor suites run against.
 *
 * `execClone` (src/fetch/interceptors/github.ts) settles a clone only when the
 * `execFile` callback *and* the child's `close` event have both arrived: the
 * callback can fire while the process is still running, so it alone proves
 * nothing about the process being gone. The fake keeps that gap real rather
 * than collapsing both signals into one:
 *
 * - The suite's script answers each call through the callback, like a real gh;
 * - Unless the script returns its own child, the fake supplies the default child and emits `close` on
 *   it one microtask _after_ the callback, the way a real child closes only once its streams have
 *   drained;
 * - A script that returns a child-like object (anything with `on`) takes that process over: the
 *   returned child is what production waits on, nothing auto-emits its `close`, and the test emits
 *   it by hand when the process should end. That is the explicit "close lags the callback" window
 *   the clone-retirement tests hold open;
 * - `kill()` is recorded on `child.killed` instead of failing anything: the abort path calls it while
 *   the callback outcome stays whatever the script scripted.
 */

/** What production receives: the events `execClone` waits on, plus `kill`. */
export interface FakeChild extends EventEmitter {
  /** Set by `kill()`; the abort path's fingerprint. */
  killed: boolean;
  kill(): void;
}

/** The callback Node hands `execFile`; a test's script answers through it. */
export type ExecCallback = (error: Error | null, stdout?: string) => void;

/** Scripts one `execFile` call; return a child to time its `close` by hand. */
export type FakeExecScript = (
  file: string,
  args: string[],
  callback: ExecCallback,
  options: unknown,
) => unknown;

/** The `execFile` replacement a suite installs over `node:child_process`. */
export interface FakeExecFile {
  execFile: (file: string, args: string[], options: unknown, callback: ExecCallback) => FakeChild;
}

function isChildLike(value: unknown): value is FakeChild {
  return typeof (value as Partial<FakeChild> | undefined)?.on === "function";
}

/**
 * Builds the `execFile` a `vi.mock("node:child_process")` hands out.
 *
 * @param script - Answers one call; returning a child suspends the automatic
 *   `close` and leaves it to the test.
 * @returns The `execFile` replacement.
 */
export function createExecFileFake(script: FakeExecScript): FakeExecFile {
  return {
    execFile(file, args, _options, callback) {
      const child: FakeChild = Object.assign(new EventEmitter(), {
        killed: false,
        kill(): void {
          child.killed = true;
        },
      });

      // The callback lands first and `close` follows on a later microtask. A
      // script that took over a child (returned below) gets its own object
      // back, so this close only ever reaches the default child, which then
      // belongs to nobody.
      const settle = (error: Error | null, stdout?: string): void => {
        callback(error, stdout);
        queueMicrotask(() => child.emit("close"));
      };

      const returned = script(file, args, settle, _options);
      return isChildLike(returned) ? returned : child;
    },
  };
}
