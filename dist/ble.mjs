import { AdapterSession } from './adapter-session.mjs';

export const serviceUuid = (input) => {
  const uuid = input.trim().toLowerCase();
  const short = uuid.replace(/^0x/, '');
  if (/^(?:[0-9a-f]{4}|[0-9a-f]{8})$/.test(short)) {
    return short.padStart(8, '0') + '-0000-1000-8000-00805f9b34fb';
  }
  if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(uuid)) return uuid;
  throw new Error('Enter a valid 16-bit, 32-bit, or 128-bit BLE service UUID.');
};

const iCarPro2S = {
  service: serviceUuid('18f0'),
  writer: serviceUuid('2af1'),
  reader: serviceUuid('2af0'),
};

const commonServices = [
  iCarPro2S.service,
  serviceUuid('fff0'),
  serviceUuid('ffe0'),
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
];

export function chooseAdapter(bluetooth, customService) {
  const services = customService ? [serviceUuid(customService)] : commonServices;
  return bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: services })
    .then((device) => ({ device, services }));
}

async function findChannel(server, services) {
  for (const uuid of services) {
    let service;
    try {
      service = await server.getPrimaryService(uuid);
    } catch (error) {
      if (error.name !== 'NotFoundError') throw error;
      continue;
    }
    const characteristics = await service.getCharacteristics();
    const writers = characteristics.filter(({ properties }) =>
      properties.write || properties.writeWithoutResponse);
    const readers = characteristics.filter(({ properties }) =>
      properties.notify || properties.indicate);
    if (uuid === iCarPro2S.service) {
      const writer = writers.find((candidate) => candidate.uuid === iCarPro2S.writer);
      const reader = readers.find((candidate) => candidate.uuid === iCarPro2S.reader);
      if (writer && reader) return { writer, reader };
    }
    if (writers.length === 1 && readers.length === 1) {
      return { writer: writers[0], reader: readers[0] };
    }
  }
  throw new Error('No unambiguous BLE command and response channel found. Check the adapter’s service UUID and BLE support.');
}

export async function openAdapter({ device, services }, onDisconnect) {
  try {
    const server = await device.gatt.connect();
    const { writer, reader } = await findChannel(server, services);
    const session = new AdapterSession({
      name: device.name || 'BLE adapter',
      isConnected: () => device.gatt.connected,
      async write(bytes) {
        if (writer.properties.write && typeof writer.writeValueWithResponse === 'function') {
          await writer.writeValueWithResponse(bytes);
        } else if (writer.properties.writeWithoutResponse && typeof writer.writeValueWithoutResponse === 'function') {
          await writer.writeValueWithoutResponse(bytes);
        } else {
          await writer.writeValue(bytes);
        }
      },
      close() {
        reader.removeEventListener('characteristicvaluechanged', receive);
        device.removeEventListener('gattserverdisconnected', disconnect);
        if (device.gatt.connected) device.gatt.disconnect();
      },
      onDisconnect,
    });
    const receive = (event) => session.receive(event.target.value);
    const disconnect = () => session.close(new Error('Adapter disconnected.'));
    device.addEventListener('gattserverdisconnected', disconnect);
    reader.addEventListener('characteristicvaluechanged', receive);
    try {
      await reader.startNotifications();
      if (!device.gatt.connected) throw new Error('Adapter disconnected during setup.');
      return session;
    } catch (error) {
      await session.close();
      throw error;
    }
  } catch (error) {
    if (device.gatt?.connected) device.gatt.disconnect();
    throw error;
  }
}
