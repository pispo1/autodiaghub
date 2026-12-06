export class AdapterSession {
  #write;
  #closeTransport;
  #isConnected;
  #onDisconnect;
  #pending;
  #monitor;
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
    if (this.#pending || this.#monitor) return Promise.reject(new Error('Adapter is busy.'));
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

  monitor(onLine) {
    if (this.closed || !this.#isConnected()) throw new Error('Adapter disconnected.');
    if (this.#pending || this.#monitor) throw new Error('Adapter is busy.');
    const stream = { onLine, buffer: '' };
    const done = new Promise((resolve, reject) => Object.assign(stream, { resolve, reject }));
    this.#monitor = stream;
    const send = async (text) => {
      try {
        await this.#write(new TextEncoder().encode(text));
      } catch {
        if (this.#monitor === stream) this.close(new Error('Could not write to the adapter. Reconnect and try again.'));
      }
    };
    const start = send('ATMA\r');
    let writing = start;
    return {
      done: done.then(() => writing),
      stop: async () => {
        if (this.#monitor !== stream || stream.stopping) return;
        stream.stopping = true;
        stream.timer = setTimeout(() => this.close(new Error('The adapter did not exit monitoring. Reconnect and try again.')), 3500);
        await start;
        if (this.#monitor === stream) {
          writing = send(' ');
          await writing;
        }
      },
    };
  }

  #receiveMonitor(stream, text) {
    stream.buffer += text;
    const prompt = stream.buffer.indexOf('>');
    const parts = (prompt < 0 ? stream.buffer : stream.buffer.slice(0, prompt)).split(/[\r\n]/);
    stream.buffer = prompt < 0 ? parts.pop() : '';
    if (stream.buffer.length > 128) {
      this.close(new Error('The adapter sent invalid monitor output. Reconnect and try again.'));
      return;
    }
    for (const line of parts) {
      if (line.trim()) stream.onLine(line.trim());
    }
    if (prompt >= 0) {
      clearTimeout(stream.timer);
      this.#monitor = undefined;
      stream.resolve();
    }
  }

  receive(bytes) {
    if (this.#monitor) {
      this.#receiveMonitor(this.#monitor, new TextDecoder().decode(bytes));
      return;
    }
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
    const monitor = this.#monitor;
    this.#monitor = undefined;
    if (monitor) {
      clearTimeout(monitor.timer);
      monitor.reject(error || new Error('Adapter disconnected.'));
    }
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
