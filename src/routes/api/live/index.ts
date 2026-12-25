import { createFileRoute } from "@tanstack/react-router";

// Server-sent events for the signed-in user's open pages: "blocks" when their planned
// blocks changed in the background. See src/lib/live-events.server.ts.
const PING_MS = 25_000;

export const Route = createFileRoute("/api/live/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { getSessionUserId } = await import("@/lib/auth.server");
        const userId = await getSessionUserId(request.headers);
        if (!userId) return new Response("Unauthorized", { status: 401 });
        const { subscribeLiveEvents } = await import("@/lib/live-events.server");

        const encoder = new TextEncoder();
        let stop = () => {};
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const send = (text: string) => {
              try {
                controller.enqueue(encoder.encode(text));
              } catch {
                stop();
              }
            };
            const unsubscribe = subscribeLiveEvents(userId, (event) =>
              send(`event: ${event}\ndata: {}\n\n`),
            );
            // Keeps proxies from closing a quiet connection.
            const ping = setInterval(() => send(": ping\n\n"), PING_MS);
            stop = () => {
              clearInterval(ping);
              unsubscribe();
            };
            request.signal.addEventListener("abort", () => {
              stop();
              try {
                controller.close();
              } catch {
                // already closed
              }
            });
            send("retry: 10000\n\n");
          },
          cancel() {
            stop();
          },
        });
        return new Response(stream, {
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-store, no-transform",
            "X-Accel-Buffering": "no",
          },
        });
      },
    },
  },
});
