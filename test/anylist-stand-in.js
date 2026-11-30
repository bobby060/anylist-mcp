// A local server standing in for www.anylist.com, so tests run the real
// anylist-js client without sending AnyList any traffic.
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../anylist-js/lib/index.js', import.meta.url));
export const AnyList = require('./index.js');

export const pb = new AnyList({ email: 'x', password: 'x', credentialsFile: null }).protobuf;

/** The multipart part named `name` in a request body, or undefined. */
export function formPart(body, name) {
  const text = body.toString('latin1');
  const start = text.indexOf(`name="${name}"`);
  if (start === -1) return undefined;
  const dataStart = text.indexOf('\r\n\r\n', start) + 4;
  const dataEnd = text.indexOf('\r\n--', dataStart);
  return Buffer.from(text.slice(dataStart, dataEnd), 'latin1');
}

/**
 * Start the stand-in. `userData` is the PBUserDataResponse fields the
 * data/user-data/get endpoint returns; every request is recorded in
 * `requests`. `attach(anyList)` points an AnyList instance at the stand-in.
 */
export async function startAnyListStandIn() {
  const standIn = { requests: [], userData: {} };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const request = { url: req.url, body: Buffer.concat(chunks) };
      standIn.requests.push(request);
      if (req.url === '/data/user-data/get') {
        res.end(new pb.PBUserDataResponse(standIn.userData).toBuffer());
        return;
      }
      res.end('');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const prefixUrl = `http://127.0.0.1:${server.address().port}`;

  standIn.attach = (anyList) => {
    anyList.authClient = anyList.authClient.extend({ prefixUrl });
    anyList.client = anyList.client.extend({ prefixUrl });
    return anyList;
  };

  standIn.close = () => new Promise((resolve) => server.close(resolve));

  return standIn;
}
