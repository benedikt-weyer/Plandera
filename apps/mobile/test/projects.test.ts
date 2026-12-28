import { describe, expect, it } from 'vitest';

import type { CanDoItemDecrypted, ProjectDecrypted } from '@/utils/api/types';

import { countOpenTasks, projectTree, visibleRows } from '../src/data/projects';

const project = (id: string, order: number, parent_id?: string) => ({ id, name: `Project ${id}`, order, parent_id }) as ProjectDecrypted;
const task = (project_id?: string, completed = false) => ({ project_id, completed }) as CanDoItemDecrypted;
const shown = (rows: ReturnType<typeof visibleRows>) => rows.map(({ project: { id }, depth }) => `${'-'.repeat(depth)}${id}`);

// Children come before their parents here, as they can from the server
const tree = projectTree([project('a11', 0, 'a1'), project('a2', 1, 'a'), project('a1', 0, 'a'), project('b', 0), project('a', 1)]);

describe('projects', () => {
  it('puts sub-projects below their parent, in their order', () => {
    expect(shown(tree.rows)).toEqual(['b', 'a', '-a1', '--a11', '-a2']);
    expect(tree.rows[3]).toMatchObject({ path: ['Project a', 'Project a1'], hasChildren: false });
  });

  it('shows only what is open', () => {
    expect(shown(visibleRows(tree, new Set()))).toEqual(['b', 'a']);
    expect(shown(visibleRows(tree, new Set(['a'])))).toEqual(['b', 'a', '-a1', '-a2']);
    // Its parent is closed
    expect(shown(visibleRows(tree, new Set(['a1'])))).toEqual(['b', 'a']);
  });

  it('finds projects inside closed ones', () => {
    expect(visibleRows(tree, new Set(), ' project A1').map((row) => row.project.id)).toEqual(['a1', 'a11']);
  });

  it('loses no project whose parent is missing or in a circle', () => {
    const odd = projectTree([project('x', 0, 'gone'), project('y', 1, 'z'), project('z', 2, 'y')]);
    expect(shown(odd.rows)).toEqual(['x', 'y', '-z']);
  });

  it('counts open to-dos with those of sub-projects', () => {
    const counts = countOpenTasks([task('a11'), task('a'), task('a', true), task('b'), task()], tree);
    expect(Object.fromEntries(counts)).toEqual({ a: 2, a1: 1, a11: 1, b: 1 });
  });
});
