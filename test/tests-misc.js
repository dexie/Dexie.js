import Dexie, { liveQuery } from 'dexie';
import {module, stop, start, asyncTest, equal, deepEqual, ok} from 'QUnit';
import {resetDatabase, spawnedTest, promisedTest, supports, isIE, isEdge} from './dexie-unittest-utils';

const async = Dexie.async;

var db = new Dexie("TestIssuesDB");
db.version(1).stores({
    users: "id,first,last,&username,*&email,*pets",
    keyless: ",name",
    foo: "id",
    bars: "++id,text",
    metrics: "id,[name+time]",
    // If required for your test, add more tables here
});

module("misc", {
    setup: () => {
        stop();
        resetDatabase(db).catch(e => {
            ok(false, "Error resetting database: " + e.stack);
        }).finally(start);
    },
    teardown: () => {
    }
});

//
// Misc Tests
//

promisedTest("issue#729", async () => {
    const onConsoleWarn = txt => {
        ok(false, 'console warn happened: ' + txt);
    }
    const warnDescriptor = Object.getOwnPropertyDescriptor(console, 'warn');
    console.warn = onConsoleWarn;
    try {
        await db.foo.bulkPut([{
            id: 1,
            foo: 'foo',
          },{
            id: 2,
            foo: 'bar',
          }
        ]);
    } catch (err) {
        ok(false, "Couldn't populate data: " + err);
    }
    try {
        const f = await db.foo.add({id: 1, foo: "bar"}); // id 1 already exists.
    } catch (err) {
        ok(true, "Got the err:" + err);
    }  
    try {
        const f = await db.foo.get(false); // Invalid key used
    } catch (err) {
        ok(true, "Got the err:" + err);
    }
    try {
        const f = await db.foo.where({id: 1})
            .modify({id: 2, foo: "bar"}); // Changing primary key should fail + id 2 already exists.
    } catch (err) {
        ok(true, "Got the err:" + err);
    }
    if (warnDescriptor) {
        Object.defineProperty(console, 'warn', warnDescriptor);
    } else {
        delete console.warn;
    }
});

asyncTest("Adding object with falsy keys", function () {
    db.keyless.add({ name: "foo" }, 1).then(function (id) {
        equal(id, 1, "Normal case ok - Object with key 1 was successfully added.")
        return db.keyless.add({ name: "bar" }, 0);
    }).then(function (id) {
        equal(id, 0, "Could add a numeric falsy value (0)");
        return db.keyless.add({ name: "foobar" }, "");
    }).then(function (id) {
        equal(id, "", "Could add a string falsy value ('')");
        return db.keyless.put({ name: "bar2" }, 0);
    }).then(function (id) {
        equal(id, 0, "Could put a numeric falsy value (0)");
        return db.keyless.put({ name: "foobar2" }, "");
    }).then(function (id) {
        equal(id, "", "Could put a string falsy value ('')");
    }).catch(function (e) {
        ok(false, e);
    }).finally(start);
});

promisedTest("#770", async () => {
    const dbName = 'TestDB-' + Math.random();
    const db = new Dexie(dbName, {addons: []});
    const runnedVersions = [];
    try {
        db.version(1).stores({ test: 'id' });
        await db.test.put({ id: 1 });
        await db.open();
        db.close();
        db = new Dexie(dbName, {addons: []});
        db.version(1).stores({ test: 'id' });
        db.version(2).stores({ test: 'id' }).upgrade(async t => {
            runnedVersions.push(2);
            const rowsToCopy = await t.test.toArray();
            await Dexie.waitFor((async ()=>{
                const otherDB = new Dexie(dbName + '-another-unrelated-db', {addons: []});
                otherDB.version(1).stores({foo: 'id'});
                await otherDB.open();
                await otherDB.foo.bulkAdd(rowsToCopy);
                otherDB.close();
            })());
        });
        db.version(3).stores({ test: 'id' }).upgrade(t => {
            runnedVersions.push(3);
        });

        await db.open();
        deepEqual(runnedVersions, [2, 3], "Versions 3 did indeed proceed (as well as version 2)");
        const otherDB = new Dexie(dbName + '-another-unrelated-db', {addons: []});
        otherDB.version(1).stores({foo: 'id'});
        const otherDbRows = await otherDB.foo.toArray();
        const origDbRows = await db.test.toArray();
        deepEqual(otherDbRows, origDbRows, "All rows was copied atomically");
        db.close();
        otherDB.close();
    } catch (err) {
        ok(false, "Error " + err);
    } finally {
        await db.delete();
        await new Dexie(dbName + '-another-unrelated-db', {addons: []}).delete();
    }
});

asyncTest("#102 Passing an empty array to anyOf throws exception", async(function* () {
    try {
        let count = yield db.users.where("username").anyOf([]).count();
        equal(count, 0, "Zarro items matched the query anyOf([])");
    } catch (err) {
        ok(false, "Error when calling anyOf([]): " + err);
    } finally {
        start();
    }
}));

spawnedTest("#248 'modifications' object in 'updating' hook can be bizarre", function*() {
    var numCreating = 0,
        numUpdating = 0;
    function CustomDate (realDate) {
        this._year = new Date(realDate).getFullYear();
        this._month = new Date(realDate).getMonth();
        this._day = new Date(realDate).getDate();
        this._millisec = new Date(realDate).getTime();
        //...
    }
    
    function creatingHook (primKey, obj) {
        ++numCreating;
        var date = obj.date;
        if (date && date instanceof CustomDate) {
            obj.date = new Date(date._year, date._month, date._day);
        }
    }
    function updatingHook (modifications, primKey, obj) {
        ++numUpdating;
        var date = modifications.date;
        if (date && date instanceof CustomDate) {
            return {date: new Date(date._year, date._month, date._day)};
        }
    }
    function isDate(obj) {
        // obj instanceof Date does NOT work with Safari when Date are retrieved from IDB.
        return obj.getTime && obj.getDate && obj.getFullYear;
    }
    function readingHook (obj) {
        if (obj.date && isDate(obj.date)) {
            obj.date = new CustomDate(obj.date);
        }
        return obj;
    }
    
    db.foo.hook('creating', creatingHook);
    db.foo.hook('reading', readingHook);
    db.foo.hook('updating', updatingHook);
    var testDate = new CustomDate(new Date(2016, 5, 11));
    equal(testDate._year, 2016, "CustomDate has year 2016");
    equal(testDate._month, 5, "CustomDate has month 5");
    equal(testDate._day, 11, "CustomDate has day 11");
    var testDate2 = new CustomDate(new Date(2016, 5, 12));
    try {
        db.foo.add ({id: 1, date: testDate});
        
        var retrieved = yield db.foo.get(1);
        
        ok(retrieved.date instanceof CustomDate, "Got a CustomDate object when retrieving object");
        equal (retrieved.date._day, 11, "The CustomDate is on day 11");
        db.foo.put ({id: 1, date: testDate2});
        
        retrieved = yield db.foo.get(1);
        
        ok(retrieved.date.constructor === CustomDate, "Got a CustomDate object when retrieving object");
        equal (retrieved.date._day, 12, "The CustomDate is now on day 12");
        
        // Check that hooks has been called expected number of times
        equal(numCreating, 1, "creating hook called once");
        equal(numUpdating, 1, "updating hook called once");
    } finally {
        db.foo.hook('creating').unsubscribe(creatingHook);
        db.foo.hook('reading').unsubscribe(readingHook);
        db.foo.hook('updating').unsubscribe(updatingHook);
    }
});

asyncTest("Issue: Broken Promise rejection #264", 1, function () {
    db.open().then(()=>{
        return db.users.where('id')
            .equals('does-not-exist')
            .first()
    }).then(function(result){
        return Promise.reject(undefined);
    }).catch(function (err) {
        equal(err, undefined, "Should catch the rejection");
    }).then(res => {
        start();
    }).catch(err => {
        start();
    });
});

asyncTest ("#323 @gitawego's post. Should not fail unexpectedly on readonly properties", function(){
    class Foo {
        get synced() { return false;}
    }

    db.foo.mapToClass(Foo);
    
    db.transaction('rw', db.foo, function () {
      db.foo.put({id:1});
      db.foo.where('id').equals(1).modify({
        synced: true
      });
    }).catch (e => {
        ok(false, "Could not update it: " + (e.stack || e));
    }).then (() => {
        ok(true, "Could update it");
        return db.foo.get(1);
    }).then (foo => {
        return db.foo.get(1);        
    }).then (foo=>{
        console.log("Wow, it could get it even though it's mapped to a class that forbids writing that property.");
    }).catch(e => {
        ok(true, `Got error from get: ${e.stack || e}`);
    }).then(() => {
        return db.foo.toArray();
    }).then(array => {
        console.log(`Got array of length: ${array.length}`);
    }).catch(e => {
        ok(true, `Got error from toArray: ${e.stack || e}`);
        return db.foo.each(item => console.log(item));
    }).then(array => {
        console.log(`Could do each`);
    }).catch(e => {
        ok(true, `Got error from each(): ${e.stack || e}`);
        return db.foo.toCollection().sortBy('synced');
    }).then(array => {
        console.log(`Could do sortBy`);
    }).catch(e => {
        ok(true, `Got error from sortBy(): ${e.stack || e}`);
    }).finally(start);
    
});

spawnedTest ("#360 DB unresponsive after multiple Table.update() or Collection.modify()", function* () {
    const NUM_UPDATES = 2000;
    let result = yield db.transaction('rw', db.foo, function* () {
        yield db.foo.put({id: 1, value: 0});
        for (var i=0;i<NUM_UPDATES;++i) {
            db.foo.where('id').equals(1).modify(item => ++item.value);
        }
        return yield db.foo.get(1);
    });
    equal(result.value, NUM_UPDATES, `Should have updated id 1 a ${NUM_UPDATES} times`);
});

spawnedTest ("delByKeyPath not working correctly for arrays", function* () {
    const obj = {deepObject: {someArray: ["a", "b"]}};
    const obj2 = {deepObject: {someArray: ["a", "b", "c"]}};
    const jsonResult = JSON.stringify(obj);
    console.log("jsonResult = ", jsonResult);
    Dexie.delByKeyPath(obj2, "deepObject.someArray.2");
    const jsonResult2 = JSON.stringify(obj2);
    console.log("jsonResult2 = ", jsonResult2);
    equal(jsonResult, jsonResult2, `Should be equal ${jsonResult} ${jsonResult2}`);
});

spawnedTest ("delByKeyPath should not create intermediate empty objects on missing path", function* () {
    // Regression test: delByKeyPath() / setByKeyPath(obj, path, undefined) used to
    // create empty intermediate objects along the path even though the goal was
    // to delete a (non-existing) property. Make sure that no longer happens.

    // Case 1: Completely empty object - foo property should NOT be added.
    const obj1 = {};
    Dexie.delByKeyPath(obj1, "foo.bar");
    equal(JSON.stringify(obj1), "{}", "Empty object should remain empty after delByKeyPath on missing path");
    ok(!("foo" in obj1), "Property 'foo' should not have been created");

    // Case 2: Deeper missing path - nothing should be added.
    const obj2 = {};
    Dexie.delByKeyPath(obj2, "a.b.c.d");
    equal(JSON.stringify(obj2), "{}", "Empty object should remain empty after deep delByKeyPath");

    // Case 3: Existing sibling should remain untouched and no new key created.
    const obj3 = {existing: 1};
    Dexie.delByKeyPath(obj3, "foo.bar");
    deepEqual(obj3, {existing: 1}, "Sibling property should be untouched and no new prop created");

    // Case 4: When the intermediate object DOES exist, deletion still works for
    // the leaf without creating new ones.
    const obj4 = {foo: {bar: 1, baz: 2}};
    Dexie.delByKeyPath(obj4, "foo.bar");
    deepEqual(obj4, {foo: {baz: 2}}, "Should delete leaf without affecting siblings");

    // Case 5: Existing intermediate but missing leaf should remain intact.
    const obj5 = {foo: {}};
    Dexie.delByKeyPath(obj5, "foo.bar");
    deepEqual(obj5, {foo: {}}, "Existing intermediate object should not be removed");

    // Case 6: Array form of keyPath should also not create empty intermediates.
    const obj6 = {};
    Dexie.delByKeyPath(obj6, ["foo.bar", "baz.qux"]);
    equal(JSON.stringify(obj6), "{}", "Array keyPath form should not create empty intermediates");
});

asyncTest ("#1079 mapToClass", function(){
    class Foo {
    }
    db.foo.mapToClass(Foo);

    db.transaction('rw', db.foo, function () {
        db.foo.put({id:1});
    }).catch(e => {
        ok(true, `Unexpected error from put: ${e.stack || e}`);
    }).then(() => {
        return db.foo.get(1);
    }).then (getResult => {
        ok(getResult instanceof Foo, "Result of get not mapped to class");
    }).catch(e => {
        ok(true, `Unexpected error from get: ${e.stack || e}`);
    }).then(() => {
        return db.foo.bulkGet([1]);
    }).then(bulkGetResult => {
        ok(bulkGetResult.length === 1, `Unexpected array length ${bulkGetResult.length} from bulkGet`);
        ok(bulkGetResult[0] instanceof Foo, "Result of bulkGet not mapped to class");
    }).catch(e => {
        ok(true, `Unexpected error from bulkGet: ${e.stack || e}`);
    }).finally(start);

});

asyncTest("PR #1108", async ()=>{
    if (isIE || isEdge) {
        ok(true, "Disabling this test for IE and legacy Edge");
        start();
        return;
    }
    const origConsoleWarn = console.warn;
    const warnings = [];
    console.warn = function(msg){
        warnings.push(msg);
        return origConsoleWarn.apply(this, arguments)
    };
    try {
        const DBNAME = "PR1108";
        await Dexie.delete(DBNAME);
        let db = new Dexie(DBNAME);
        db.version(1).stores({
            foo: "id"
        });
        await db.open();
        ok(!warnings.some(x => /SchemaDiff/.test(x)), `${DBNAME} could be opened without SchemaDiff warnings`);
        db.close();

        // Adding an index without updating version number:
        db = new Dexie(DBNAME);
        db.version(1).stores({
            foo: "id,name"
        });
        warnings = [];
        await db.open();
        ok(warnings.some(x => /SchemaDiff/.test(x)), "Should warn when a new index was declared without incrementing version number");
        db.close();
        warnings = [];

        // Adding a table without updating version number:
        db = new Dexie(DBNAME);
        db.version(1).stores({
            foo: "id",
            bar: ""
        });
        await db.open();
        ok(warnings.some(x => /SchemaDiff/.test(x)), "Should warn when a new table was declared without incrementing version number");
        db.close();
        warnings = [];
    } catch(error) {
        ok(false, error);
    } finally {
        console.warn = origConsoleWarn;
        start();
    }
});

asyncTest("Issue #1112", async ()=>{
    function Bar(text) {
        this.id = undefined;
        this.text = text;
    }

    try {
        // Verify the workaround for that IDB will tread explicit undefined as if key was provided,
        // which is not very compatible with classs fields and typescript.
        const id1 = await db.bars.add(new Bar("hello1"));
        ok(!isNaN(id1), "got a real autoincremented id for my bar using add()");
        const id2 = await db.bars.put(new Bar("hello2"));
        ok(!isNaN(id2), "got a real autoincremented id for my bar using put()");
        const id3 = await db.bars.bulkAdd([new Bar("hello3")]);
        ok(!isNaN(id3), "got a real autoincremented id for my bar using bulkAdd()");
        const id4 = await db.bars.bulkPut([new Bar("hello4")]);
        ok(!isNaN(id4), "got a real autoincremented id for my bar using bulkPut()");

        // Regression: possible to put back an item without anything getting destroyed:
        const bar3 = await db.bars.get(id3);
        equal(bar3.text, "hello3", "Should get the object with text hello3");
        bar3.text = "hello3 modified";
        await db.bars.put(bar3);
        const bar3_2 = await db.bars.get(id3);
        equal(bar3_2.text, "hello3 modified", "Could successfully change a prop and put back.");
    } catch (error) {
        ok(false, error);
    } finally {
        start();
    }
});

asyncTest("Issue #1280 - Don't perform deep-clone workaround when adding non-POJO to auto-incrementing table", async () => {
    try {
        await db.bars.add({ text: "hello1", fooProp: function(){} });
        ok(false, "Expected add() to fail since IDB would fail with DOMError if trying to store a function.");
    } catch (error) {
        ok(true);
    } finally {
        start();
    }
});

promisedTest("Issue #1333 - uniqueKeys on virtual index should produce unique results", async () => {
    if (!supports('compound'))
        return ok(true, "SKIPPED - COMPOUND UNSUPPORTED");

    await db.metrics.add({ id: "id1", name: "a", time: 1 });
    await db.metrics.add({ id: "id2", name: "b", time: 2 });
    await db.metrics.add({ id: "id3", name: "a", time: 3 });
    const result = await db.metrics.orderBy("name").uniqueKeys();
    ok(result.length === 2, `Unexpected array length ${result.length} from uniqueKeys on virtual index, expected 2. Got ${result.join(',')}`);
});

/** Reproduce customer issue where ReadonlyError was thrown when using liveQuery.
 */
promisedTest("Issue - ReadonlyError thrown in liveQuery despite user did not do write transactions", async () => {
    // Encapsulating the code in a string to avoid transpilation. We need native await here to trigger bug.
    ok(!Promise.PSD, "Must not be within async context when starting");
    ok(db.isOpen(), "DB must be open when starting");
    await new Promise(resolve => setTimeout(resolve, 10));
    const F = new Function('ok', 'equal', 'Dexie', 'db', 'liveQuery', `
        ok(true, "Got here");
        return (async ()=>{
            equal(Dexie.Promise.PSD.id, 'global', "PSD is the global PSD");
            const observable = liveQuery(async () => {
                console.debug("liveQuery executing");
                const result = await db.metrics.toArray();
                //await 3;
                async function foo() {
                    console.log("qm PSD.id = " + Dexie.Promise.PSD?.id);
                    await db.metrics.toArray();
                    console.log("qm PSD.id = " + Dexie.Promise.PSD?.id);
                }
                foo(); // Be naughty and spawn promises that we don't await.
                // Verify that we handle this situation and escape from zone echoing before
                // we return the result.
                return result;
            });
            
            equal(Dexie.Promise.PSD.id, 'global', "PSD is the global PSD");
            ok(true, "Now awaiting promise subscribing to liveQuery observable");
            console.log("before await in global");
            await new Promise(resolve => {
                const o = observable.subscribe(val => {
                    o.unsubscribe();
                    console.log("PSD.id = " + Dexie.Promise.PSD?.id);
                    resolve(val);
                });
            });
            console.log("after await in global");
            console.log("Got result from observable");
            equal(Dexie.Promise.PSD.id, "global", "PSD is still the global PSD");
            await db.transaction('rw', db.metrics, () => {}); // Fails if we're in a liveQuery zone
        })();
    `);
    return F(ok, equal, Dexie, db, liveQuery).catch(err => ok(false, 'final catch: '+err));
});


promisedTest("Issue #1890 - BigInt64Array getting corrupted after an update", async () => {
    if (typeof BigInt64Array === 'undefined') {
        ok(true, "BigInt64Array not supported in browser");
        return;
    }
    if (typeof Dexie.Observable?.version === 'string') {
        ok(true, "Skipping this test - Dexie.Observable bails out from BigInts");
        return;
    }

    await db.foo.put({
        id: 1,
        updated: Date.now(),
        cols: [{
          values: new BigInt64Array([1n, 2n])
        }]
    });
    let val = await db.foo.get(1);
    ok(val.cols[0].values instanceof BigInt64Array, "cols[0].values is a BigInt64Array");
    await db.foo.update(1, {
        updated: Date.now()
    });
    val = await db.foo.get(1);
    ok(val.cols[0].values instanceof BigInt64Array, "cols[0].values is still a BigInt64Array after update");
});

promisedTest("Issue #1920 - table with an index or primary key named 'constructor' should not crash db.open()", async () => {
    const dbName = "TestIssue1920";
    await Dexie.delete(dbName);
    const idb = new Dexie(dbName);
    idb.version(1).stores({
        items: "id, constructor"
    });
    try {
        await idb.open();
        ok(true, "db.open() succeeded with a 'constructor'-named index");

        await idb.items.add({ id: 1, constructor: "foo" });
        const result = await idb.items.where("constructor").equals("foo").first();
        ok(result && result.id === 1, "Could add and query a row using the 'constructor' index");
    } catch (error) {
        ok(false, "db.open() (or subsequent use of the 'constructor' index) should not throw, but threw: " + error);
    } finally {
        idb.close();
        await Dexie.delete(dbName);
    }
});

promisedTest("Issue #2087 - bulkUpdate before database is open", async () => {
    const dbName = "TestIssue2087";
    await Dexie.delete(dbName);

    const setupDb = new Dexie(dbName);
    setupDb.version(1).stores({ items: "id" });
    await setupDb.items.bulkAdd([
        { id: "qr-0001", time: "2024-01-01" },
        { id: "qr-0002", time: "2024-01-01" }
    ]);
    setupDb.close();

    const testdb = new Dexie(dbName);
    testdb.version(1).stores({ items: "id" });
    try {
        await testdb.items.bulkUpdate([
            { key: "qr-0001", changes: { time: "2024-10-23" } },
            { key: "qr-0002", changes: { time: "2024-10-23" } },
            { key: "qr-0003", changes: { time: "2024-10-23" } }
        ]);
        const items = await testdb.items.toArray();
        deepEqual(items, [
            { id: "qr-0001", time: "2024-10-23" },
            { id: "qr-0002", time: "2024-10-23" }
        ], "bulkUpdate auto-opened the db and applied changes to existing keys");
    } finally {
        testdb.close();
        await Dexie.delete(dbName);
    }
});

promisedTest("Issue #1052 - uniqueKeys() on empty DB works on primary key and secondary index", async () => {
    const dbName = "TestIssue1052";
    await Dexie.delete(dbName);
    const testdb = new Dexie(dbName);
    testdb.version(1).stores({
        consumption: "a, b"
    });
    try {
        deepEqual(await testdb.consumption.orderBy("a").uniqueKeys(), [], "uniqueKeys() on empty primary key returns []");
        deepEqual(await testdb.consumption.orderBy("a").reverse().uniqueKeys(), [], "reverse uniqueKeys() on empty primary key returns []");
        deepEqual(await testdb.consumption.orderBy("b").uniqueKeys(), [], "uniqueKeys() on empty secondary index returns []");
        deepEqual(await testdb.consumption.orderBy("b").reverse().uniqueKeys(), [], "reverse uniqueKeys() on empty secondary index returns []");

        await testdb.consumption.bulkAdd([
            { a: 1, b: "x" },
            { a: 2, b: "x" },
            { a: 3, b: "y" }
        ]);
        deepEqual(await testdb.consumption.orderBy("a").uniqueKeys(), [1, 2, 3], "uniqueKeys() returns primary keys after insert");
        deepEqual(await testdb.consumption.orderBy("b").uniqueKeys(), ["x", "y"], "uniqueKeys() deduplicates secondary index keys");
        deepEqual(await testdb.consumption.orderBy("b").reverse().uniqueKeys(), ["y", "x"], "reverse uniqueKeys() deduplicates secondary index keys");
    } finally {
        testdb.close();
        await Dexie.delete(dbName);
    }
});

promisedTest("Issue #1052 - Safari/WebKit workaround skips unique cursor on empty index and primary key", async () => {
    const dbName = "TestIssue1052Safari";
    await Dexie.delete(dbName);
    const testdb = new Dexie(dbName);
    testdb.version(1).stores({
        consumption: "a, b, &c"
    });

    const uaDescriptor = Object.getOwnPropertyDescriptor(navigator, "userAgent");
    const origStoreOpenKeyCursor = IDBObjectStore.prototype.openKeyCursor;
    const origStoreOpenCursor = IDBObjectStore.prototype.openCursor;
    const origIndexOpenKeyCursor = IDBIndex.prototype.openKeyCursor;
    const origIndexOpenCursor = IDBIndex.prototype.openCursor;

    let failOnUniqueCursor = true;
    const seenDirections = [];

    function guard(orig) {
        if (!orig) return orig;
        return function (range, direction) {
            seenDirections.push(direction);
            if (failOnUniqueCursor && (direction === "nextunique" || direction === "prevunique")) {
                throw new DOMException("Unable to open cursor", "UnknownError");
            }
            return orig.apply(this, arguments);
        };
    }

    Object.defineProperty(navigator, "userAgent", {
        value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0.1 Safari/605.1.15",
        configurable: true
    });
    if (origStoreOpenKeyCursor) IDBObjectStore.prototype.openKeyCursor = guard(origStoreOpenKeyCursor);
    IDBObjectStore.prototype.openCursor = guard(origStoreOpenCursor);
    if (origIndexOpenKeyCursor) IDBIndex.prototype.openKeyCursor = guard(origIndexOpenKeyCursor);
    IDBIndex.prototype.openCursor = guard(origIndexOpenCursor);

    try {
        // Primary key, unique index, and non-unique index on an empty table must not open a unique cursor.
        deepEqual(await testdb.consumption.orderBy("a").uniqueKeys(), [], "primary key uniqueKeys() returns [] without unique cursor");
        deepEqual(await testdb.consumption.orderBy("c").uniqueKeys(), [], "unique index uniqueKeys() returns [] without unique cursor");
        deepEqual(await testdb.consumption.orderBy("b").uniqueKeys(), [], "empty non-unique index uniqueKeys() returns [] without opening unique cursor");
        deepEqual(await testdb.consumption.orderBy("b").reverse().uniqueKeys(), [], "empty non-unique index reverse uniqueKeys() returns [] without opening unique cursor");
        // iOS WKWebView user agent (contains AppleWebKit/ without Safari/) must also avoid unique cursors on empty indexes.
        Object.defineProperty(navigator, "userAgent", {
            value: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
            configurable: true
        });
        deepEqual(await testdb.consumption.orderBy("b").uniqueKeys(), [], "WKWebView empty non-unique index uniqueKeys() returns [] without opening unique cursor");
        ok(
            !seenDirections.includes("nextunique") && !seenDirections.includes("prevunique"),
            "no unique cursor was opened on empty store/index in WebKit"
        );

        // Once data exists, non-unique secondary index uses unique cursor and deduplicates keys.
        failOnUniqueCursor = false;
        await testdb.consumption.bulkAdd([
            { a: 1, b: "x", c: "u1" },
            { a: 2, b: "x", c: "u2" },
            { a: 3, b: "y", c: "u3" }
        ]);
        deepEqual(await testdb.consumption.orderBy("b").uniqueKeys(), ["x", "y"], "non-empty secondary index returns deduplicated keys");
        ok(seenDirections.includes("nextunique"), "unique cursor is used once secondary index is non-empty");
    } finally {
        if (uaDescriptor) {
            Object.defineProperty(navigator, "userAgent", uaDescriptor);
        } else {
            delete navigator.userAgent;
        }
        if (origStoreOpenKeyCursor) IDBObjectStore.prototype.openKeyCursor = origStoreOpenKeyCursor;
        IDBObjectStore.prototype.openCursor = origStoreOpenCursor;
        if (origIndexOpenKeyCursor) IDBIndex.prototype.openKeyCursor = origIndexOpenKeyCursor;
        IDBIndex.prototype.openCursor = origIndexOpenCursor;
        testdb.close();
        await Dexie.delete(dbName);
    }
});
