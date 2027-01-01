/**
 * Keeps React rendering when something outside React has moved or replaced the
 * DOM nodes it rendered. Browser page translation does this: it swaps each text
 * node for a `<font>` holding the translated text, so React's next
 * `removeChild` or `insertBefore` names a node that is no longer where React
 * left it, the DOM throws NotFoundError, and the nearest error boundary takes
 * over the screen. https://github.com/facebook/react/issues/11538
 *
 * The guard wraps those two methods on the node prototype. A call whose node is
 * where the caller expects goes straight to the original method; otherwise the
 * call does what it can instead of throwing, and the recovery is reported.
 */

export type GuardedMethod = 'removeChild' | 'insertBefore';

/** The part of `Node` the guard reads and wraps. */
export interface GuardedNode<N> {
  readonly parentNode: N | null;
  removeChild<T extends N>(child: T): T;
  insertBefore<T extends N>(node: T, child: N | null): T;
}

const INSTALLED = Symbol.for('vicoa.domMutationGuard');

function isInstalled(proto: object): boolean {
  return Reflect.get(proto, INSTALLED) === true;
}

/**
 * Wraps `removeChild` and `insertBefore` on `proto` (`Node.prototype` in the
 * browser). Returns false when `proto` already carries the guard, which then
 * stays as it is.
 *
 * - `removeChild(child)` where `child` now has another parent removes it from
 *   that parent; where `child` has no parent, does nothing. Returns `child`.
 * - `insertBefore(node, ref)` where `ref` is not a child inserts `node` before
 *   `ref`'s ancestor that is a child, or appends it when there is none.
 */
export function installDomMutationGuard<N extends GuardedNode<N>>(
  proto: GuardedNode<N>,
  onRecover: (method: GuardedMethod) => void,
): boolean {
  if (isInstalled(proto)) return false;

  const originalRemoveChild = proto.removeChild;
  const originalInsertBefore = proto.insertBefore;
  const isNode = (value: unknown): value is N =>
    typeof value === 'object' && value !== null && Object.prototype.isPrototypeOf.call(proto, value);

  const recovered = (method: GuardedMethod) => {
    try {
      onRecover(method);
    } catch {
      // Reporting must never turn a recovered DOM call back into a throw.
    }
  };

  // Both DOM methods return their node argument, so the wrappers return it
  // too: `.call` on a generic method loses the argument's type.
  proto.removeChild = function removeChild<T extends N>(this: N, child: T): T {
    if (!isNode(child) || child.parentNode === this) {
      originalRemoveChild.call(this, child);
      return child;
    }
    recovered('removeChild');
    const currentParent = child.parentNode;
    if (currentParent) originalRemoveChild.call(currentParent, child);
    return child;
  };

  proto.insertBefore = function insertBefore<T extends N>(this: N, node: T, child: N | null): T {
    if (child === null || !isNode(child) || child.parentNode === this) {
      originalInsertBefore.call(this, node, child);
      return node;
    }
    recovered('insertBefore');
    let ancestor = child.parentNode;
    while (ancestor && ancestor.parentNode !== this) ancestor = ancestor.parentNode;
    originalInsertBefore.call(this, node, ancestor);
    return node;
  };

  Object.defineProperty(proto, INSTALLED, { value: true });
  return true;
}

export interface RecoveryReport {
  /** Each method that recovered at least once, sorted. */
  methods: GuardedMethod[];
  count: number;
  /** Where the first recovery happened. */
  pathname: string | undefined;
}

export interface RecoveryReporterOptions {
  send: (report: RecoveryReport) => void;
  schedule: (flush: () => void, delayMs: number) => void;
  pathname: () => string | undefined;
  delayMs?: number;
}

/** A page load's recoveries usually come in one burst of renders. */
export const RECOVERY_REPORT_DELAY_MS = 5_000;

/**
 * Collects recoveries and sends one report per page load: `delayMs` after the
 * first recovery, covering every recovery up to then. Later ones aren't sent.
 */
export function createRecoveryReporter({
  send,
  schedule,
  pathname,
  delayMs = RECOVERY_REPORT_DELAY_MS,
}: RecoveryReporterOptions): (method: GuardedMethod) => void {
  const methods = new Set<GuardedMethod>();
  let count = 0;
  let firstPathname: string | undefined;
  let state: 'idle' | 'scheduled' | 'sent' = 'idle';

  const flush = () => {
    state = 'sent';
    send({ methods: [...methods].sort(), count, pathname: firstPathname });
  };

  return (method) => {
    if (state === 'sent') return;
    methods.add(method);
    count += 1;
    if (state === 'idle') {
      state = 'scheduled';
      firstPathname = pathname();
      schedule(flush, delayMs);
    }
  };
}
