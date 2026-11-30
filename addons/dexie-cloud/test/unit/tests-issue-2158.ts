import { module, ok, equal, deepEqual, strictEqual } from 'qunit';
import Dexie from 'dexie';
import { firstValueFrom } from 'rxjs';
import { filter } from 'rxjs/operators';
import { promisedTest } from '../promisedTest';
import dexieCloud, { DexieCloudTable } from '../../src/dexie-cloud-client';
import { TSON } from '../../src/TSON';
import type { SyncResponse, TokenFinalResponse } from 'dexie-cloud-common';

module('issue-2158');

const DB_URL = 'https://mock-issue-2158.dexie.cloud';

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function getRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function createSyncResponse(
  overrides: Partial<SyncResponse> = {}
): SyncResponse {
  return {
    serverRevision: 'rev-1',
    dbId: 'db-1',
    realms: ['user1'],
    inviteRealms: [],
    schema: {
      items: {
        markedForSync: true,
        generatedGlobalId: true,
        idPrefix: 'itm',
      },
    },
    changes: [],
    rejections: [],
    yMessages: [],
    ...overrides,
  };
}

function createTokenResponse(
  overrides: Partial<TokenFinalResponse> = {}
): TokenFinalResponse {
  return {
    type: 'tokens',
    claims: { sub: 'user1', email: 'user1@test.local', license: 'ok' },
    userType: 'eval',
    accessToken: 'tok-initial',
    accessTokenExpiration: Date.now() + 60 * 60 * 1000,
    refreshToken: 'ref-1',
    refreshTokenExpiration: Date.now() + 24 * 60 * 60 * 1000,
    data: { test_string: 'initial' },
    ...overrides,
  };
}

async function setupLoggedInDb(
  dbName: string,
  getTokenResponse: () => TokenFinalResponse,
  getSyncResponse: () => SyncResponse,
  onTokenRefresh: () => void,
  onSync: () => void
) {
  await Dexie.delete(dbName);
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = getRequestUrl(input);
    if (url === `${DB_URL}/token`) {
      onTokenRefresh();
      return new Response(JSON.stringify(getTokenResponse()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === `${DB_URL}/sync`) {
      onSync();
      const headers = init?.headers as Record<string, string> | undefined;
      const isAuthorized = !!headers?.Authorization;
      const syncRes = isAuthorized
        ? getSyncResponse()
        : createSyncResponse({ realms: [], schema: {} });
      return new Response(TSON.stringify(syncRes), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return originalFetch(input, init);
  };

  const db = new Dexie(dbName, { addons: [dexieCloud] }) as Dexie & {
    items: DexieCloudTable<{ id: string; title: string }, 'id'>;
  };
  db.version(1).stores({ items: '@id, title' });
  db.cloud.configure({
    databaseUrl: DB_URL,
    requireAuth: false,
    disableWebSocket: true,
    nameSuffix: false,
    fetchTokens: async () => getTokenResponse(),
  });

  await db.open();
  const loginSyncDone = firstValueFrom(db.cloud.events.syncComplete);
  await db.cloud.login();
  await loginSyncDone;
  await firstValueFrom(
    db.cloud.persistedSyncState.pipe(
      filter((s) => !!s?.realms?.includes('user1'))
    )
  );

  return {
    db,
    cleanup: async () => {
      window.fetch = originalFetch;
      db.close();
      await Dexie.delete(dbName);
    },
  };
}

promisedTest(
  'issue #2158: db.cloud.sync() pulls server changes and updates currentUser.data after reactivation',
  async () => {
    let tokenRefreshCalls = 0;
    let syncCalls = 0;
    let currentTokenResponse = createTokenResponse();
    let currentSyncResponse = createSyncResponse();

    const { db, cleanup } = await setupLoggedInDb(
      'issue2158-reactivation-' + Date.now(),
      () => currentTokenResponse,
      () => currentSyncResponse,
      () => tokenRefreshCalls++,
      () => syncCalls++
    );

    try {
      // Simulate user becoming deactivated while offline/between syncs
      await db.table('$logins').update('user1', {
        accessToken: 'tok-deactivated',
        license: { type: 'eval', status: 'deactivated' },
        data: { test_string: 'test set to deactivated' },
      });
      await firstValueFrom(
        db.cloud.currentUser.pipe(
          filter((u) => u.license?.status === 'deactivated')
        )
      );
      strictEqual(
        db.cloud.currentUser.value.data?.test_string,
        'test set to deactivated',
        'precondition: user is deactivated with deactivated data'
      );

      // Ensure syncState timestamp advances strictly on next sync
      await sleep(10);

      tokenRefreshCalls = 0;
      syncCalls = 0;
      currentTokenResponse = createTokenResponse({
        claims: { sub: 'user1', email: 'user1@test.local', license: 'ok' },
        userType: 'prod',
        accessToken: 'tok-reactivated',
        data: {
          test_string: 'test set to production',
          nested: { active: true },
        },
      });
      currentSyncResponse = createSyncResponse({
        serverRevision: 'rev-2',
        changes: [
          {
            table: 'items',
            muts: [
              {
                type: 'insert',
                keys: ['itm-server-1'],
                values: [
                  {
                    id: 'itm-server-1',
                    title: 'Created while deactivated',
                    realmId: 'user1',
                    owner: 'user1',
                  },
                ],
              },
            ],
          },
        ],
      });

      // Call default db.cloud.sync() (default purpose: 'push', no local changes)
      await db.cloud.sync();

      equal(tokenRefreshCalls, 1, 'access token was refreshed');
      equal(syncCalls, 1, 'pull sync was triggered after license recovered');
      strictEqual(
        db.cloud.currentUser.value.license?.status,
        'ok',
        'currentUser.value.license.status is immediately ok after sync() resolves'
      );
      strictEqual(
        db.cloud.currentUser.value.license?.type,
        'prod',
        'currentUser.value.license.type is immediately prod after sync() resolves'
      );
      deepEqual(
        db.cloud.currentUser.value.data,
        {
          test_string: 'test set to production',
          nested: { active: true },
        },
        'currentUser.value.data is immediately updated after sync() resolves'
      );
      const pulledItem = await db.items.get('itm-server-1');
      ok(pulledItem, 'server-side change created while deactivated was pulled');
      equal(
        pulledItem?.title,
        'Created while deactivated',
        'pulled item has expected title'
      );
    } finally {
      await cleanup();
    }
  }
);

promisedTest(
  'issue #2158: db.cloud.sync() updates currentUser.value immediately even if license remains deactivated',
  async () => {
    let tokenRefreshCalls = 0;
    let syncCalls = 0;
    let currentTokenResponse = createTokenResponse();
    const currentSyncResponse = createSyncResponse();

    const { db, cleanup } = await setupLoggedInDb(
      'issue2158-still-deactivated-' + Date.now(),
      () => currentTokenResponse,
      () => currentSyncResponse,
      () => tokenRefreshCalls++,
      () => syncCalls++
    );

    try {
      await db.table('$logins').update('user1', {
        accessToken: 'tok-deactivated-1',
        license: { type: 'eval', status: 'deactivated' },
        data: { step: 1 },
      });
      await firstValueFrom(
        db.cloud.currentUser.pipe(
          filter((u) => u.license?.status === 'deactivated')
        )
      );

      tokenRefreshCalls = 0;
      syncCalls = 0;
      currentTokenResponse = createTokenResponse({
        claims: {
          sub: 'user1',
          email: 'user1@test.local',
          license: 'deactivated',
        },
        userType: 'eval',
        accessToken: 'tok-deactivated-2',
        data: { step: 2 },
      });

      await db.cloud.sync();

      equal(tokenRefreshCalls, 1, 'access token was refreshed');
      equal(
        syncCalls,
        0,
        'no /sync pull is issued while user remains deactivated with no local changes'
      );
      deepEqual(
        db.cloud.currentUser.value.data,
        { step: 2 },
        'currentUser.value.data is immediately updated after sync() resolves'
      );
    } finally {
      await cleanup();
    }
  }
);

promisedTest(
  'issue #2158: db.cloud.sync() pulls server changes after expired eval upgrades to prod',
  async () => {
    let syncCalls = 0;
    let currentTokenResponse = createTokenResponse({
      evalDaysLeft: 5,
      data: { plan: 'trial' },
    });
    let currentSyncResponse = createSyncResponse();

    const { db, cleanup } = await setupLoggedInDb(
      'issue2158-expired-to-prod-' + Date.now(),
      () => currentTokenResponse,
      () => currentSyncResponse,
      () => {},
      () => syncCalls++
    );

    try {
      await db.table('$logins').update('user1', {
        accessToken: 'tok-expired',
        license: { type: 'eval', status: 'expired', evalDaysLeft: 0 },
        data: { plan: 'expired' },
      });
      await firstValueFrom(
        db.cloud.currentUser.pipe(
          filter((u) => u.license?.status === 'expired')
        )
      );

      await sleep(10);
      syncCalls = 0;

      currentTokenResponse = createTokenResponse({
        claims: { sub: 'user1', email: 'user1@test.local', license: 'ok' },
        userType: 'prod',
        accessToken: 'tok-prod',
        data: { plan: 'pro' },
      });
      currentSyncResponse = createSyncResponse({
        serverRevision: 'rev-2',
        changes: [
          {
            table: 'items',
            muts: [
              {
                type: 'insert',
                keys: ['itm-pro-1'],
                values: [
                  {
                    id: 'itm-pro-1',
                    title: 'Pro item',
                    realmId: 'user1',
                    owner: 'user1',
                  },
                ],
              },
            ],
          },
        ],
      });

      await db.cloud.sync();

      equal(syncCalls, 1, 'pull sync ran after upgrade from expired');
      strictEqual(
        db.cloud.currentUser.value.license?.status,
        'ok',
        'license status updated to ok'
      );
      strictEqual(
        db.cloud.currentUser.value.license?.type,
        'prod',
        'license type updated to prod'
      );
      deepEqual(
        db.cloud.currentUser.value.data,
        { plan: 'pro' },
        'user data updated to pro plan'
      );
      const item = await db.items.get('itm-pro-1');
      equal(item?.title, 'Pro item', 'pro item pulled from server');
    } finally {
      await cleanup();
    }
  }
);
