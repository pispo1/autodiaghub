export class AdapterSession {
  #write;
  #closeTransport;
  #isConnected;
  #onDisconnect;
  #pending;
  #closing;

  constructor({ name, write, close, isConnected = () => true, onDisconnect }) {
    this.name = name;
    this.#write = write;
    this.#closeTransport = close;
    this.#isConnected = isConnected;
    this.#onDisconnect = onDisconnect;
  }

  get closed() {
    return Boolean(this.#closing);
  }

  command(command, timeout = 3500) {
    if (this.closed || !this.#isConnected()) return Promise.reject(new Error('Adapter disconnected.'));
    if (this.#pending) return Promise.reject(new Error('Adapter is busy.'));
    return new Promise((resolve, reject) => {
      const request = { buffer: '', resolve, reject, written: false, response: undefined };
      this.#pending = request;
      request.timer = setTimeout(() => {
        this.close(new Error('The adapter did not finish its reply. Reconnect and try again.'));
      }, timeout);
      const bytes = new TextEncoder().encode(command + '\r');
      this.#write(bytes).then(() => {
        request.written = true;
        this.#finishIfReady(request);
      }, () => {
        if (this.#pending === request) {
          this.close(new Error('Could not write to the adapter. Reconnect and try again.'));
        }
      });
    });
  }

  receive(bytes) {
    const request = this.#pending;
    if (!request || request.response !== undefined) return;
    request.buffer += new TextDecoder().decode(bytes);
    const prompt = request.buffer.indexOf('>');
    if (request.buffer.length > 16384) {
      this.close(new Error('The adapter sent an oversized reply.'));
    } else if (prompt !== -1) {
      request.response = request.buffer.slice(0, prompt);
      this.#finishIfReady(request);
    }
  }

  #finishIfReady(request) {
    if (this.#pending !== request || !request.written || request.response === undefined) return;
    clearTimeout(request.timer);
    this.#pending = undefined;
    request.resolve(request.response);
  }

  close(error) {
    if (this.#closing) return this.#closing;
    this.#closing = Promise.resolve().then(this.#closeTransport).catch(() => {
      // A disconnected device may already have released its transport.
    });
    const pending = this.#pending;
    this.#pending = undefined;
    if (pending) {
      clearTimeout(pending.timer);
      const failure = error || new Error('Adapter disconnected.');
      if (pending.buffer) failure.partialResponse = pending.response ?? pending.buffer;
      pending.reject(failure);
    }
    if (error) this.#onDisconnect?.(this, error);
    return this.#closing;
  }
}
