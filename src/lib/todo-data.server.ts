// The app's reads and writes for one signed-in user, server only. Every function takes the
// transaction asUser() opened, so row-level security decides which rows exist for it: the
// filters here pick rows, they do not guard them. Row shapes are the ones the pages use.
import { and, asc, desc, eq, gte, inArray, lt, lte, sql, type SQL } from "drizzle-orm";

import type { Tx } from "@/lib/db/client.server";
import {
  lists,
  profiles,
  subtasks,
  taskOccurrences,
  taskSeries,
  tasks,
  timeBlocks,
} from "@/lib/db/schema";
import type { Json, Tables, TablesUpdate } from "@/lib/db/types";

import { nextAfter, planMissed, type Clock } from "./recurrence";
import { changedTaskFields, TASK_FIELDS, type EditScope } from "./task-fields";
import type {
  BlockInput,
  ListFields,
  ProfilePatch,
  SeriesInput,
  SubtaskPatch,
  TaskInput,
} from "./todo-inputs";

type TaskRow = Tables<"tasks">;
type SubtaskRow = Tables<"subtasks">;
type SeriesRow = Tables<"task_series">;
type TaskWithSubtasks = TaskRow & { subtasks: SubtaskRow[]; task_series: SeriesRow | null };

/**
 * The same object without the keys whose value is undefined. The checked input marks an
 * absent field as undefined; the queries leave such a column alone (or at its default).
 */
function defined<T extends object>(value: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

/** postgres.js answers with the rows, PGlite with { rows }. */
function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return ((result as { rows?: T[] }).rows ?? []) as T[];
}

function bySubtaskOrder(a: SubtaskRow, b: SubtaskRow) {
  return a.position - b.position || a.created_at.localeCompare(b.created_at);
}

async function subtasksOf(tx: Tx, taskIds: string[]): Promise<Map<string, SubtaskRow[]>> {
  const byTask = new Map<string, SubtaskRow[]>();
  if (taskIds.length === 0) return byTask;
  const rows = await tx.select().from(subtasks).where(inArray(subtasks.task_id, taskIds));
  for (const row of rows.sort(bySubtaskOrder)) {
    const list = byTask.get(row.task_id) ?? [];
    list.push(row as SubtaskRow);
    byTask.set(row.task_id, list);
  }
  return byTask;
}

async function seriesById(tx: Tx, ids: string[]): Promise<Map<string, SeriesRow>> {
  const found = new Map<string, SeriesRow>();
  if (ids.length === 0) return found;
  const rows = await tx.select().from(taskSeries).where(inArray(taskSeries.id, ids));
  for (const row of rows) found.set(row.id, row as SeriesRow);
  return found;
}

async function withDetails(tx: Tx, rows: TaskRow[]): Promise<TaskWithSubtasks[]> {
  const subs = await subtasksOf(
    tx,
    rows.map((t) => t.id),
  );
  const series = await seriesById(tx, [
    ...new Set(rows.flatMap((t) => (t.series_id ? [t.series_id] : []))),
  ]);
  return rows.map((task) => ({
    ...task,
    subtasks: subs.get(task.id) ?? [],
    task_series: task.series_id ? (series.get(task.series_id) ?? null) : null,
  }));
}

// ---- reads ----

export function readLists(tx: Tx) {
  return tx.select().from(lists).orderBy(asc(lists.position), asc(lists.id));
}

export function readOpenTasks(tx: Tx) {
  return tx
    .select({
      id: tasks.id,
      list_id: tasks.list_id,
      title: tasks.title,
      deadline_date: tasks.deadline_date,
      deadline_time: tasks.deadline_time,
    })
    .from(tasks)
    .where(eq(tasks.completed, false))
    .orderBy(asc(tasks.id));
}

export async function readListTasks(tx: Tx, listId: string) {
  const rows = await tx
    .select()
    .from(tasks)
    .where(eq(tasks.list_id, listId))
    .orderBy(asc(tasks.id));
  return withDetails(tx, rows as TaskRow[]);
}

export async function readProfile(tx: Tx, userId: string) {
  const [row] = await tx
    .select({
      id: profiles.id,
      plan: profiles.plan,
      language: profiles.language,
      last_list_id: profiles.last_list_id,
      time_zone: profiles.time_zone,
      digest_enabled: profiles.digest_enabled,
      digest_hour: profiles.digest_hour,
      notifications_seen_at: profiles.notifications_seen_at,
      availability: profiles.availability,
      daily_max_minutes: profiles.daily_max_minutes,
    })
    .from(profiles)
    .where(eq(profiles.id, userId));
  return row ?? null;
}

export function readSeriesHistory(tx: Tx, seriesId: string) {
  return tx
    .select({
      id: taskOccurrences.id,
      due_date: taskOccurrences.due_date,
      status: taskOccurrences.status,
    })
    .from(taskOccurrences)
    .where(eq(taskOccurrences.series_id, seriesId))
    .orderBy(desc(taskOccurrences.due_date), asc(taskOccurrences.id))
    .limit(200);
}

export async function readPlanTasks(tx: Tx) {
  const rows = await tx
    .select()
    .from(tasks)
    .where(eq(tasks.completed, false))
    .orderBy(asc(tasks.id));
  const subs = await subtasksOf(
    tx,
    rows.map((t) => t.id),
  );
  return rows.map((task) => ({ ...(task as TaskRow), subtasks: subs.get(task.id) ?? [] }));
}

/** Planned blocks with their task (and subtask) fields, as the calendar shows them. */
async function readBlocks(tx: Tx, where: SQL | undefined) {
  const blocks = await tx
    .select()
    .from(timeBlocks)
    .where(where)
    .orderBy(asc(timeBlocks.start_at), asc(timeBlocks.id));
  const taskIds = [...new Set(blocks.map((b) => b.task_id))];
  const subtaskIds = [...new Set(blocks.flatMap((b) => (b.subtask_id ? [b.subtask_id] : [])))];
  const taskRows = taskIds.length
    ? await tx
        .select({
          id: tasks.id,
          title: tasks.title,
          list_id: tasks.list_id,
          completed: tasks.completed,
          deadline_date: tasks.deadline_date,
          deadline_time: tasks.deadline_time,
        })
        .from(tasks)
        .where(inArray(tasks.id, taskIds))
    : [];
  const subtaskRows = subtaskIds.length
    ? await tx
        .select({
          id: subtasks.id,
          title: subtasks.title,
          deadline_date: subtasks.deadline_date,
          deadline_time: subtasks.deadline_time,
        })
        .from(subtasks)
        .where(inArray(subtasks.id, subtaskIds))
    : [];
  const taskById = new Map(taskRows.map((t) => [t.id, t]));
  const subtaskById = new Map(subtaskRows.map(({ id, ...rest }) => [id, rest]));
  return blocks.map((block) => ({
    ...block,
    tasks: taskById.get(block.task_id) ?? null,
    subtasks: block.subtask_id ? (subtaskById.get(block.subtask_id) ?? null) : null,
  }));
}

export function readBlocksBetween(tx: Tx, fromIso: string, toIso: string) {
  return readBlocks(tx, and(gte(timeBlocks.end_at, fromIso), lt(timeBlocks.start_at, toIso)));
}

export function readBlocksFrom(tx: Tx, fromIso: string) {
  return readBlocks(tx, gte(timeBlocks.end_at, fromIso));
}

// ---- lists ----

export async function createList(tx: Tx, input: ListFields) {
  await tx.insert(lists).values(input);
}

export async function updateList(
  tx: Tx,
  input: { id: string; patch: { [K in keyof ListFields]?: ListFields[K] | undefined } },
) {
  if (Object.keys(input.patch).length === 0) return;
  await tx.update(lists).set(defined(input.patch)).where(eq(lists.id, input.id));
}

export async function deleteList(tx: Tx, id: string) {
  await tx.delete(lists).where(eq(lists.id, id));
}

export async function reorderLists(tx: Tx, orderedIds: string[]) {
  for (const [position, id] of orderedIds.entries()) {
    await tx.update(lists).set({ position }).where(eq(lists.id, id));
  }
}

// ---- tasks ----

async function insertSeries(tx: Tx, repeat: SeriesInput): Promise<string> {
  const [row] = await tx
    .insert(taskSeries)
    .values(defined(repeat) as SeriesInput)
    .returning({ id: taskSeries.id });
  if (!row) throw new Error("The repeat rule was not saved");
  return row.id;
}

async function readTask(tx: Tx, taskId: string): Promise<TaskWithSubtasks> {
  const rows = await tx.select().from(tasks).where(eq(tasks.id, taskId));
  const [task] = await withDetails(tx, rows as TaskRow[]);
  if (!task) throw new Error("Task not found");
  return task;
}

export async function createTask(
  tx: Tx,
  userId: string,
  input: { task: TaskInput; repeat: SeriesInput | null },
) {
  const series_id = input.repeat ? await insertSeries(tx, input.repeat) : null;
  await tx.insert(tasks).values({ ...(defined(input.task) as TaskInput), series_id });
  // Remember the list for the next quick add.
  await tx
    .update(profiles)
    .set({ last_list_id: input.task.list_id })
    .where(eq(profiles.id, userId));
}

export async function updateTask(
  tx: Tx,
  input: { taskId: string; patch: TaskInput; repeat: SeriesInput | null; scope: EditScope | null },
) {
  const task = await readTask(tx, input.taskId);
  const { repeat, scope } = input;
  const patch: TablesUpdate<"tasks"> = { ...defined(input.patch) };
  const series = task.task_series;

  if (repeat) {
    if (series) {
      await tx
        .update(taskSeries)
        .set({ ...defined(repeat), active: true })
        .where(eq(taskSeries.id, series.id));
    } else {
      patch.series_id = await insertSeries(tx, repeat);
    }
  } else if (series?.active) {
    await tx.update(taskSeries).set({ active: false }).where(eq(taskSeries.id, series.id));
  }

  if (!repeat) {
    patch.series_base = null;
  } else if (scope === "this") {
    // Keep the usual values so the next occurrence goes back to them.
    if (task.series_base === null) {
      const usual: Record<string, Json> = {};
      for (const key of TASK_FIELDS) usual[key] = task[key];
      patch.series_base = usual;
    }
  } else if (scope === "all" && task.series_base !== null && typeof task.series_base === "object") {
    patch.series_base = { ...task.series_base, ...changedTaskFields(task, defined(input.patch)) };
  }

  await tx
    .update(tasks)
    .set(patch as typeof tasks.$inferInsert)
    .where(eq(tasks.id, task.id));
}

/** The database's one atomic step that closes an occurrence; true when the task moved on. */
async function advance(
  tx: Tx,
  taskId: string,
  outcome: "completed" | "skipped" | "missed",
  dates: string[],
  next: string | null,
): Promise<boolean> {
  const list = dates.length
    ? sql`ARRAY[${sql.join(
        dates.map((d) => sql`${d}`),
        sql`, `,
      )}]::date[]`
    : sql`'{}'::date[]`;
  const result = await tx.execute(
    sql`select public.advance_recurring_task(${taskId}::uuid, ${outcome}, ${list}, ${next}::date) as moved`,
  );
  return rowsOf<{ moved: boolean }>(result)[0]?.moved === true;
}

export async function setTaskCompleted(tx: Tx, input: { taskId: string; completed: boolean }) {
  const task = await readTask(tx, input.taskId);
  const { completed } = input;
  if (completed && task.task_series && task.deadline_date) {
    // Records the occurrence and creates the next one, with its subtasks unchecked.
    await advance(
      tx,
      task.id,
      "completed",
      [task.deadline_date],
      nextAfter(task.task_series, task),
    );
    return;
  }
  await tx
    .update(tasks)
    .set({ completed, completed_at: completed ? new Date().toISOString() : null })
    .where(eq(tasks.id, task.id));
  if (!completed && task.series_id) {
    await tx
      .delete(taskOccurrences)
      .where(and(eq(taskOccurrences.task_id, task.id), eq(taskOccurrences.status, "completed")));
  }
}

/** Records this occurrence as skipped and moves the task on to the next one. */
export async function skipOccurrence(tx: Tx, taskId: string) {
  const task = await readTask(tx, taskId);
  const next = task.task_series ? nextAfter(task.task_series, task) : null;
  if (!next || !task.deadline_date) throw new Error("No next occurrence to skip to");
  await advance(tx, task.id, "skipped", [task.deadline_date], next);
}

export async function deleteTask(tx: Tx, id: string) {
  await tx.delete(tasks).where(eq(tasks.id, id));
}

/**
 * Moves repeating tasks set to "skip to the next one" past the occurrences that were
 * missed, recording each as missed. Returns how many tasks moved on. As a user, RLS limits
 * it to their tasks; the scheduled job passes `userId` (it runs as the service role).
 */
export async function rollMissed(tx: Tx, clock: Clock, userId?: string): Promise<number> {
  const rows = await tx
    .select({ task: tasks, series: taskSeries })
    .from(tasks)
    .innerJoin(taskSeries, eq(tasks.series_id, taskSeries.id))
    .where(
      and(
        eq(tasks.completed, false),
        eq(taskSeries.missed_policy, "skip"),
        eq(taskSeries.active, true),
        lte(tasks.deadline_date, clock.today),
        userId ? eq(tasks.user_id, userId) : undefined,
      ),
    )
    .orderBy(asc(tasks.id))
    .limit(500);

  let moved = 0;
  for (const { task, series } of rows) {
    const plan = planMissed(task as TaskRow, series as SeriesRow, clock);
    if (!plan) continue;
    if (await advance(tx, task.id, "missed", plan.missed, plan.next)) moved += 1;
  }
  return moved;
}

// ---- subtasks ----

export async function createSubtask(
  tx: Tx,
  input: { task_id: string; title: string; position: number },
) {
  await tx.insert(subtasks).values(input);
}

export async function updateSubtask(tx: Tx, input: { id: string; patch: SubtaskPatch }) {
  if (Object.keys(input.patch).length === 0) return;
  await tx.update(subtasks).set(defined(input.patch)).where(eq(subtasks.id, input.id));
}

export async function deleteSubtask(tx: Tx, id: string) {
  await tx.delete(subtasks).where(eq(subtasks.id, id));
}

// ---- profile ----

export async function updateProfile(tx: Tx, userId: string, patch: ProfilePatch) {
  if (Object.keys(patch).length === 0) return;
  await tx
    .update(profiles)
    .set(defined(patch) as Partial<typeof profiles.$inferInsert>)
    .where(eq(profiles.id, userId));
}

// ---- calendar blocks ----

export async function createBlocks(tx: Tx, blocks: BlockInput[]) {
  if (blocks.length === 0) return;
  await tx.insert(timeBlocks).values(blocks.map((block) => defined(block) as typeof block));
}

export async function moveBlock(
  tx: Tx,
  input: { id: string; start_at: string; end_at: string; google_conflict_at: string | null },
) {
  await tx
    .update(timeBlocks)
    .set({
      start_at: input.start_at,
      end_at: input.end_at,
      google_conflict_at: input.google_conflict_at,
    })
    .where(eq(timeBlocks.id, input.id));
}

export async function deleteBlock(tx: Tx, id: string) {
  await tx.delete(timeBlocks).where(eq(timeBlocks.id, id));
}
