// @vitest-environment node
// The migrations on a plain PostgreSQL (PGlite) keep each user's data apart, as they did on
// Supabase: auth.uid() comes from asUser(), and the policies and grants do the rest.
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asService, asUser } from "@/lib/db/client.server";
import { deleteUserAccount } from "@/lib/account.server";
import { lists, profiles, subtasks, taskSeries, tasks, timeBlocks, users } from "@/lib/db/schema";
import {
  createBlocks,
  createTask,
  readBlocksFrom,
  readListTasks,
  readProfile,
  updateProfile,
} from "@/lib/todo-data.server";

import { createUser, freshDatabase } from "./db-helpers";

let connection: Awaited<ReturnType<typeof freshDatabase>>;
let alice: string;
let bob: string;

beforeAll(async () => {
  connection = await freshDatabase();
  alice = await createUser(connection.db, "alice@example.com");
  bob = await createUser(connection.db, "bob@example.com");
}, 60_000);

afterAll(async () => {
  await connection?.close();
});

describe("row-level security on the own database", () => {
  it("creates a profile for every new user", async () => {
    const own = await asUser(alice, (tx) => tx.select().from(profiles));
    expect(own.map((p) => p.id)).toEqual([alice]);
  });

  it("fills user_id from auth.uid() and shows rows only to their owner", async () => {
    const [list] = await asUser(alice, (tx) =>
      tx.insert(lists).values({ name: "Alice's list" }).returning(),
    );
    expect(list!.user_id).toBe(alice);
    expect(list!.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    expect(await asUser(bob, (tx) => tx.select().from(lists))).toEqual([]);
    const changed = await asUser(bob, (tx) =>
      tx.update(lists).set({ name: "taken" }).where(eq(lists.id, list!.id)).returning(),
    );
    expect(changed).toEqual([]);
  });

  it("refuses rows written for someone else", async () => {
    await expect(
      asUser(bob, (tx) => tx.insert(lists).values({ name: "fake", user_id: alice })),
    ).rejects.toThrow();
  });

  it("refuses a task in another user's list", async () => {
    const [list] = await asUser(alice, (tx) =>
      tx.insert(lists).values({ name: "Second" }).returning(),
    );
    await expect(
      asUser(bob, (tx) => tx.insert(tasks).values({ title: "x", list_id: list!.id })),
    ).rejects.toThrow();
  });

  it("keeps plan and digest_last_sent out of the user's reach", async () => {
    await expect(
      asUser(alice, (tx) => tx.update(profiles).set({ plan: "pro" }).where(eq(profiles.id, alice))),
    ).rejects.toThrow();
    await expect(
      asUser(alice, (tx) =>
        tx.update(profiles).set({ digest_last_sent: "2026-12-25" }).where(eq(profiles.id, alice)),
      ),
    ).rejects.toThrow();
  });

  it("gives signed-in users nothing in the auth schema", async () => {
    await expect(
      asUser(alice, (tx) => tx.execute(sql`select * from auth.users`)),
    ).rejects.toThrow();
    await expect(
      asUser(alice, (tx) => tx.execute(sql`select * from auth.sessions`)),
    ).rejects.toThrow();
  });

  it("lets the service role read everyone's rows", async () => {
    const all = await asService((tx) => tx.select().from(profiles));
    expect(all.map((p) => p.id).sort()).toEqual([alice, bob].sort());
  });

  it("runs advance_recurring_task as the user", async () => {
    const result = await asUser(alice, (tx) =>
      tx.execute(
        sql`select public.advance_recurring_task(gen_random_uuid(), 'completed', array['2026-12-25']::date[], null::date) as moved`,
      ),
    );
    expect(result).toBeDefined();
  });

  it("deletes everything of an account with the account", async () => {
    const carol = await createUser(connection.db, "carol@example.com");
    const [list] = await asUser(carol, (tx) => tx.insert(lists).values({ name: "C" }).returning());
    await asUser(carol, (tx) =>
      createTask(tx, carol, {
        task: { title: "Weekly", list_id: list!.id, deadline_date: "2026-12-28" },
        repeat: { frequency: "weekly", weekdays: [1] },
      }),
    );
    const [task] = await asUser(carol, (tx) => readListTasks(tx, list!.id));
    expect(task?.task_series?.frequency).toBe("weekly");
    await asUser(carol, async (tx) => {
      await tx.insert(subtasks).values({ task_id: task!.id, title: "part" });
      await tx.insert(timeBlocks).values({
        task_id: task!.id,
        start_at: "2026-12-28T09:00:00.000Z",
        end_at: "2026-12-28T10:00:00.000Z",
      });
    });

    await deleteUserAccount(carol);

    expect(await connection.db.select().from(users).where(eq(users.id, carol))).toEqual([]);
    const left = await asService(async (tx) => [
      ...(await tx.select().from(profiles).where(eq(profiles.id, carol))),
      ...(await tx.select().from(lists).where(eq(lists.user_id, carol))),
      ...(await tx.select().from(tasks).where(eq(tasks.user_id, carol))),
      ...(await tx.select().from(taskSeries).where(eq(taskSeries.user_id, carol))),
      ...(await tx.select().from(timeBlocks).where(eq(timeBlocks.user_id, carol))),
    ]);
    expect(left).toEqual([]);
  });

  it("saves the profile's settings and planned blocks through the production driver", async () => {
    const week = Array.from({ length: 7 }, (_, i) => ({ on: i < 5, start: "09:00", end: "17:00" }));
    await asUser(alice, (tx) =>
      updateProfile(tx, alice, { availability: week, time_zone: "Europe/Budapest" }),
    );
    const profile = await asUser(alice, (tx) => readProfile(tx, alice));
    expect(profile?.availability).toEqual(week);

    const [list] = await asUser(alice, (tx) => tx.insert(lists).values({ name: "P" }).returning());
    await asUser(alice, (tx) =>
      createTask(tx, alice, {
        task: {
          title: "Plan",
          list_id: list!.id,
          deadline_date: "2026-12-30",
          deadline_time: "10:30",
        },
        repeat: null,
      }),
    );
    const [task] = await asUser(alice, (tx) => readListTasks(tx, list!.id));
    expect(task?.deadline_time?.slice(0, 5)).toBe("10:30");
    await asUser(alice, (tx) =>
      createBlocks(tx, [
        {
          task_id: task!.id,
          start_at: "2026-12-29T09:00:00.000Z",
          end_at: "2026-12-29T10:00:00.000Z",
        },
      ]),
    );
    const blocks = await asUser(alice, (tx) => readBlocksFrom(tx, "2026-12-28T00:00:00.000Z"));
    expect(blocks.map((b) => b.start_at)).toContain("2026-12-29T09:00:00.000Z");
  });
});
