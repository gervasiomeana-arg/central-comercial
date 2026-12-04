import assert from 'node:assert/strict';
import net, {type Socket} from 'node:net';
import test from 'node:test';
import {testConnectorReal} from '../server/connectors.js';
import type {ConnectorInfo} from '../src/types.js';

const smtp = (port: string): ConnectorInfo => ({
  id:'prueba-smtp',name:'SMTP local',status:'pendiente_conexion',statusDescription:'',missingRequirements:[],
  type:'email_smtp', configSummary:{host:'127.0.0.1', port},
});

test('rejects invalid SMTP ports without throwing', async () => {
  for (const port of ['70000','587foo','0','-1']) {
    const result = await testConnectorReal(smtp(port));
    assert.equal(result.success,false);
    assert.match(result.message,/Puerto SMTP inválido/);
  }
});

async function withSmtp(handler: (socket: Socket) => void) {
  const server = net.createServer(handler);
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    return await testConnectorReal(smtp(String(address.port)));
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

test('reports an SMTP socket that closes without a greeting', {timeout:2000}, async () => {
  const result = await withSmtp(socket => socket.end());
  assert.equal(result.success,false);
  assert.match(result.message,/cerró la conexión/);
});

test('recognizes a fragmented SMTP greeting and rejects a non-SMTP response', async () => {
  const accepted = await withSmtp(socket => {
    socket.write('2');
    setTimeout(() => socket.end('20 localhost ready\r\n'),20);
  });
  assert.equal(accepted.success,true);
  assert.equal(accepted.providerResponse.banner,'220 localhost ready');
  const rejected = await withSmtp(socket => socket.end('HTTP/1.1 200 OK\r\n'));
  assert.equal(rejected.success,false);
  assert.match(rejected.message,/saludo SMTP 220/);
});
