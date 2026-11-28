import { AdapterSession } from './adapter-session.mjs';

export async function openSerialAdapter(serial, baudRate, onDisconnect) {
  if (!Number.isInteger(baudRate) || baudRate < 1 || baudRate > 0xffffffff) {
    throw new Error('Enter the baud rate documented for your adapter in ELM327 Health and settings.');
  }
  const port = await serial.requestPort();
  await port.open({ baudRate });
  let reader;
  let writer;
  try {
    reader = port.readable?.getReader();
    writer = port.writable?.getWriter();
    if (!reader || !writer) throw new Error('The selected serial port has no readable or writable stream.');
  } catch (error) {
    reader?.releaseLock();
    writer?.releaseLock();
    await port.close().catch(() => {});
    throw error;
  }

  const bluetooth = Boolean(port.getInfo().bluetoothServiceClassId);
  const session = new AdapterSession({
    name: bluetooth ? 'Bluetooth Classic serial adapter' : 'Serial adapter',
    async write(bytes) {
      await writer.write(bytes);
    },
    async close() {
      port.removeEventListener('disconnect', disconnect);
      await reader.cancel().catch(() => {});
      await reading;
      writer.releaseLock();
      await port.close();
    },
    onDisconnect,
  });
  const disconnect = () => session.close(new Error('Serial adapter disconnected.'));
  port.addEventListener('disconnect', disconnect);

  async function readUntilClosed() {
    let error;
    try {
      while (!session.closed) {
        const { value, done } = await reader.read();
        if (done) break;
        session.receive(value);
      }
    } catch {
      error = new Error('Could not read from the serial adapter. Check the connection and baud rate.');
    } finally {
      reader.releaseLock();
      if (!session.closed) session.close(error || new Error('Serial adapter disconnected.'));
    }
  }
  const reading = readUntilClosed();
  return session;
}
