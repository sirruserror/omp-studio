export class RpcError extends Error {
  constructor(message, code = null) {
    super(message);
    this.name = "RpcError";
    this.code = code;
  }
}

export class RpcClient {
  constructor(sendRaw) {
    this.sendRaw = sendRaw;
    this.seq = 0;
    this.pending = new Map();
  }

  nextId(prefix = "req") {
    this.seq += 1;
    return `${prefix}_${Date.now().toString(36)}_${this.seq}`;
  }

  send(type, payload = {}, timeoutMs = 30000, id = null) {
    const requestId = id || this.nextId();
    const frame = { ...payload, type, id: requestId };
    const deferred = Promise.withResolvers();
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            if (!this.pending.has(requestId)) return;
            this.pending.delete(requestId);
            deferred.reject(new RpcError(`OMP did not answer ${type} in time`, "timeout"));
          }, timeoutMs)
        : null;
    this.pending.set(requestId, { resolve: deferred.resolve, reject: deferred.reject, timer });
    try {
      const maybe = this.sendRaw(frame);
      if (maybe && typeof maybe.catch === "function") {
        maybe.catch((err) => {
          const entry = this.pending.get(requestId);
          if (!entry) return;
          this.pending.delete(requestId);
          if (entry.timer) clearTimeout(entry.timer);
          entry.reject(err instanceof Error ? err : new RpcError(String(err)));
        });
      }
    } catch (err) {
      this.pending.delete(requestId);
      if (timer) clearTimeout(timer);
      return Promise.reject(err instanceof Error ? err : new RpcError(String(err)));
    }
    return deferred.promise;
  }

  /** Returns true when the frame was a response to a pending request. */
  handleFrame(frame) {
    if (!frame || typeof frame !== "object" || frame.type !== "response") return false;
    const id = frame.id;
    if (typeof id !== "string") return false;
    const entry = this.pending.get(id);
    if (!entry) return false;
    this.pending.delete(id);
    if (entry.timer) clearTimeout(entry.timer);
    if (frame.success === true) {
      entry.resolve(frame.data === undefined ? null : frame.data);
    } else {
      entry.reject(new RpcError(frame.error || `${frame.command || "RPC"} failed`, frame.code || null));
    }
    return true;
  }

  rejectAll(message = "OMP runtime disconnected") {
    for (const [id, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(new RpcError(message, "disconnected"));
      this.pending.delete(id);
    }
  }
}
