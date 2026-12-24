import { UserVisibleError } from '../shared/errors';
import { isIP } from 'node:net';

export interface CameraEndpoint {
  address: string;
  port: number;
}
const invalid = () => new UserVisibleError('摄像头传输数据格式无效。');

export function frame(type: number, body: Buffer = Buffer.alloc(0)): Buffer {
  if (body.length > 65503) throw invalid();
  const result = Buffer.alloc(4 + body.length);
  result[0] = 0xf1;
  result[1] = type;
  result.writeUInt16BE(body.length, 2);
  body.copy(result, 4);
  return result;
}

export function parseFrame(data: Buffer): { type: number; body: Buffer } | undefined {
  if (
    data.length < 4 ||
    data.length > 65507 ||
    data[0] !== 0xf1 ||
    data.readUInt16BE(2) !== data.length - 4
  )
    return;
  return { type: data[1], body: data.subarray(4) };
}

export function encodeUid(uid: string): Buffer {
  const parts = /^([A-Z]{1,8})-([0-9]{1,10})-([A-Z]{1,8})$/.exec(uid);
  if (!parts || Number(parts[2]) > 0xffffffff) throw invalid();
  const bytes = Buffer.alloc(20);
  bytes.write(parts[1], 0, 'ascii');
  bytes.writeUInt32BE(Number(parts[2]), 8);
  bytes.write(parts[3], 12, 'ascii');
  return bytes;
}

export function publicIPv4(ip: string): boolean {
  if (isIP(ip) !== 4) return false;
  const [a, b, c] = ip.split('.').map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

export function relayServers(initString: string): string[] {
  const encoded = initString.split(':', 1)[0];
  if (!/^[A-P]{2,4096}$/.test(encoded) || encoded.length % 2) throw invalid();
  const table = Buffer.from(
    '4959433db5bf6da347534f6165e371e9677f02030badb3892b2f35c16b8b959711e5a70deff1050783fb9d3bc5c713171d1f2529d3df',
    'hex',
  );
  const decoded = Buffer.alloc(encoded.length / 2);
  let previous = 0x39;
  for (let index = 0; index < decoded.length; index++) {
    const value =
      ((encoded.charCodeAt(index * 2) - 65) << 4) | (encoded.charCodeAt(index * 2 + 1) - 65);
    decoded[index] = value ^ table[index % table.length] ^ previous;
    previous ^= decoded[index];
  }
  const value = decoded.toString('ascii').replace(/\0+$/, '');
  if (!/^[0-9.,]+$/.test(value)) throw invalid();
  const endpoints = value.replace(/,$/, '').split(',');
  if (!endpoints.length || endpoints.length > 8 || !endpoints.every(publicIPv4)) throw invalid();
  return [...new Set(endpoints)];
}

export function address16(endpoint: CameraEndpoint): Buffer {
  if (
    isIP(endpoint.address) !== 4 ||
    !Number.isInteger(endpoint.port) ||
    endpoint.port < 1 ||
    endpoint.port > 65535
  )
    throw invalid();
  const bytes = Buffer.alloc(16);
  bytes[1] = 2;
  bytes.writeUInt16LE(endpoint.port, 2);
  Buffer.from(endpoint.address.split('.').map(Number).reverse()).copy(bytes, 4);
  return bytes;
}

export function decodeAddress16(bytes: Buffer): CameraEndpoint {
  if (
    bytes.length !== 16 ||
    bytes[0] !== 0 ||
    bytes[1] !== 2 ||
    bytes.readUInt16LE(2) === 0 ||
    bytes.subarray(8).some((x) => x !== 0)
  )
    throw invalid();
  return { address: [...bytes.subarray(4, 8)].reverse().join('.'), port: bytes.readUInt16LE(2) };
}

export function sessionLink(request: Buffer, uid: Buffer, local: CameraEndpoint): Buffer {
  if (
    request.length !== 88 ||
    request[0] !== 0xa1 ||
    request[1] !== 1 ||
    !request.subarray(20, 40).equals(uid)
  )
    throw invalid();
  const external = decodeAddress16(request.subarray(40, 56));
  const reply = Buffer.from(request);
  reply[1] = 2;
  Buffer.from('feffffff', 'hex').copy(reply, 56);
  Buffer.from(request.subarray(4, 8)).reverse().copy(reply, 60);
  address16(local).copy(reply, 64);
  reply[80] = 2;
  reply[81] = 0;
  reply.writeUInt16BE(external.port, 82);
  Buffer.from(external.address.split('.').map(Number)).copy(reply, 84);
  return reply;
}

export function message(body: Buffer): Buffer {
  const bytes = Buffer.alloc(body.length + 4);
  bytes.writeUInt32BE(body.length);
  body.copy(bytes, 4);
  return bytes;
}

export function command(type: number, body: Buffer = Buffer.alloc(0)): Buffer {
  const value = Buffer.alloc(body.length + 4);
  value.writeUInt32BE(type);
  body.copy(value, 4);
  return message(value);
}

export function dataFrame(channel: number, sequence: number, payload: Buffer): Buffer {
  const body = Buffer.alloc(4 + payload.length);
  body[0] = 0xd1;
  body[1] = channel;
  body.writeUInt16BE(sequence, 2);
  payload.copy(body, 4);
  return frame(0xd0, body);
}

export function ackFrame(channel: number, sequences: number[]): Buffer {
  if (!sequences.length || sequences.length > 256) throw invalid();
  const body = Buffer.alloc(4 + sequences.length * 2);
  body[0] = 0xd1;
  body[1] = channel;
  body.writeUInt16BE(sequences.length, 2);
  sequences.forEach((value, index) => body.writeUInt16BE(value, index * 2 + 4));
  return frame(0xd1, body);
}

export function parseAck(body: Buffer): { channel: number; sequences: number[] } | undefined {
  if (body.length < 6 || body[0] !== 0xd1 || ![0, 2].includes(body[1])) return;
  const count = body.readUInt16BE(2);
  if (count > 256 || count * 2 + 4 !== body.length) return;
  return {
    channel: body[1],
    sequences: Array.from({ length: count }, (_, i) => body.readUInt16BE(4 + i * 2)),
  };
}

export class ReceiveWindow {
  private pending = new Map<number, Buffer>();
  private bytes = 0;
  constructor(
    private next = 0,
    private limit = 512,
  ) {}
  push(sequence: number, bytes: Buffer): Buffer[] {
    const distance = (sequence - this.next + 65536) % 65536;
    if (distance >= 32768) return [];
    if (distance >= this.limit || bytes.length > 65500) throw invalid();
    if (!this.pending.has(sequence)) {
      if (this.bytes + bytes.length > 2 * 1024 * 1024) throw invalid();
      this.pending.set(sequence, Buffer.from(bytes));
      this.bytes += bytes.length;
    }
    const ready: Buffer[] = [];
    while (this.pending.has(this.next)) {
      const part = this.pending.get(this.next)!;
      this.bytes -= part.length;
      ready.push(part);
      this.pending.delete(this.next);
      this.next = (this.next + 1) & 65535;
    }
    return ready;
  }
}

export class MessageStream {
  private header = Buffer.alloc(4);
  private body?: Buffer;
  private offset = 0;
  constructor(private limit = 1024 * 1024) {}
  push(bytes: Buffer): Buffer[] {
    if (this.offset + (this.body ? 4 : 0) + bytes.length > this.limit + 65536) throw invalid();
    const result: Buffer[] = [];
    let start = 0;
    while (start < bytes.length) {
      const target = this.body ?? this.header;
      const copied = bytes.copy(target, this.offset, start);
      start += copied;
      this.offset += copied;
      if (this.offset < target.length) break;
      this.offset = 0;
      if (this.body) {
        result.push(this.body);
        this.body = undefined;
      } else {
        const size = this.header.readUInt32BE();
        if (!size || size > this.limit) throw invalid();
        this.body = Buffer.allocUnsafe(size);
      }
    }
    return result;
  }
}
