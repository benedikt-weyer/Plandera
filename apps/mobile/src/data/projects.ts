import type { CanDoItemDecrypted, ProjectDecrypted } from '@/utils/api/types';

export interface ProjectRow {
  project: ProjectDecrypted;
  depth: number;
  hasChildren: boolean;
  /** Names of the projects above it, outermost first. */
  path: string[];
}

export interface ProjectTree {
  /** Every project, parents before their children, in the order of the web app. */
  rows: ProjectRow[];
  /** Ids of the projects above a project, outermost first. */
  parents: Map<string, string[]>;
}

/** A project whose parent is missing counts as top level, and so does one in a circle of parents. */
export function projectTree(projects: ProjectDecrypted[]): ProjectTree {
  const ids = new Set(projects.map((project) => project.id));
  const children = new Map<string | undefined, ProjectDecrypted[]>();
  for (const project of [...projects].sort((a, b) => a.order - b.order)) {
    const parent = project.parent_id && ids.has(project.parent_id) ? project.parent_id : undefined;
    children.set(parent, [...(children.get(parent) ?? []), project]);
  }
  const rows: ProjectRow[] = [];
  const parents = new Map<string, string[]>();
  const add = (project: ProjectDecrypted, above: ProjectDecrypted[]) => {
    if (parents.has(project.id)) return;
    parents.set(project.id, above.map(({ id }) => id));
    const below = children.get(project.id) ?? [];
    rows.push({ project, depth: above.length, hasChildren: below.length > 0, path: above.map(({ name }) => name) });
    below.forEach((child) => add(child, [...above, project]));
  };
  children.get(undefined)?.forEach((project) => add(project, []));
  projects.forEach((project) => add(project, []));
  return { rows, parents };
}

/** The rows to show: those whose parents are all open, or, when searching, those with the text in their name. */
export function visibleRows({ rows, parents }: ProjectTree, open: ReadonlySet<string>, search = ''): ProjectRow[] {
  const text = search.trim().toLocaleLowerCase();
  if (text) return rows.filter(({ project }) => project.name.toLocaleLowerCase().includes(text));
  return rows.filter(({ project }) => parents.get(project.id)?.every((id) => open.has(id)));
}

/** Open to-dos per project, with those of its sub-projects, so nothing hides in a closed project. */
export function countOpenTasks(tasks: CanDoItemDecrypted[], { parents }: ProjectTree): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { completed, project_id: id } of tasks) {
    if (completed || !id) continue;
    for (const project of [id, ...(parents.get(id) ?? [])]) counts.set(project, (counts.get(project) ?? 0) + 1);
  }
  return counts;
}
