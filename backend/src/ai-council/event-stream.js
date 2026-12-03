/**
 * event-stream.js — Server-Sent Events (SSE) broadcaster & replay buffer for live AI Council debate updates
 */

export class CouncilEventStream {
  constructor() {
    this.streams = new Map(); // sessionId -> { clients: Set<res>, history: Array }
  }

  _ensure(sessionId) {
    if (!this.streams.has(sessionId)) {
      this.streams.set(sessionId, { clients: new Set(), history: [] });
    }
    if (this.streams.size > 200) {
      const oldest = this.streams.keys().next().value;
      if (oldest) this.streams.delete(oldest);
    }
    return this.streams.get(sessionId);
  }

  emitEvent(sessionId, eventType, payload = {}) {
    const channel = this._ensure(sessionId);
    const event = {
      id: channel.history.length + 1,
      type: eventType,
      timestamp: new Date().toISOString(),
      ...payload,
    };
    channel.history.push(event);
    if (channel.history.length > 200) {
      channel.history.shift();
    }

    const serialized = `id: ${event.id}\nevent: ${eventType}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of channel.clients) {
      try {
        res.write(serialized);
      } catch {
        channel.clients.delete(res);
      }
    }
    return event;
  }

  subscribe(sessionId, res) {
    const channel = this._ensure(sessionId);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    // Replay past events so clients connecting mid-debate or just after completion see real history
    for (const ev of channel.history) {
      res.write(`id: ${ev.id}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
    }

    channel.clients.add(res);
    return () => {
      channel.clients.delete(res);
    };
  }

  getHistory(sessionId) {
    return this.streams.get(sessionId)?.history || [];
  }
}
