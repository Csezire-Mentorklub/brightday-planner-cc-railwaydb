// The browser's way into the database: one server function per read or write. Each checks
// its input, needs a signed-in user (requireAuth) and runs inside asUser(), so the
// database's row-level security applies to every query. Logic lives in todo-data.server.ts.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireAuth } from "@/lib/auth-middleware";
import { asUser } from "@/lib/db/client.server";
import { publishBlocksChanged } from "@/lib/live-events.server";
import * as data from "@/lib/todo-data.server";
import {
  blockInput,
  clockTime,
  day,
  id,
  listFields,
  moment,
  profilePatch,
  seriesInput,
  subtaskPatch,
  taskInput,
} from "@/lib/todo-inputs";

function parse<S extends z.ZodType>(schema: S) {
  return (input: unknown): z.infer<S> => schema.parse(input);
}

// ---- reads ----

export const fetchLists = createServerFn({ method: "GET" })
  .middleware([requireAuth])
  .handler(({ context }) => asUser(context.userId, (tx) => data.readLists(tx)));

export const fetchOpenTasks = createServerFn({ method: "GET" })
  .middleware([requireAuth])
  .handler(({ context }) => asUser(context.userId, (tx) => data.readOpenTasks(tx)));

export const fetchListTasks = createServerFn({ method: "GET" })
  .middleware([requireAuth])
  .validator(parse(z.object({ listId: id })))
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.readListTasks(tx, input.listId)),
  );

export const fetchProfile = createServerFn({ method: "GET" })
  .middleware([requireAuth])
  .handler(({ context }) => asUser(context.userId, (tx) => data.readProfile(tx, context.userId)));

export const fetchSeriesHistory = createServerFn({ method: "GET" })
  .middleware([requireAuth])
  .validator(parse(z.object({ seriesId: id })))
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.readSeriesHistory(tx, input.seriesId)),
  );

export const fetchBlocksBetween = createServerFn({ method: "GET" })
  .middleware([requireAuth])
  .validator(parse(z.object({ from: moment, to: moment })))
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.readBlocksBetween(tx, input.from, input.to)),
  );

export const fetchBlocksFrom = createServerFn({ method: "GET" })
  .middleware([requireAuth])
  .validator(parse(z.object({ from: moment })))
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.readBlocksFrom(tx, input.from)),
  );

export const fetchPlanTasks = createServerFn({ method: "GET" })
  .middleware([requireAuth])
  .handler(({ context }) => asUser(context.userId, (tx) => data.readPlanTasks(tx)));

// ---- lists ----

export const createListFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(parse(z.object(listFields).strict()))
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.createList(tx, input)),
  );

export const updateListFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(parse(z.object({ id, patch: z.object(listFields).partial().strict() })))
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.updateList(tx, input)),
  );

export const deleteListFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(parse(z.object({ id })))
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.deleteList(tx, input.id)),
  );

export const reorderListsFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(parse(z.object({ ids: z.array(id).max(1000) })))
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.reorderLists(tx, input.ids)),
  );

// ---- tasks ----

export const createTaskFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(parse(z.object({ task: taskInput, repeat: seriesInput.nullable() })))
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.createTask(tx, context.userId, input)),
  );

export const updateTaskFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(
    parse(
      z.object({
        taskId: id,
        patch: taskInput,
        repeat: seriesInput.nullable(),
        scope: z.enum(["this", "all"]).nullable(),
      }),
    ),
  )
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.updateTask(tx, input)),
  );

export const setTaskCompletedFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(parse(z.object({ taskId: id, completed: z.boolean() })))
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.setTaskCompleted(tx, input)),
  );

export const skipOccurrenceFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(parse(z.object({ taskId: id })))
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.skipOccurrence(tx, input.taskId)),
  );

export const deleteTaskFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(parse(z.object({ id })))
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.deleteTask(tx, input.id)),
  );

/** Moves "skip to the next one" tasks past missed occurrences, by the browser's clock. */
export const rollMissedFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(parse(z.object({ today: day, time: clockTime })))
  .handler(({ data: clock, context }) =>
    asUser(context.userId, (tx) => data.rollMissed(tx, clock)),
  );

// ---- subtasks ----

export const createSubtaskFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(
    parse(
      z
        .object({
          task_id: id,
          title: z.string().min(1).max(200),
          position: z.number().int().min(0).max(100_000),
        })
        .strict(),
    ),
  )
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.createSubtask(tx, input)),
  );

export const updateSubtaskFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(parse(z.object({ id, patch: subtaskPatch })))
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.updateSubtask(tx, input)),
  );

export const deleteSubtaskFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(parse(z.object({ id })))
  .handler(({ data: input, context }) =>
    asUser(context.userId, (tx) => data.deleteSubtask(tx, input.id)),
  );

// ---- profile ----

export const updateProfileFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(parse(profilePatch))
  .handler(({ data: patch, context }) =>
    asUser(context.userId, (tx) => data.updateProfile(tx, context.userId, patch)),
  );

// ---- calendar blocks ----

export const createBlocksFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(parse(z.object({ blocks: z.array(blockInput).max(500) })))
  .handler(async ({ data: input, context }) => {
    await asUser(context.userId, (tx) => data.createBlocks(tx, input.blocks));
    publishBlocksChanged(context.userId); // the user's other open pages
  });

export const moveBlockFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(
    parse(
      z
        .object({ id, start_at: moment, end_at: moment, google_conflict_at: moment.nullable() })
        .strict(),
    ),
  )
  .handler(async ({ data: input, context }) => {
    await asUser(context.userId, (tx) => data.moveBlock(tx, input));
    publishBlocksChanged(context.userId);
  });

export const deleteBlockFn = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .validator(parse(z.object({ id })))
  .handler(async ({ data: input, context }) => {
    await asUser(context.userId, (tx) => data.deleteBlock(tx, input.id));
    publishBlocksChanged(context.userId);
  });
