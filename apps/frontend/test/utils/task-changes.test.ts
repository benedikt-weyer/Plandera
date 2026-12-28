import type { CanDoItemDecrypted } from "@/utils/api/types";
import { changesToTask, dueDay, type TaskFormValues } from "@/utils/can-do-list/task-changes";

const task: CanDoItemDecrypted = {
  id: "t", user_id: "u", display_order: 0, created_at: "", updated_at: "", completed: false,
  content: "Paint", description: "white", duration_minutes: 90, impact: 9, urgency: 2,
  due_date: new Date(2026, 11, 31, 9, 30).toISOString(),
  project_id: "p", blocked_by: "b", parent_task_id: "parent", my_day: true,
  allowed_from_date: "2026-12-28", allowed_weekdays: [5, 1], allowed_time_start: "08:00", allowed_time_end: "10:00",
};
const unchanged: TaskFormValues = {
  content: "Paint", description: "white", estimatedDuration: "1h30m", impact: 9, urgency: 2, dueDate: "2026-12-31",
  projectId: "p", blockedBy: "b", parentTaskId: "parent", myDay: true,
  fromDate: "2026-12-28", weekdays: [1, 5], timeStart: "08:00", timeEnd: "10:00",
};

describe("changesToTask", () => {
  it("is empty when nothing was changed, also for a due date with a time", () => {
    expect(changesToTask(task, unchanged)).toEqual({});
    const bare = { ...task, impact: undefined, urgency: undefined, due_date: undefined, my_day: undefined };
    expect(changesToTask(bare, { ...unchanged, impact: 0, urgency: 0, dueDate: "", myDay: false })).toEqual({});
  });

  it("holds only what was changed", () => {
    expect(changesToTask(task, { ...unchanged, content: " Paint it ", estimatedDuration: "45m" })).toEqual({ content: "Paint it", duration_minutes: 45 });
    expect(changesToTask(task, { ...unchanged, dueDate: "2027-01-02" })).toEqual({ due_date: new Date(2027, 0, 2).toISOString() });
  });

  it("clears emptied fields with null", () => {
    expect(changesToTask(task, { content: "Paint" })).toEqual({
      description: "", duration_minutes: null, impact: null, urgency: null, due_date: null, my_day: false, project_id: null,
      blocked_by: null, parent_task_id: null, allowed_from_date: null, allowed_weekdays: null, allowed_time_start: null, allowed_time_end: null,
    });
  });

  it("takes the day of a due date where the user is", () => {
    expect(dueDay(new Date(2026, 11, 31).toISOString())).toBe("2026-12-31");
    expect(dueDay(undefined)).toBe("");
  });
});
