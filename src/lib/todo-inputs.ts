// What the browser may send to the data server functions (todo-data.functions.ts): every
// write is checked against these before it reaches the database. Shared with the browser
// code only for the types.
import { z } from "zod";

export const id = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const clockTime = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/);
export const moment = z
  .string()
  .max(40)
  .refine((value) => !Number.isNaN(Date.parse(value)), "not a time");
export const minutes = z.number().int().min(0).max(100_000);

export const taskInput = z
  .object({
    title: z.string().min(1).max(200),
    list_id: id,
    importance: z.enum(["high", "medium", "low"]).optional(),
    deadline_date: day.nullable().optional(),
    deadline_time: clockTime.nullable().optional(),
    duration_minutes: minutes.nullable().optional(),
    notes: z.string().max(10_000).optional(),
    type: z.enum(["normal", "study"]).optional(),
  })
  .strict();

export const seriesInput = z
  .object({
    frequency: z.enum(["daily", "weekly", "monthly", "custom"]),
    interval_days: z.number().int().min(1).max(3650).optional(),
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    month_day: z.number().int().min(1).max(31).nullable().optional(),
    end_date: day.nullable().optional(),
    missed_policy: z.enum(["stay", "skip"]).optional(),
  })
  .strict();

export const listFields = {
  name: z.string().min(1).max(80),
  color: z.string().min(1).max(40),
  icon: z.string().min(1).max(40),
  position: z.number().int().min(0).max(100_000),
};

export const subtaskPatch = z
  .object({
    title: z.string().min(1).max(200),
    done: z.boolean(),
    deadline_date: day.nullable(),
    deadline_time: clockTime.nullable(),
    duration_minutes: minutes.nullable(),
    notes: z.string().max(10_000),
    position: z.number().int().min(0).max(100_000),
  })
  .partial()
  .strict();

export const dayHours = z.object({ on: z.boolean(), start: clockTime, end: clockTime }).strict();

export const profilePatch = z
  .object({
    time_zone: z.string().min(1).max(64).nullable(),
    digest_enabled: z.boolean(),
    digest_hour: z.number().int().min(0).max(23),
    notifications_seen_at: moment,
    availability: z.array(dayHours).length(7),
    daily_max_minutes: z.number().int().min(15).max(1440),
    language: z.enum(["hu", "en"]),
  })
  .partial()
  .strict();

export const blockInput = z
  .object({
    task_id: id,
    subtask_id: id.nullable().optional(),
    start_at: moment,
    end_at: moment,
    google_conflict_at: moment.nullable().optional(),
  })
  .strict();

export type TaskInput = z.infer<typeof taskInput>;
export type SeriesInput = z.infer<typeof seriesInput>;
export type ListFields = z.infer<z.ZodObject<typeof listFields>>;
export type SubtaskPatch = z.infer<typeof subtaskPatch>;
export type ProfilePatch = z.infer<typeof profilePatch>;
export type BlockInput = z.infer<typeof blockInput>;
