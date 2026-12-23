import { RealtimeClient, REALTIME_SUBSCRIBE_STATES } from "@supabase/realtime-js";
import type { RealtimePort } from "./ports";

/**
 * Hears that there is something newer, never what: the ticket itself always
 * comes from the server, so a ping lost here only makes paper late.
 */
export function supabaseRealtime(): RealtimePort {
  return {
    connect(to, onPing, onState) {
      const client = new RealtimeClient(`${to.url.replace(/\/+$/, "")}/realtime/v1`, {
        params: { apikey: to.anonKey },
        // Never long: shop wifi comes back in the middle of a rush.
        reconnectAfterMs: (tries: number) => [1_000, 2_000, 5_000, 10_000][tries - 1] ?? 15_000,
      });
      let open = true;
      const channel = client.channel(to.topic, { config: { broadcast: { self: false } } });
      channel.on("broadcast", { event: "ping" }, () => {
        if (open) onPing();
      });
      channel.subscribe((s) => {
        if (open) onState(s === REALTIME_SUBSCRIBE_STATES.SUBSCRIBED);
      });
      return () => {
        open = false;
        void channel.unsubscribe();
        void client.disconnect();
      };
    },
  };
}
