import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTypescriptModule } from './loadTypescriptModule.mjs';

const profile = { nickname: 'Player', email: 'player@example.com' };
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

function createUserService(fetch) {
  return loadTypescriptModule('src/api/user.ts', {
    mocks: { './config.ts': { API_BASE_URL: '/api' } },
    globals: { fetch, FormData },
  }).userService;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

test('profile/upload/delete each fetch a fresh CSRF token after the previous token expires', async () => {
  let csrfRequests = 0;
  let validToken;
  const mutations = [];
  const service = createUserService(async (url, options) => {
    if (url.endsWith('/csrf-token')) {
      assert.equal(options.cache, 'no-store', 'fresh tokens must bypass the HTTP cache');
      validToken = `csrf-${++csrfRequests}`;
      return json({ csrf_token: validToken });
    }
    const token = options.headers['X-CSRF-Token'];
    mutations.push({ method: options.method, token });
    if (token !== validToken) return json({ error: 'csrf token expired' }, 403);
    return json({ id: 'user', avatarUrl: '/avatar.png' });
  });

  await service.updateProfile('jwt', profile);
  validToken = 'expired';
  await service.uploadAvatar('jwt', new File(['image'], 'avatar.png', { type: 'image/png' }));
  validToken = 'expired';
  await service.deleteAvatar('jwt');

  assert.equal(csrfRequests, 3);
  assert.deepEqual(mutations, [
    { method: 'PUT', token: 'csrf-1' },
    { method: 'POST', token: 'csrf-2' },
    { method: 'DELETE', token: 'csrf-3' },
  ]);
});

test('simultaneous mutations share only the in-flight CSRF request', async () => {
  const gate = deferred();
  let csrfRequests = 0;
  const tokens = [];
  const service = createUserService(async (url, options) => {
    if (url.endsWith('/csrf-token')) {
      csrfRequests += 1;
      if (csrfRequests === 1) await gate.promise;
      return json({ csrf_token: `csrf-${csrfRequests}` });
    }
    tokens.push(options.headers['X-CSRF-Token']);
    return json({ id: 'user', avatarUrl: null });
  });

  const first = service.updateProfile('jwt', profile);
  const second = service.deleteAvatar('jwt');
  assert.equal(csrfRequests, 1);
  gate.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(tokens, ['csrf-1', 'csrf-1']);

  await service.updateProfile('jwt', profile);
  assert.equal(csrfRequests, 2, 'fulfilled token is not cached for later mutations');
  assert.equal(tokens.at(-1), 'csrf-2');
});

test('in-flight CSRF deduplication stays separate for different auth tokens', async () => {
  const gate = deferred();
  const csrfAuth = [];
  const mutationAuth = [];
  const service = createUserService(async (url, options) => {
    const auth = options.headers.Authorization;
    if (url.endsWith('/csrf-token')) {
      csrfAuth.push(auth);
      await gate.promise;
      return json({ csrf_token: `csrf:${auth}` });
    }
    mutationAuth.push([auth, options.headers['X-CSRF-Token']]);
    return json({ id: 'user', avatarUrl: null });
  });

  const requests = [
    service.updateProfile('jwt-1', profile),
    service.deleteAvatar('jwt-1'),
    service.updateProfile('jwt-2', profile),
  ];
  assert.deepEqual(csrfAuth, ['Bearer jwt-1', 'Bearer jwt-2']);
  gate.resolve();
  await Promise.all(requests);
  for (const [auth, csrf] of mutationAuth) assert.equal(csrf, `csrf:${auth}`);
});

for (const failure of ['network', 'http']) {
  test(`failed ${failure} CSRF request is shared and then removed so retry can succeed`, async () => {
    const gate = deferred();
    let csrfRequests = 0;
    let mutations = 0;
    const service = createUserService(async (url) => {
      if (url.endsWith('/csrf-token')) {
        csrfRequests += 1;
        if (csrfRequests === 1) {
          await gate.promise;
          if (failure === 'network') throw new Error('network unavailable');
          return json({ error: 'csrf unavailable' }, 503);
        }
        return json({ csrf_token: 'fresh-after-failure' });
      }
      mutations += 1;
      return json({ id: 'user' });
    });

    const pending = [service.updateProfile('jwt', profile), service.deleteAvatar('jwt')];
    const outcomes = Promise.allSettled(pending);
    assert.equal(csrfRequests, 1);
    gate.resolve();
    for (const result of await outcomes) assert.equal(result.status, 'rejected');
    assert.equal(mutations, 0);

    await service.updateProfile('jwt', profile);
    assert.equal(csrfRequests, 2);
    assert.equal(mutations, 1);
  });
}

test('a mutation rejected with 403 is not automatically repeated', async () => {
  let csrfRequests = 0;
  let mutations = 0;
  const service = createUserService(async (url) => {
    if (url.endsWith('/csrf-token')) {
      csrfRequests += 1;
      return json({ csrf_token: 'fresh' });
    }
    mutations += 1;
    return json({ error: 'forbidden' }, 403);
  });
  await assert.rejects(service.updateProfile('jwt', profile), /forbidden/);
  assert.equal(csrfRequests, 1);
  assert.equal(mutations, 1);
});
