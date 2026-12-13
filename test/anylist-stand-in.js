// A local HTTP server standing in for www.anylist.com, so tests run the real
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
 * Start the stand-in. `userData` is the PBUserDataResponse fields the sync
 * endpoint returns; `respond(request, res)` may answer a request itself by
 * returning true. `client()` returns an AnyList instance pointed at the
 * stand-in, signed in without a login.
 */
export async function startAnyListStandIn() {
  const standIn = {
    requests: [],
    userData: {
      shoppingListsResponse: {
        newLists: [{ identifier: 'groceries', name: 'Groceries', timestamp: 1, items: [] }],
        listResponses: [],
      },
      mealPlanningCalendarResponse: { calendarId: 'calendar', events: [] },
      recipeDataResponse: { recipeDataId: 'recipe-data', recipes: [] },
    },
    respond: null,
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const request = { url: req.url, body: Buffer.concat(chunks) };
      standIn.requests.push(request);
      if (standIn.respond && standIn.respond(request, res)) return;
      if (req.url === '/data/user-data/get') {
        res.end(new pb.PBUserDataResponse(standIn.userData).toBuffer());
        return;
      }
      res.end('');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const prefixUrl = `http://127.0.0.1:${server.address().port}`;

  // Signing in would reach the real AnyList; these tests never may.
  const login = AnyList.prototype.login;
  AnyList.prototype.login = () => { throw new Error('the AnyList stand-in does not sign in'); };

  standIn.client = () => {
    const anyList = new AnyList({ email: 'x', password: 'x', credentialsFile: null });
    anyList.authClient = anyList.authClient.extend({ prefixUrl });
    anyList.client = anyList.client.extend({ prefixUrl });
    anyList.clientId = 'test-client';
    anyList.accessToken = 'test-token';
    return anyList;
  };

  standIn.close = async () => {
    AnyList.prototype.login = login;
    await new Promise((resolve) => server.close(resolve));
  };

  return standIn;
}
