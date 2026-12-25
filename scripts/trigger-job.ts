// Calls one of the app's scheduled job routes. A Railway cron service runs this
// (`bun run trigger-job`) with JOB_URL, e.g.
// https://<address>/api/public/jobs/daily-summary, and CRON_SECRET. A failed call exits
// non-zero, so the failure shows in the cron service's run log.
//
// Two cron services: daily-summary every hour ("0 * * * *") and google-calendar-channels
// once a day. Railway cron schedules are in UTC.

const jobUrl = process.env["JOB_URL"];
const secret = process.env["CRON_SECRET"];

if (!jobUrl || !secret) {
  console.error("trigger-job: JOB_URL and CRON_SECRET must be set.");
  process.exit(1);
}

const url = new URL(jobUrl);
if (url.protocol !== "https:" && url.hostname !== "localhost") {
  console.error("trigger-job: JOB_URL must be an https address.");
  process.exit(1);
}

try {
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
  const body = (await response.text()).slice(0, 2000);
  console.log(`trigger-job: ${url.pathname} answered ${response.status}`);
  if (body) console.log(body);
  process.exit(response.ok ? 0 : 1);
} catch (error) {
  console.error(
    `trigger-job: ${url.pathname} failed:`,
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
}

export {};
