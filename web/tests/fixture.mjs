import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const root = fileURLToPath(new URL('../../', import.meta.url));
const host = '127.0.0.1';
export async function freePort() {
  const listener = createServer().listen(0, host);
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  return port;
}

export async function catalog() {
  const temp = await mkdtemp(join(tmpdir(), 'soret-web-'));
  const port = await freePort();
  const base = `http://${host}:${port}`;
  let server;
  async function start(web = './web') {
    server = spawn('./soret-server', ['--data', join(temp, 'catalog'), '--web', web,
      '--host', host, '--port', String(port)], { cwd: root, stdio: 'inherit' });
    await once(server, 'spawn');
    for (let i = 0; ; i++) {
      if (server.exitCode !== null) throw new Error('Server stopped during startup');
      try { await (await fetch(base + '/health')).json(); break; }
      catch (err) { if (i >= 1200) throw err; await wait(50); }
    }
  }
  async function stop() {
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
  }
  return { temp, base, start, stop };
}

function pngRows(width, height, depth, colorType, rows) {
  function int(n) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  }
  function chunk(type, body) {
    const data = Buffer.concat([Buffer.from(type), body]);
    return Buffer.concat([int(body.length), data, int(crc32(data))]);
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([int(width), int(height), Buffer.of(depth, colorType, 0, 0, 0)])),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function png(value, width = 512, height = 384) {
  const row = Buffer.concat([Buffer.of(0), Buffer.alloc(width * 3, Buffer.of(value, 80, 90))]);
  return pngRows(width, height, 8, 2, Array(height).fill(row));
}

export function grayMatte(depth, samples) {
  const rows = Array.from({ length: 16 }, (_, y) => {
    const row = Buffer.alloc(1 + 2 * depth);
    for (let x = 0; x < 16; x++) {
      const bit = x * depth;
      row[1 + (bit >> 3)] |= samples[y * 16 + x] << (8 - depth - bit % 8);
    }
    return row;
  });
  return pngRows(16, 16, depth, 0, rows).toString('base64');
}
