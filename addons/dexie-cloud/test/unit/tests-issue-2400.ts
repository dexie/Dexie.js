import { module, ok, equal } from 'qunit';
import { firstValueFrom, merge, timer } from 'rxjs';
import { map } from 'rxjs/operators';
import { promisedTest } from '../promisedTest';
import { shouldResyncAfterBaseRevMismatch } from '../../src/sync/messagesFromServerQueue';
import { reviveReconnectSignal } from '../../src/sync/connectWebSocket';

module('issue-2400');

// Part 1 — a `changes` message whose baseRev does not match our serverRevision.
// The message must still trigger a pull when it is newer than what we have, because
// a /sync answered meanwhile with an older revision and the server does not resend it.
promisedTest(
  'issue #2400: a message newer than our revision triggers a resync',
  async () => {
    // Our baseRev (9) differs from serverRevision (10) — a real mismatch, as the
    // production guard only reaches the helper when baseRev !== serverRevision — and
    // newRev (11) is ahead of serverRevision (10), so changes are missing: must pull.
    equal(
      shouldResyncAfterBaseRevMismatch('1:9', '1:11', '1:10'),
      true,
      'newRev (11) ahead of our serverRevision (10): must pull'
    );
    equal(
      shouldResyncAfterBaseRevMismatch('1:10', '1:11', '1:11'),
      false,
      'another peer already advanced us to newRev (11): no extra sync needed'
    );
    // The pre-existing revision-format migration case must keep triggering a sync.
    // An old browser stored the v1 revision as an object; the server now sends v2
    // string baseRevs, so the formats differ and a full sync is required.
    equal(
      shouldResyncAfterBaseRevMismatch('1:10', '1:11', { time: 0, replayed: [] }),
      true,
      'server migrated the revision format (string vs v1 object): must pull'
    );
  }
);

// Part 2 — after a websocket error the connection must revive as soon as the
// network returns, without waiting for the user to touch the screen.
promisedTest(
  'issue #2400: the connection revives on the online event alone',
  async () => {
    const revived = firstValueFrom(
      merge(
        reviveReconnectSignal().pipe(map(() => 'revived')),
        timer(2000).pipe(map(() => 'timeout'))
      )
    );
    // No mousemove / keydown / touch — only the network coming back.
    self.dispatchEvent(new Event('online'));
    equal(await revived, 'revived', 'online event revived the connection by itself');
  }
);
