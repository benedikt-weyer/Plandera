import { format } from 'date-fns';
import type { CanDoItemDecrypted, TaskChanges } from '@/utils/api/types';
import { parseDurationInput } from './duration-input-parser';

/** The fields of the edit form, as typed; empty text means there is none. */
export interface TaskFormValues {
  content?: string;
  description?: string;
  estimatedDuration?: string;
  projectId?: string;
  impact?: number;
  urgency?: number;
  dueDate?: string;
  blockedBy?: string;
  myDay?: boolean;
  parentTaskId?: string;
  fromDate?: string;
  weekdays?: number[];
  timeStart?: string;
  timeEnd?: string;
}

/** The day ("YYYY-MM-DD") a due date is on where the user is, as the lists show it. */
export const dueDay = (dueDate: string | undefined) => (dueDate ? format(new Date(dueDate), 'yyyy-MM-dd') : '');

/** What the form changes on the task. Fields left as they were are not in it. */
export function changesToTask(task: CanDoItemDecrypted, values: TaskFormValues): TaskChanges {
  const changes: TaskChanges = {};

  const content = (values.content ?? '').trim();
  if (content !== (task.content ?? '').trim()) {
    changes.content = content;
  }
  const description = (values.description ?? '').trim();
  if (description !== (task.description ?? '').trim()) {
    changes.description = description;
  }
  const duration = (values.estimatedDuration && parseDurationInput(values.estimatedDuration).minutes) || null;
  if (duration !== (task.duration_minutes || null)) {
    changes.duration_minutes = duration;
  }
  for (const field of ['impact', 'urgency'] as const) {
    if ((values[field] ?? 0) !== (task[field] ?? 0)) {
      changes[field] = values[field] ?? null;
    }
  }
  // Compared by day, so a due time stays when something else is edited.
  if ((values.dueDate ?? '') !== dueDay(task.due_date)) {
    changes.due_date = values.dueDate ? new Date(`${values.dueDate}T00:00:00`).toISOString() : null;
  }
  if ((values.myDay ?? false) !== (task.my_day ?? false)) {
    changes.my_day = values.myDay ?? false;
  }

  const texts = {
    project_id: values.projectId,
    blocked_by: values.blockedBy,
    parent_task_id: values.parentTaskId,
    allowed_from_date: values.fromDate,
    allowed_time_start: values.timeStart,
    allowed_time_end: values.timeEnd,
  };
  for (const field of Object.keys(texts) as (keyof typeof texts)[]) {
    const value = texts[field] || null;
    if (value !== (task[field] || null)) {
      changes[field] = value;
    }
  }

  const weekdays = [...(values.weekdays ?? [])].sort((a, b) => a - b);
  if (weekdays.join() !== [...(task.allowed_weekdays ?? [])].sort((a, b) => a - b).join()) {
    changes.allowed_weekdays = weekdays.length > 0 ? weekdays : null;
  }
  return changes;
}
