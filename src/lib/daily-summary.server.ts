import { and, asc, eq, gt, lte } from "drizzle-orm";

import type { Lang } from "@/i18n";
import { asService, getDb } from "@/lib/db/client.server";
import { lists, profiles, tasks, users } from "@/lib/db/schema";
import type { DailySummaryProps, SummaryItem } from "@/lib/email-templates/daily-summary";
import {
  EmailSendError,
  emailConfigError,
  maskEmails,
  sendTemplateEmail,
} from "@/lib/email-templates/send-email";
import { addDays, isPast, summaryDue } from "@/lib/recurrence";
import { rollMissed } from "@/lib/todo-data.server";
import {
  createUnsubscribeToken,
  unsubscribeApiUrl,
  unsubscribePageUrl,
} from "@/lib/unsubscribe-token";

const PAGE = 500;

type DigestProfile = {
  id: string;
  language: string | null;
  time_zone: string | null;
  digest_hour: number;
  digest_last_sent: string | null;
};
/** Upper bound of emails per hourly run; the rest follow in the next run. */
const MAX_SENDS = 200;
const PER_SECTION = 15;

function formatWhen(lang: Lang, date: string, time: string | null): string {
  const [y = 1970, m = 1, d = 1] = date.split("-").map(Number);
  const day = new Intl.DateTimeFormat(lang === "hu" ? "hu-HU" : "en-GB", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
  return time ? `${day}, ${time.slice(0, 5)}` : day;
}

function formatDay(lang: Lang, date: string): string {
  const [y = 1970, m = 1, d = 1] = date.split("-").map(Number);
  return new Intl.DateTimeFormat(lang === "hu" ? "hu-HU" : "en-GB", {
    dateStyle: "full",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

/**
 * Sends the daily summary to every user whose chosen hour has come in their time
 * zone and who has not had today's yet. Returns counts only, never personal data.
 */
export async function runDailySummaries(now: Date, appUrl: string) {
  const unsubscribeSecret = process.env["UNSUBSCRIBE_SECRET"];
  if (!unsubscribeSecret) throw new Error("UNSUBSCRIBE_SECRET is not configured");
  const result = {
    checked: 0,
    sent: 0,
    nothingToSend: 0,
    failed: 0,
    rateLimited: false,
    /** Set when a setting is wrong: the run stopped and recorded nothing as sent. */
    configError: null as string | null,
  };

  // A wrong setting would fail every send: stop before anyone's day is touched.
  const configError = emailConfigError();
  if (configError) {
    console.error(`daily summary: email is not configured (${configError.code})`);
    result.configError = configError.code;
    return result;
  }
  async function markSent(userId: string, day: string) {
    try {
      await asService((tx) =>
        tx.update(profiles).set({ digest_last_sent: day }).where(eq(profiles.id, userId)),
      );
    } catch (error) {
      console.error(
        "daily summary: could not record the send",
        error instanceof Error ? error.message : error,
      );
    }
  }

  /** The address to send to; only the database owner may read the sign-in table. */
  async function emailOf(userId: string): Promise<string | null> {
    const db = await getDb();
    const [row] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
    return row?.email ?? null;
  }

  let lastId: string | null = null;
  pages: for (;;) {
    const after: string | null = lastId;
    const page: DigestProfile[] = await asService((tx) =>
      tx
        .select({
          id: profiles.id,
          language: profiles.language,
          time_zone: profiles.time_zone,
          digest_hour: profiles.digest_hour,
          digest_last_sent: profiles.digest_last_sent,
        })
        .from(profiles)
        .where(and(eq(profiles.digest_enabled, true), after ? gt(profiles.id, after) : undefined))
        .orderBy(asc(profiles.id))
        .limit(PAGE),
    );
    if (page.length === 0) break;
    lastId = page[page.length - 1]?.id ?? null;

    for (const profile of page) {
      const clock = summaryDue(profile, now);
      if (!clock) continue;
      if (result.sent >= MAX_SENDS) break pages;
      result.checked += 1;

      try {
        // Repeating tasks first, so missed occurrences are not reported as overdue.
        await asService((tx) => rollMissed(tx, clock, profile.id));

        const due = await asService((tx) =>
          tx
            .select({
              id: tasks.id,
              title: tasks.title,
              deadline_date: tasks.deadline_date,
              deadline_time: tasks.deadline_time,
              list: lists.name,
            })
            .from(tasks)
            .innerJoin(lists, eq(tasks.list_id, lists.id))
            .where(
              and(
                eq(tasks.user_id, profile.id),
                eq(tasks.completed, false),
                lte(tasks.deadline_date, addDays(clock.today, 7)),
              ),
            )
            .orderBy(asc(tasks.deadline_date), asc(tasks.id))
            .limit(300),
        );

        const lang: Lang = profile.language === "en" ? "en" : "hu";
        const overdue: SummaryItem[] = [];
        const today: SummaryItem[] = [];
        const upcoming: SummaryItem[] = [];
        for (const task of due) {
          if (!task.deadline_date) continue;
          const item: SummaryItem = {
            title: task.title,
            when: formatWhen(lang, task.deadline_date, task.deadline_time),
            list: task.list,
          };
          if (isPast(task, clock)) overdue.push(item);
          else if (task.deadline_date === clock.today) today.push(item);
          else upcoming.push(item);
        }

        if (overdue.length + today.length + upcoming.length === 0) {
          result.nothingToSend += 1;
          await markSent(profile.id, clock.today);
          continue;
        }

        const email = await emailOf(profile.id);
        if (!email) {
          await markSent(profile.id, clock.today);
          continue;
        }

        const token = await createUnsubscribeToken(unsubscribeSecret, profile.id);
        const data: DailySummaryProps = {
          lang,
          appUrl,
          unsubscribeUrl: unsubscribePageUrl(appUrl, token),
          dateLabel: formatDay(lang, clock.today),
          counts: { overdue: overdue.length, today: today.length, upcoming: upcoming.length },
          overdue: overdue.slice(0, PER_SECTION),
          today: today.slice(0, PER_SECTION),
          upcoming: upcoming.slice(0, PER_SECTION),
        };
        const key = `daily-summary-${profile.id}-${clock.today}`;
        const outcome = await sendTemplateEmail("daily-summary", email, {
          templateData: data,
          idempotencyKey: key,
          headers: {
            // One-click unsubscribe from the mail app (RFC 8058).
            "List-Unsubscribe": `<${unsubscribeApiUrl(appUrl, token)}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        });
        if (outcome.sent) result.sent += 1;
        await markSent(profile.id, clock.today);
      } catch (error) {
        if (error instanceof EmailSendError && error.limited) {
          // Over the sending rate or quota: the rest go out with the next run.
          result.rateLimited = true;
          break pages;
        }
        result.failed += 1;
        // Code and Resend's explanation, with every e-mail address masked.
        console.error(
          "daily summary: send failed",
          error instanceof EmailSendError
            ? `${error.code}: ${maskEmails(error.message)}`
            : error instanceof Error
              ? maskEmails(error.message)
              : error,
        );
        if (error instanceof EmailSendError && error.config) {
          // A wrong setting fails every send the same way: stop, record nothing as sent,
          // so today's summaries still go out in the first run after the fix.
          result.configError = error.code;
          break pages;
        }
        // A refusal that will not change is not tried again every hour.
        if (error instanceof EmailSendError && !error.retryable) {
          await markSent(profile.id, clock.today);
        }
      }
    }
    if (page.length < PAGE) break;
  }
  return result;
}
