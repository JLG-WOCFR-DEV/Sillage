// Messages between the studio and an output in another browser. BroadcastChannel stays inside one browser and
// OBS embeds its own: there, the local server (serve.mjs) passes the messages on. A site online has no such
// server.
export const hasRelay = ["127.0.0.1", "localhost"].includes(location.hostname);

// receive(message) for each message of the others; opened() at each connection, also after the server restarted;
// refused() when this local server has no relay (web/ served by another tool).
export function openRelay(receive, opened, refused = () => {}) {
  let source, closed = false;
  function connect() {
    if (closed) return;
    source = new EventSource("relay");
    source.onopen = opened;
    source.onmessage = event => { try { receive(JSON.parse(event.data)); } catch {} };
    // The browser comes back by itself after a cut, but not when the very first request fails, which happens
    // now and then on a new profile. An empty message tells whether this server has a relay at all.
    source.onerror = async () => {
      if (source.readyState !== EventSource.CLOSED) return;
      const answer = await fetch("relay", { method: "POST" }).catch(() => null);
      if (answer && !answer.ok) refused(); else setTimeout(connect, 500);
    };
  }
  connect();
  // One request at a time, with everything said meanwhile: a stroke keeps its order.
  let waiting = [], busy = false;
  async function flush(last = false) {
    if ((busy && !last) || !waiting.length) return;
    const body = waiting.join("\n");
    waiting = [];
    busy = true;
    try { await fetch("relay", { method: "POST", body, keepalive: last }); } catch {}
    busy = false;
    flush();
  }
  return {
    post(message) { waiting.push(JSON.stringify(message)); flush(); },
    // The last words still leave when the page closes.
    close() { closed = true; flush(true); source.close(); }
  };
}
