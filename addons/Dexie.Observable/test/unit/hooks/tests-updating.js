import Dexie from 'dexie';
import { module, asyncTest, start, stop, strictEqual, ok } from 'QUnit';
import { deepEqual } from '../deep-equal';
import { resetDatabase } from '../../../../../test/dexie-unittest-utils';
import initUpdatingHook from '../../../src/hooks/updating';
import initWakeupObservers from '../../../src/wakeup-observers';
import initOverrideCreateTransaction from '../../../src/override-create-transaction';
import { UPDATE } from '../../../src/change_types';

const db = new Dexie('TestDBTable', { addons: [] });
db.version(1).stores({
  foo: 'id',
  // Outbound (hidden) primary key so that arbitrary values, including
  // null, can be stored under an explicit key.
  outbound: ',&idx',
  _changes: '++rev',
});

const wakeupObservers = initWakeupObservers(
  db,
  { latestRevision: {} },
  self.localStorage
);
const overrideCreateTransaction = initOverrideCreateTransaction(
  db,
  wakeupObservers
);
db._createTransaction = Dexie.override(
  db._createTransaction,
  overrideCreateTransaction
);

module('updating Hook', {
  setup: () => {
    stop();
    // Do a full DB reset to clean _changes table
    db._hasBeenCreated = false;
    resetDatabase(db)
      .catch(function (e) {
        ok(false, 'Error resetting database: ' + e.stack);
      })
      .finally(start);
  },
  teardown: () => {},
});

asyncTest('should create an UPDATE change', () => {
  db.foo.schema.observable = true;
  const updatingHook = initUpdatingHook(db, db.foo.name);
  const ID = 1;
  const source = 10;

  db.foo.hook('updating', function hook(mods, primKey, obj, trans) {
    // Remove this hook now otherwise other tests might call it
    db.foo.hook('updating').unsubscribe(hook);

    trans.source = source;
    const ctx = { onsuccess: null, onerror: null };
    updatingHook.call(ctx, mods, primKey, obj, trans);

    this.onsuccess = function () {
      try {
        db._changes
          .toArray((changes) => {
            strictEqual(changes.length, 1, 'We have one change');
            strictEqual(changes[0].key, ID, 'Key should match');
            strictEqual(changes[0].type, UPDATE, 'UPDATE type');
            strictEqual(changes[0].table, 'foo', 'foo table');
            deepEqual(
              changes[0].obj,
              { foo: 'baz', id: ID },
              'obj should match'
            );
            strictEqual(changes[0].source, source, 'We have source');
            ok(
              typeof trans._lastWrittenRevision !== 'undefined',
              '_lastWrittenRevision should be defined'
            );
          })
          .catch((e) => {
            ok(false, 'Error: ' + e);
          });
      } catch (e) {
        ok(false, 'Error: ' + e);
      }
    };

    this.onerror = function (e) {
      ok(false, 'Error: ' + e);
    };
  });

  db.foo
    .add({ id: ID, foo: 'bar' })
    .then(() => {
      return db.foo.update(ID, { foo: 'baz' });
    })
    .catch(function (err) {
      ok(false, 'Error: ' + err);
    })
    .finally(start);
});

asyncTest(
  'should not create an UPDATE change if the mods are already in the old object',
  () => {
    db.foo.schema.observable = true;
    const updatingHook = initUpdatingHook(db, db.foo.name);
    const ID = 2;
    const source = 10;

    db.foo.hook('updating', function hook(mods, primKey, obj, trans) {
      // Remove this hook now otherwise other tests might call it
      db.foo.hook('updating').unsubscribe(hook);

      trans.source = source;
      const ctx = { onsuccess: null, onerror: null };
      updatingHook.call(ctx, mods, primKey, obj, trans);

      this.onsuccess = function () {
        try {
          db._changes
            .toArray((changes) => {
              strictEqual(changes.length, 0, 'We have no change');
            })
            .catch((e) => {
              ok(false, 'Error: ' + e);
            });
        } catch (e) {
          ok(false, 'Error: ' + e);
        }
      };

      this.onerror = function (e) {
        ok(false, 'Error: ' + e);
      };
    });

    db.foo
      .add({ id: ID, foo: 'bar' })
      .then(() => {
        return db.foo.update(ID, { foo: 'bar' });
      })
      .then(() => {
        return db._changes.toArray((changes) => {
          strictEqual(changes.length, 0, 'We have no change');
        });
      })
      .catch(function (err) {
        ok(false, 'Error: ' + err);
      })
      .finally(start);
  }
);

asyncTest('should create an UPDATE change when a stored null is replaced with {}', () => {
  db.outbound.schema.observable = true;
  const updatingHook = initUpdatingHook(db, db.outbound.name);
  const KEY = 'k1';

  db.outbound.hook('updating', function hook(mods, primKey, obj, trans) {
    // Remove this hook now otherwise other tests might call it
    db.outbound.hook('updating').unsubscribe(hook);

    const ctx = { onsuccess: null, onerror: null };
    updatingHook.call(ctx, mods, primKey, obj, trans);
    this.onsuccess = ctx.onsuccess;
    this.onerror = ctx.onerror;
  });

  db.outbound
    .put(null, KEY)
    .then(() => {
      return db.outbound.put({}, KEY);
    })
    .then(() => {
      return db.outbound.get(KEY);
    })
    .then((value) => {
      deepEqual(value, {}, 'Stored value should be the new empty object');
      return db._changes.toArray();
    })
    .then((changes) => {
      strictEqual(changes.length, 1, 'We have one change');
      strictEqual(changes[0].type, UPDATE, 'UPDATE type');
      strictEqual(changes[0].key, KEY, 'Key should match');
      strictEqual(changes[0].oldObj, null, 'oldObj should be null');
      deepEqual(changes[0].obj, {}, 'obj should be the new empty object');
      deepEqual(
        changes[0].mods,
        {},
        'mods should be empty for a whole-value replacement'
      );
    })
    .catch(function (err) {
      ok(false, 'Error: ' + err);
    })
    .finally(start);
});

asyncTest('should not create an UPDATE change when a stored null is replaced with null', () => {
  db.outbound.schema.observable = true;
  const updatingHook = initUpdatingHook(db, db.outbound.name);
  const KEY = 'k2';

  db.outbound.hook('updating', function hook(mods, primKey, obj, trans) {
    // Remove this hook now otherwise other tests might call it
    db.outbound.hook('updating').unsubscribe(hook);

    const ctx = { onsuccess: null, onerror: null };
    updatingHook.call(ctx, mods, primKey, obj, trans);
    this.onsuccess = ctx.onsuccess;
    this.onerror = ctx.onerror;
  });

  db.outbound
    .put(null, KEY)
    .then(() => {
      return db.outbound.put(null, KEY);
    })
    .then(() => {
      return db._changes.toArray();
    })
    .then((changes) => {
      strictEqual(changes.length, 0, 'We have no change');
    })
    .catch(function (err) {
      ok(false, 'Error: ' + err);
    })
    .finally(start);
});

asyncTest('should create an UPDATE change when a stored {} is replaced with null', () => {
  db.outbound.schema.observable = true;
  const updatingHook = initUpdatingHook(db, db.outbound.name);
  const KEY = 'k3';

  db.outbound.hook('updating', function hook(mods, primKey, obj, trans) {
    // Remove this hook now otherwise other tests might call it
    db.outbound.hook('updating').unsubscribe(hook);

    const ctx = { onsuccess: null, onerror: null };
    updatingHook.call(ctx, mods, primKey, obj, trans);
    this.onsuccess = ctx.onsuccess;
    this.onerror = ctx.onerror;
  });

  db.outbound
    .put({}, KEY)
    .then(() => {
      return db.outbound.put(null, KEY);
    })
    .then(() => {
      return db._changes.toArray();
    })
    .then((changes) => {
      strictEqual(changes.length, 1, 'We have one change');
      strictEqual(changes[0].type, UPDATE, 'UPDATE type');
      strictEqual(changes[0].key, KEY, 'Key should match');
      deepEqual(changes[0].oldObj, {}, 'oldObj should be the empty object');
      strictEqual(changes[0].obj, null, 'obj should be null');
    })
    .catch(function (err) {
      ok(false, 'Error: ' + err);
    })
    .finally(start);
});

asyncTest('should record obj null when a stored object is replaced with null', () => {
  db.outbound.schema.observable = true;
  const updatingHook = initUpdatingHook(db, db.outbound.name);
  const KEY = 'k4';

  db.outbound.hook('updating', function hook(mods, primKey, obj, trans) {
    // Remove this hook now otherwise other tests might call it
    db.outbound.hook('updating').unsubscribe(hook);

    const ctx = { onsuccess: null, onerror: null };
    updatingHook.call(ctx, mods, primKey, obj, trans);
    this.onsuccess = ctx.onsuccess;
    this.onerror = ctx.onerror;
  });

  db.outbound
    .put({ x: 1 }, KEY)
    .then(() => {
      return db.outbound.put(null, KEY);
    })
    .then(() => {
      return db._changes.toArray();
    })
    .then((changes) => {
      strictEqual(changes.length, 1, 'We have one change');
      strictEqual(changes[0].type, UPDATE, 'UPDATE type');
      strictEqual(changes[0].key, KEY, 'Key should match');
      deepEqual(changes[0].oldObj, { x: 1 }, 'oldObj should match');
      strictEqual(changes[0].obj, null, 'obj should be null');
      deepEqual(changes[0].mods, { x: null }, 'mods should match');
    })
    .catch(function (err) {
      ok(false, 'Error: ' + err);
    })
    .finally(start);
});

asyncTest('should treat a literal empty-name property as a property change', () => {
  db.outbound.schema.observable = true;
  const updatingHook = initUpdatingHook(db, db.outbound.name);
  const KEY = 'k5';

  db.outbound.hook('updating', function hook(mods, primKey, obj, trans) {
    // Remove this hook now otherwise other tests might call it
    db.outbound.hook('updating').unsubscribe(hook);

    const ctx = { onsuccess: null, onerror: null };
    updatingHook.call(ctx, mods, primKey, obj, trans);
    this.onsuccess = ctx.onsuccess;
    this.onerror = ctx.onerror;
  });

  db.outbound
    .put({ '': 1, a: 1 }, KEY)
    .then(() => {
      return db.outbound.put({ '': 2, a: 1 }, KEY);
    })
    .then(() => {
      return db._changes.toArray();
    })
    .then((changes) => {
      strictEqual(changes.length, 1, 'We have one change');
      strictEqual(changes[0].type, UPDATE, 'UPDATE type');
      strictEqual(changes[0].key, KEY, 'Key should match');
      deepEqual(
        changes[0].obj,
        { '': 2, a: 1 },
        'obj should keep the other properties'
      );
      deepEqual(changes[0].mods, { '': 2 }, 'mods should record the property');
    })
    .catch(function (err) {
      ok(false, 'Error: ' + err);
    })
    .finally(start);
});

asyncTest('should create an UPDATE change when a stored null is replaced with NaN', () => {
  db.outbound.schema.observable = true;
  const updatingHook = initUpdatingHook(db, db.outbound.name);
  const KEY = 'k6';

  db.outbound.hook('updating', function hook(mods, primKey, obj, trans) {
    // Remove this hook now otherwise other tests might call it
    db.outbound.hook('updating').unsubscribe(hook);

    const ctx = { onsuccess: null, onerror: null };
    updatingHook.call(ctx, mods, primKey, obj, trans);
    this.onsuccess = ctx.onsuccess;
    this.onerror = ctx.onerror;
  });

  db.outbound
    .put(null, KEY)
    .then(() => {
      return db.outbound.put(NaN, KEY);
    })
    .then(() => {
      return db._changes.toArray();
    })
    .then((changes) => {
      strictEqual(changes.length, 1, 'We have one change');
      strictEqual(changes[0].type, UPDATE, 'UPDATE type');
      strictEqual(changes[0].key, KEY, 'Key should match');
      strictEqual(changes[0].oldObj, null, 'oldObj should be null');
      ok(Number.isNaN(changes[0].obj), 'obj should be NaN');
    })
    .catch(function (err) {
      ok(false, 'Error: ' + err);
    })
    .finally(start);
});
