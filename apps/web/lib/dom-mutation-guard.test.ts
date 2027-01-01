import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createRecoveryReporter,
  installDomMutationGuard,
  RECOVERY_REPORT_DELAY_MS,
  type GuardedMethod,
  type RecoveryReport,
} from './dom-mutation-guard';

class NotFoundError extends Error {
  override name = 'NotFoundError';
}

// A fresh class per test, so a guard installed on one prototype never leaks
// into another test. Follows the DOM's rules for the two guarded methods:
// a non-child argument throws NotFoundError, a node that is inserted leaves
// its old parent first, and a null reference appends.
function makeFakeDom() {
  class FakeNode {
    parentNode: FakeNode | null = null;
    childNodes: FakeNode[] = [];

    constructor(readonly name: string) {}

    removeChild<T extends FakeNode>(child: T): T {
      const index = this.childNodes.indexOf(child);
      if (index < 0) throw new NotFoundError(`${child.name} is not a child of ${this.name}`);
      this.childNodes.splice(index, 1);
      child.parentNode = null;
      return child;
    }

    insertBefore<T extends FakeNode>(node: T, child: FakeNode | null): T {
      if (child !== null && child.parentNode !== this) {
        throw new NotFoundError(`${child.name} is not a child of ${this.name}`);
      }
      const oldParent = node.parentNode;
      if (oldParent) {
        oldParent.childNodes.splice(oldParent.childNodes.indexOf(node), 1);
        node.parentNode = null;
      }
      const index = child === null ? this.childNodes.length : this.childNodes.indexOf(child);
      this.childNodes.splice(index, 0, node);
      node.parentNode = this;
      return node;
    }

    append(...nodes: FakeNode[]): this {
      for (const node of nodes) this.insertBefore(node, null);
      return this;
    }
  }

  const node = (name: string) => new FakeNode(name);
  const names = (parent: FakeNode) => parent.childNodes.map((child) => child.name);
  return { FakeNode, node, names };
}

/** What page translation leaves: `text` replaced in its parent by a wrapper. */
function translate<N extends { parentNode: N | null; insertBefore(n: N, c: N | null): N; removeChild(c: N): N }>(
  text: N,
  wrapper: N,
): void {
  const parent = text.parentNode;
  if (!parent) throw new Error('text must be attached');
  parent.insertBefore(wrapper, text);
  parent.removeChild(text);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the fake DOM', () => {
  it('throws NotFoundError like the browser when a node is not a child', () => {
    const { node } = makeFakeDom();
    const parent = node('p');
    const stranger = node('stranger');
    const elsewhere = node('elsewhere').append(stranger);

    expect(() => parent.removeChild(stranger)).toThrow(NotFoundError);
    expect(() => parent.insertBefore(node('new'), stranger)).toThrow(NotFoundError);
    expect(stranger.parentNode).toBe(elsewhere);
  });
});

describe('installDomMutationGuard', () => {
  it('removes a node that now has another parent from that parent', () => {
    const { FakeNode, node, names } = makeFakeDom();
    const recovered: GuardedMethod[] = [];
    installDomMutationGuard<InstanceType<typeof FakeNode>>(FakeNode.prototype, (m) => recovered.push(m));
    const text = node('text');
    const p = node('p').append(text);
    const font = node('font');
    p.insertBefore(font, text);
    font.append(text);

    expect(p.removeChild(text)).toBe(text);
    expect(text.parentNode).toBeNull();
    expect(names(font)).toEqual([]);
    expect(names(p)).toEqual(['font']);
    expect(recovered).toEqual(['removeChild']);
  });

  it('does nothing when asked to remove a node that is detached', () => {
    const { FakeNode, node, names } = makeFakeDom();
    const recovered: GuardedMethod[] = [];
    installDomMutationGuard<InstanceType<typeof FakeNode>>(FakeNode.prototype, (m) => recovered.push(m));
    const text = node('text');
    const p = node('p').append(node('a'), text);
    translate(text, node('font'));

    expect(p.removeChild(text)).toBe(text);
    expect(names(p)).toEqual(['a', 'font']);
    expect(recovered).toEqual(['removeChild']);
  });

  it("inserts before the reference's ancestor that is a child", () => {
    const { FakeNode, node, names } = makeFakeDom();
    const recovered: GuardedMethod[] = [];
    installDomMutationGuard<InstanceType<typeof FakeNode>>(FakeNode.prototype, (m) => recovered.push(m));
    const ref = node('ref');
    const font = node('font');
    const p = node('p').append(node('a'), font, node('z'));
    font.append(node('inner-font').append(ref));
    const added = node('new');

    expect(p.insertBefore(added, ref)).toBe(added);
    expect(names(p)).toEqual(['a', 'new', 'font', 'z']);
    expect(recovered).toEqual(['insertBefore']);
  });

  it('appends when the reference is detached, so nothing new is dropped', () => {
    const { FakeNode, node, names } = makeFakeDom();
    const recovered: GuardedMethod[] = [];
    installDomMutationGuard<InstanceType<typeof FakeNode>>(FakeNode.prototype, (m) => recovered.push(m));
    const ref = node('ref');
    const p = node('p').append(node('a'), ref, node('z'));
    translate(ref, node('font'));
    const added = node('new');

    expect(p.insertBefore(added, ref)).toBe(added);
    expect(names(p)).toEqual(['a', 'font', 'z', 'new']);
    expect(recovered).toEqual(['insertBefore']);
  });

  it('appends when the reference sits under another parent altogether', () => {
    const { FakeNode, node, names } = makeFakeDom();
    installDomMutationGuard<InstanceType<typeof FakeNode>>(FakeNode.prototype, () => {});
    const ref = node('ref');
    node('elsewhere').append(ref);
    const p = node('p').append(node('a'));

    p.insertBefore(node('new'), ref);
    expect(names(p)).toEqual(['a', 'new']);
  });

  it('leaves calls with real children exactly as unpatched, and reports nothing', () => {
    const run = (guarded: boolean) => {
      const { FakeNode, node, names } = makeFakeDom();
      const recovered: GuardedMethod[] = [];
      if (guarded) {
        installDomMutationGuard<InstanceType<typeof FakeNode>>(FakeNode.prototype, (m) => recovered.push(m));
      }
      const a = node('a');
      const b = node('b');
      const c = node('c');
      const p = node('p').append(a, b);
      const other = node('other').append(c);
      const log: unknown[] = [];
      log.push(p.insertBefore(c, b).name, names(p), names(other));
      log.push(p.insertBefore(node('end'), null).name, names(p));
      log.push(p.insertBefore(b, a).name, names(p));
      log.push(p.removeChild(a).name, a.parentNode, names(p));
      return { log, recovered };
    };

    const plain = run(false);
    const guarded = run(true);
    expect(guarded.log).toEqual(plain.log);
    expect(guarded.recovered).toEqual([]);
  });

  it('leaves a node of another realm (an iframe) to the original methods', () => {
    const { FakeNode, node } = makeFakeDom();
    installDomMutationGuard<InstanceType<typeof FakeNode>>(FakeNode.prototype, () => {});
    const otherRealm = makeFakeDom();
    const p = node('p');

    expect(() => p.removeChild(otherRealm.node('x'))).toThrow(NotFoundError);
    expect(() => p.insertBefore(node('new'), otherRealm.node('ref'))).toThrow(NotFoundError);
  });

  it('wraps once when installed twice', () => {
    const { FakeNode, node } = makeFakeDom();
    const first: GuardedMethod[] = [];
    const second: GuardedMethod[] = [];
    expect(installDomMutationGuard<InstanceType<typeof FakeNode>>(FakeNode.prototype, (m) => first.push(m))).toBe(true);
    const wrappedRemove = FakeNode.prototype.removeChild;
    const wrappedInsert = FakeNode.prototype.insertBefore;
    expect(installDomMutationGuard<InstanceType<typeof FakeNode>>(FakeNode.prototype, (m) => second.push(m))).toBe(false);

    expect(FakeNode.prototype.removeChild).toBe(wrappedRemove);
    expect(FakeNode.prototype.insertBefore).toBe(wrappedInsert);
    node('p').removeChild(node('detached'));
    expect(first).toEqual(['removeChild']);
    expect(second).toEqual([]);
  });

  it('recovers even when reporting throws', () => {
    const { FakeNode, node } = makeFakeDom();
    installDomMutationGuard<InstanceType<typeof FakeNode>>(FakeNode.prototype, () => {
      throw new Error('analytics down');
    });
    const detached = node('detached');
    expect(node('p').removeChild(detached)).toBe(detached);
  });
});

describe('createRecoveryReporter', () => {
  function setup(pathname: () => string | undefined = () => '/dashboard/sessions/new') {
    vi.useFakeTimers();
    const sent: RecoveryReport[] = [];
    const report = createRecoveryReporter({
      send: (r) => sent.push(r),
      schedule: (flush, delayMs) => {
        setTimeout(flush, delayMs);
      },
      pathname,
    });
    return { sent, report };
  }

  it('sends one event naming both methods and the pathname for two recoveries on one page load', () => {
    const { FakeNode, node } = makeFakeDom();
    const { sent, report } = setup();
    installDomMutationGuard<InstanceType<typeof FakeNode>>(FakeNode.prototype, report);
    const text = node('text');
    const p = node('p').append(text);
    translate(text, node('font'));

    p.removeChild(text);
    p.insertBefore(node('new'), text);
    expect(sent).toEqual([]);

    vi.advanceTimersByTime(RECOVERY_REPORT_DELAY_MS);
    expect(sent).toEqual([
      { methods: ['insertBefore', 'removeChild'], count: 2, pathname: '/dashboard/sessions/new' },
    ]);

    p.removeChild(text);
    vi.advanceTimersByTime(RECOVERY_REPORT_DELAY_MS * 10);
    expect(sent).toHaveLength(1);
  });

  it('sends nothing when nothing recovered', () => {
    const { FakeNode, node } = makeFakeDom();
    const { sent, report } = setup();
    installDomMutationGuard<InstanceType<typeof FakeNode>>(FakeNode.prototype, report);
    const a = node('a');
    const p = node('p').append(a);
    p.insertBefore(node('b'), a);
    p.removeChild(a);

    vi.advanceTimersByTime(RECOVERY_REPORT_DELAY_MS * 10);
    expect(sent).toEqual([]);
  });

  it('keeps the pathname of the first recovery', () => {
    let path = '/first';
    const { sent, report } = setup(() => path);
    report('removeChild');
    path = '/second';
    report('removeChild');

    vi.advanceTimersByTime(RECOVERY_REPORT_DELAY_MS);
    expect(sent).toEqual([{ methods: ['removeChild'], count: 2, pathname: '/first' }]);
  });
});
