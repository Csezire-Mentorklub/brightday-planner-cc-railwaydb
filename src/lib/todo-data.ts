// What the pages read and write, as query options and plain functions. Each one calls a
// server function (todo-data.functions.ts), which runs the query for the signed-in user
// under the database's row-level security.
import { queryOptions } from "@tanstack/react-query";

import type { Tables, TablesInsert, TablesUpdate } from "@/lib/db/types";

import type { Clock } from "./recurrence";
import {
  createBlocksFn,
  createListFn,
  createSubtaskFn,
  createTaskFn,
  deleteBlockFn,
  deleteListFn,
  deleteSubtaskFn,
  deleteTaskFn,
  fetchBlocksBetween,
  fetchBlocksFrom,
  fetchListTasks,
  fetchLists,
  fetchOpenTasks,
  fetchPlanTasks,
  fetchProfile,
  fetchSeriesHistory,
  moveBlockFn,
  reorderListsFn,
  rollMissedFn,
  setTaskCompletedFn,
  skipOccurrenceFn,
  updateListFn,
  updateProfileFn,
  updateSubtaskFn,
  updateTaskFn,
} from "./todo-data.functions";
// The pages build these from the database's own row types; the server checks every value
// again (todo-inputs.ts) before it reaches a query, so the calls below hand them on as is.
type ListFields = Pick<TablesInsert<"lists">, "name" | "color" | "icon" | "position">;
export type TaskInput = Pick<
  TablesInsert<"tasks">,
  | "title"
  | "list_id"
  | "importance"
  | "deadline_date"
  | "deadline_time"
  | "duration_minutes"
  | "notes"
  | "type"
>;
export type SeriesInput = Pick<
  TablesInsert<"task_series">,
  "frequency" | "interval_days" | "weekdays" | "month_day" | "end_date" | "missed_policy"
>;
type SubtaskPatch = Pick<
  TablesUpdate<"subtasks">,
  "title" | "done" | "deadline_date" | "deadline_time" | "duration_minutes" | "notes" | "position"
>;
type ProfilePatch = Pick<
  TablesUpdate<"profiles">,
  | "time_zone"
  | "digest_enabled"
  | "digest_hour"
  | "notifications_seen_at"
  | "availability"
  | "daily_max_minutes"
>;
export type BlockInput = Pick<
  TablesInsert<"time_blocks">,
  "task_id" | "subtask_id" | "start_at" | "end_at" | "google_conflict_at"
>;

export { changedTaskFields, type EditScope } from "./task-fields";

export type ListRow = Tables<"lists">;
export type TaskRow = Tables<"tasks">;
export type SubtaskRow = Tables<"subtasks">;
export type SeriesRow = Tables<"task_series">;
export type OccurrenceRow = Pick<Tables<"task_occurrences">, "id" | "due_date" | "status">;
export type TaskWithSubtasks = TaskRow & { subtasks: SubtaskRow[]; task_series: SeriesRow | null };
export type OpenTaskSummary = Pick<
  TaskRow,
  "id" | "list_id" | "title" | "deadline_date" | "deadline_time"
>;

export const listsQuery = queryOptions({
  queryKey: ["todo", "lists"],
  queryFn: (): Promise<ListRow[]> => fetchLists(),
});

export const openTasksQuery = queryOptions({
  queryKey: ["todo", "open-tasks"],
  queryFn: (): Promise<OpenTaskSummary[]> => fetchOpenTasks(),
});

export const listTasksQuery = (listId: string) =>
  queryOptions({
    queryKey: ["todo", "list-tasks", listId],
    queryFn: (): Promise<TaskWithSubtasks[]> => fetchListTasks({ data: { listId } }),
  });

export const profileQuery = queryOptions({
  queryKey: ["todo", "profile"],
  queryFn: () => fetchProfile(),
});

/** Completed, skipped and missed occurrences of a repeating task, newest first. */
export const seriesHistoryQuery = (seriesId: string) =>
  queryOptions({
    queryKey: ["todo", "history", seriesId],
    queryFn: (): Promise<OccurrenceRow[]> => fetchSeriesHistory({ data: { seriesId } }),
  });

// Lists
export async function createList(input: ListFields) {
  await createListFn({ data: input as never });
}
export async function updateList(input: { id: string; patch: ListFields | Partial<ListFields> }) {
  await updateListFn({ data: input as never });
}
export async function deleteList(id: string) {
  await deleteListFn({ data: { id } });
}
export async function reorderLists(orderedIds: string[]) {
  await reorderListsFn({ data: { ids: orderedIds } });
}

// Tasks
export async function createTask(input: { task: TaskInput; repeat: SeriesInput | null }) {
  await createTaskFn({ data: input as never });
}

export async function updateTask(input: {
  task: TaskWithSubtasks;
  patch: TaskInput;
  repeat: SeriesInput | null;
  scope: import("./task-fields").EditScope | null;
}) {
  await updateTaskFn({
    data: {
      taskId: input.task.id,
      patch: input.patch,
      repeat: input.repeat,
      scope: input.scope,
    } as never,
  });
}

export async function setTaskCompleted(input: { task: TaskWithSubtasks; completed: boolean }) {
  await setTaskCompletedFn({ data: { taskId: input.task.id, completed: input.completed } });
}

/** Records this occurrence as skipped and moves the task on to the next one. */
export async function skipOccurrence(task: TaskWithSubtasks) {
  await skipOccurrenceFn({ data: { taskId: task.id } });
}
export async function deleteTask(id: string) {
  await deleteTaskFn({ data: { id } });
}

/** Moves "skip to the next one" tasks past missed occurrences; how many moved on. */
export function rollMissed(clock: Clock): Promise<number> {
  return rollMissedFn({ data: clock });
}

// Subtasks
export async function createSubtask(input: { task_id: string; title: string; position: number }) {
  await createSubtaskFn({ data: input });
}
export async function updateSubtask(input: { id: string; patch: SubtaskPatch }) {
  await updateSubtaskFn({ data: input as never });
}
export async function deleteSubtask(id: string) {
  await deleteSubtaskFn({ data: { id } });
}

export async function updateProfile(patch: ProfilePatch) {
  await updateProfileFn({ data: patch as never });
}

export async function saveLanguage(language: "hu" | "en") {
  await updateProfileFn({ data: { language } });
}

// Calendar: planned time blocks
export type BlockRow = Tables<"time_blocks"> & {
  tasks: Pick<
    TaskRow,
    "id" | "title" | "list_id" | "completed" | "deadline_date" | "deadline_time"
  > | null;
  subtasks: Pick<SubtaskRow, "title" | "deadline_date" | "deadline_time"> | null;
};

/** Planned blocks that touch the time between two moments. */
export const blocksQuery = (fromIso: string, toIso: string) =>
  queryOptions({
    queryKey: ["todo", "blocks", fromIso, toIso],
    queryFn: (): Promise<BlockRow[]> => fetchBlocksBetween({ data: { from: fromIso, to: toIso } }),
  });

/** Every planned block from a moment on; what the plan suggestions work around. */
export const upcomingBlocksQuery = (fromIso: string) =>
  queryOptions({
    queryKey: ["todo", "blocks", "from", fromIso],
    queryFn: (): Promise<BlockRow[]> => fetchBlocksFrom({ data: { from: fromIso } }),
  });

/** All open tasks with their subtasks, for plan suggestions. */
export const planTasksQuery = queryOptions({
  queryKey: ["todo", "plan-tasks"],
  queryFn: (): Promise<(TaskRow & { subtasks: SubtaskRow[] })[]> => fetchPlanTasks(),
});

export async function createBlocks(blocks: BlockInput[]) {
  if (blocks.length === 0) return;
  await createBlocksFn({ data: { blocks } as never });
}
export async function moveBlock(input: {
  id: string;
  start_at: string;
  end_at: string;
  /** When the new time knowingly overlaps a Google Calendar event; null when it does not. */
  google_conflict_at: string | null;
}) {
  await moveBlockFn({ data: input });
}
export async function deleteBlock(id: string) {
  await deleteBlockFn({ data: { id } });
}
