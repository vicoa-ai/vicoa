import { describe, expect, it } from 'vitest';
import type { AutomationResponse, ProjectResponse } from '@/lib/backend-api';
import { NO_PROJECT } from './group-by-project';
import { activeProjectFilter, matchesProjectFilter, newAutomationFolder } from './project-filter';

const NOW = Date.parse('2026-01-10T12:00:00Z');
const FRESH = new Date(NOW - 10_000).toISOString();
const STALE = new Date(NOW - 60 * 60_000).toISOString();

const project = (id: string, dirs: [machineId: string, path: string][] = []) =>
  ({
    id,
    name: id,
    directories: dirs.map(([machine_id, local_path]) => ({
      machine_id,
      machine_name: null,
      local_path,
    })),
  }) as unknown as ProjectResponse;
const row = (id: string, projectId: string | null) =>
  ({ id, project_id: projectId }) as AutomationResponse;
const machine = (machine_id: string, last_heartbeat_at: string | null) => ({
  machine_id,
  last_heartbeat_at,
});

describe('matchesProjectFilter', () => {
  const rows = [row('a', 'p1'), row('b', 'p2'), row('c', null), row('d', 'p3')];
  const pass = (active: string[]) =>
    rows.filter((r) => matchesProjectFilter(r, new Set(active))).map((r) => r.id);

  it('passes every automation when nothing is picked', () => {
    expect(pass([])).toEqual(['a', 'b', 'c', 'd']);
  });

  it('passes the automations of any picked project', () => {
    expect(pass(['p1'])).toEqual(['a']);
    expect(pass(['p1', 'p3'])).toEqual(['a', 'd']);
  });

  it('passes unfiled automations only while "No project" is picked', () => {
    expect(pass([NO_PROJECT])).toEqual(['c']);
    expect(pass(['p2', NO_PROJECT])).toEqual(['b', 'c']);
  });
});

describe('activeProjectFilter', () => {
  it('drops a picked project the picker no longer lists, keeps "No project"', () => {
    const active = activeProjectFilter(new Set(['p1', 'gone', NO_PROJECT]), [project('p1')]);
    expect([...active]).toEqual(['p1', NO_PROJECT]);
  });

  it('falls back to every automation when the only pick went away', () => {
    expect(activeProjectFilter(new Set(['gone']), [project('p1')]).size).toBe(0);
  });

  it('keeps every pick until the project list has loaded', () => {
    expect([...activeProjectFilter(new Set(['p9']), null)]).toEqual(['p9']);
  });
});

describe('newAutomationFolder', () => {
  it('starts in the first picked project with a folder on an online machine', () => {
    const picked = [project('p1', [['m-off', '/work/one']]), project('p2', [['m-on', '/work/two']])];
    const machines = [machine('m-off', STALE), machine('m-on', FRESH)];
    expect(newAutomationFolder(picked, machines, NOW)).toMatchObject({
      project: { id: 'p2' },
      machineId: 'm-on',
      directory: '/work/two',
    });
  });

  it('keeps the picker order when several have an online folder', () => {
    const picked = [project('p1', [['m-on', '/work/one']]), project('p2', [['m-on', '/work/two']])];
    expect(newAutomationFolder(picked, [machine('m-on', FRESH)], NOW)?.project.id).toBe('p1');
  });

  it('falls back to a folder on an offline machine of yours', () => {
    const picked = [project('p1', [['m-off', '/work/one']])];
    expect(newAutomationFolder(picked, [machine('m-off', STALE)], NOW)).toMatchObject({
      project: { id: 'p1' },
      machineId: 'm-off',
    });
  });

  it('ignores folders on machines that are not yours, and starts blank without one', () => {
    const picked = [project('p1', [['someone-elses', '/work/one']])];
    expect(newAutomationFolder(picked, [machine('m-on', FRESH)], NOW)).toBeNull();
    expect(newAutomationFolder([], [machine('m-on', FRESH)], NOW)).toBeNull();
  });
});
