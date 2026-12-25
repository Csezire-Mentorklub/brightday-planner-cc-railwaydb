// Which task fields an edit changes, for the "this occurrence or all of them?" question in
// the browser and for keeping a repeating task's usual values on the server.
import type { Json, Tables, TablesInsert } from "@/lib/db/types";

/** "this": only this occurrence changes; "all": this and all future ones. */
export type EditScope = "this" | "all";

export const TASK_FIELDS = [
  "title",
  "list_id",
  "importance",
  "deadline_date",
  "deadline_time",
  "duration_minutes",
  "notes",
  "type",
] as const;

type TaskFields = { [K in (typeof TASK_FIELDS)[number]]?: TablesInsert<"tasks">[K] | undefined };

function sameValue(key: (typeof TASK_FIELDS)[number], a: unknown, b: unknown): boolean {
  if (key === "deadline_time" && typeof a === "string" && typeof b === "string") {
    return a.slice(0, 5) === b.slice(0, 5);
  }
  return (a ?? null) === (b ?? null);
}

/** The task fields an edit would change, with their new values. */
export function changedTaskFields(task: Tables<"tasks">, input: TaskFields): Record<string, Json> {
  const changed: Record<string, Json> = {};
  for (const key of TASK_FIELDS) {
    if (!sameValue(key, task[key], input[key])) changed[key] = input[key] ?? null;
  }
  return changed;
}
