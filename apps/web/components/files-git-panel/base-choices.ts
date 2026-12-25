import type { GitBranchesResult } from './rpc';
import type { PickerGroup } from './search-picker-filter';

/** The branch checked out is left out; its copy on the remote stays, since
 *  that shows what isn't pushed yet. */
export function baseChoices(listed: GitBranchesResult, currentBranch: string | null): PickerGroup[] {
  const others = listed.branches.filter(
    (branch) => branch.ref !== listed.default_base && (branch.remote || branch.name !== currentBranch),
  );
  const items = (branches: typeof others) => branches.map(({ ref, name }) => ({ id: ref, label: name, title: name }));
  const byDefault = listed.branches.filter((branch) => branch.ref === listed.default_base);
  return [
    { items: items(byDefault).map((item) => ({ ...item, detail: 'Default' })) },
    { label: 'Local', items: items(others.filter((branch) => !branch.remote)) },
    { label: 'Remote', items: items(others.filter((branch) => branch.remote)) },
  ].filter((group) => group.items.length > 0);
}

export function shortRef(ref: string): string {
  return ref.replace(/^refs\/(?:heads|remotes)\//, '');
}
