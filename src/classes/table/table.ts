import { BulkError, exceptions } from '../../errors';
import { Table as ITable } from '../../public/types/table';
import { TableSchema } from '../../public/types/table-schema';
import { TableHooks } from '../../public/types/table-hooks';
import {
  DexiePromise as Promise,
  PSD,
  newScope,
  rejection,
  beginMicroTickScope,
  endMicroTickScope,
} from '../../helpers/promise';
import { Transaction } from '../transaction';
import { Dexie } from '../dexie';
import { tempTransaction } from '../../functions/temp-transaction';
import { Collection } from '../collection';
import {
  isArray,
  keys,
  getByKeyPath,
  setByKeyPath,
  deepClone,
  extend,
  getProto,
} from '../../functions/utils';
import { maxString } from '../../globals/constants';
import { combine } from '../../functions/combine';
import { PromiseExtended } from '../../public/types/promise-extended';
import { IndexableType } from '../../public/types/indexable-type';
import { debug } from '../../helpers/debug';
import { DBCoreTable } from '../../public/types/dbcore';
import { AnyRange } from '../../dbcore/keyrange';
import { workaroundForUndefinedPrimKey } from '../../functions/workaround-undefined-primkey';
import { Entity } from '../entity/Entity';
import { UpdateSpec } from '../../public';
import { cmp } from '../../functions/cmp';
import { stringifyKey } from '../../functions/stringify-key';
import { builtInDeletionTrigger } from './table-helpers';
import { applyUpdateSpec } from '../../functions/apply-update-spec';

/** class Table
 *
 * https://dexie.org/docs/Table/Table
 */
export class Table implements ITable<any, IndexableType> {
  db: Dexie;
  _tx?: Transaction;
  name: string;
  schema: TableSchema;
  hook: TableHooks;
  core: DBCoreTable;

  _trans(
    mode: IDBTransactionMode,
    fn: (
      idbtrans: IDBTransaction,
      dxTrans: Transaction
    ) => PromiseLike<any> | void,
    writeLocked?: boolean | string
  ): PromiseExtended<any> {
    const trans: Transaction = this._tx || PSD.trans;
    const tableName = this.name;
    // @ts-ignore: Use Chrome's Async Stack Tagging API to allow tracing and simplify debugging for dexie users.
    const task =
      debug &&
      typeof console !== 'undefined' &&
      // @ts-ignore
      console.createTask &&
      // @ts-ignore
      console.createTask(
        `Dexie: ${mode === 'readonly' ? 'read' : 'write'} ${this.name}`
      );

    function checkTableInTransaction(resolve, reject, trans: Transaction) {
      if (!trans.schema[tableName])
        throw new exceptions.NotFound(
          'Table ' + tableName + ' not part of transaction'
        );
      return fn(trans.idbtrans, trans) as Promise<any>;
    }
    // Surround all in a microtick scope.
    // Reason: Browsers (modern Safari + older others)
    // still as of 2018-10-10 has problems keeping a transaction
    // alive between micro ticks. Safari because if transaction
    // is created but not used in same microtick, it will go
    // away. That specific issue could be solved in DBCore
    // by opening the transaction just before using it instead.
    // But older Firefoxes and IE11 (with Promise polyfills)
    // will still have probs.
    // The beginMicrotickScope()/endMicrotickScope() works
    // in cooperation with Dexie.Promise to orchestrate
    // the micro-ticks in endMicrotickScope() rather than
    // in native engine.
    const wasRootExec = beginMicroTickScope();
    try {
      let p =
        trans && trans.db._novip === this.db._novip
          ? trans === PSD.trans
            ? trans._promise(mode, checkTableInTransaction, writeLocked)
            : newScope(
                () =>
                  trans._promise(mode, checkTableInTransaction, writeLocked),
                { trans: trans, transless: PSD.transless || PSD }
              )
          : tempTransaction(
              this.db,
              mode,
              [this.name],
              checkTableInTransaction
            );
      if (task) {
        // Dexie.debug = true so we trace errors
        p._consoleTask = task;
        p = p.catch((err) => {
          console.trace(err);
          return rejection(err);
        });
      }
      return p;
    } finally {
      if (wasRootExec) endMicroTickScope();
    }
  }

  /** Table.get()
   *
   * https://dexie.org/docs/Table/Table.get()
   *
   **/
  get(keyOrCrit, cb?) {
    if (keyOrCrit && keyOrCrit.constructor === Object)
      return this.where(keyOrCrit as { [key: string]: IndexableType }).first(
        cb
      );
    if (keyOrCrit == null)
      return rejection(new exceptions.Type(`Invalid argument to Table.get()`));

    return this._trans('readonly', (trans) => {
      return this.core
        .get({ trans, key: keyOrCrit })
        .then((res) => this.hook.reading.fire(res));
    }).then(cb);
  }

  /** Table.where()
   *
   * https://dexie.org/docs/Table/Table.where()
   *
   **/
  where(indexOrCrit: string | string[] | { [key: string]: IndexableType }) {
    if (typeof indexOrCrit === 'string')
      return new this.db.WhereClause(this, indexOrCrit);
    if (isArray(indexOrCrit))
      return new this.db.WhereClause(this, `[${indexOrCrit.join('+')}]`);
    // indexOrCrit is an object map of {[keyPath]:value}
    const keyPaths = keys(indexOrCrit);
    if (keyPaths.length === 1)
      // Only one critera. This was the easy case:
      return this.where(keyPaths[0]).equals(indexOrCrit[keyPaths[0]]);

    // Multiple criterias.
    // Let's try finding a compound index that matches all keyPaths in
    // arbritary order:
    const compoundIndex = this.schema.indexes
      .concat(this.schema.primKey)
      .filter((ix) => {
        if (
          ix.compound &&
          keyPaths.every((keyPath) => ix.keyPath.indexOf(keyPath) >= 0)
        ) {
          for (let i = 0; i < keyPaths.length; ++i) {
            if (keyPaths.indexOf(ix.keyPath[i]) === -1) return false;
          }
          return true;
        }
        return false;
      })
      .sort((a, b) => a.keyPath.length - b.keyPath.length)[0];

    if (compoundIndex && this.db._maxKey !== maxString) {
      // Cool! We found such compound index
      // and this browser supports compound indexes (maxKey !== maxString)!
      const keyPathsInValidOrder = (compoundIndex.keyPath as string[]).slice(
        0,
        keyPaths.length
      );
      return this.where(keyPathsInValidOrder).equals(
        keyPathsInValidOrder.map((kp) => indexOrCrit[kp])
      );
    }

    if (!compoundIndex && debug)
      console.warn(
        `The query ${JSON.stringify(indexOrCrit)} on ${this.name} would benefit from a ` +
          `compound index [${keyPaths.join('+')}]`
      );

    // Ok, now let's fallback to finding at least one matching index
    // and filter the rest.
    const { idxByName } = this.schema;

    function equals(a, b) {
      return cmp(a, b) === 0; // Works with all indexable types including binary keys.
    }

    const [idx, filterFunction] = keyPaths.reduce(
      ([prevIndex, prevFilterFn], keyPath) => {
        const index = idxByName[keyPath];
        const value = indexOrCrit[keyPath];
        return [
          prevIndex || index, // idx::=Pick index of first matching keypath
          prevIndex || !index // filter::=null if not needed, otherwise combine function filter
            ? combine(
                prevFilterFn,
                index && index.multi
                  ? (x) => {
                      const prop = getByKeyPath(x, keyPath);
                      return (
                        isArray(prop) &&
                        prop.some((item) => equals(value, item))
                      );
                    }
                  : (x) => equals(value, getByKeyPath(x, keyPath))
              )
            : prevFilterFn,
        ];
      },
      [null, null]
    );

    return idx
      ? this.where(idx.name)
          .equals(indexOrCrit[idx.keyPath])
          .filter(filterFunction)
      : compoundIndex
        ? this.filter(filterFunction) // Has compound but browser bad. Allow filter.
        : this.where(keyPaths).equals(''); // No index at all. Fail lazily with "[a+b+c] is not indexed"
  }

  /** Table.filter()
   *
   * https://dexie.org/docs/Table/Table.filter()
   *
   **/
  filter(filterFunction: (obj: any) => boolean) {
    return this.toCollection().and(filterFunction);
  }

  /** Table.count()
   *
   * https://dexie.org/docs/Table/Table.count()
   *
   **/
  count(thenShortcut?: any) {
    return this.toCollection().count(thenShortcut);
  }

  /** Table.offset()
   *
   * https://dexie.org/docs/Table/Table.offset()
   *
   **/
  offset(offset: number) {
    return this.toCollection().offset(offset);
  }

  /** Table.limit()
   *
   * https://dexie.org/docs/Table/Table.limit()
   *
   **/
  limit(numRows: number) {
    return this.toCollection().limit(numRows);
  }

  /** Table.each()
   *
   * https://dexie.org/docs/Table/Table.each()
   *
   **/
  each(
    callback: (
      obj: any,
      cursor: { key: IndexableType; primaryKey: IndexableType }
    ) => any
  ) {
    return this.toCollection().each(callback);
  }

  /** Table.toArray()
   *
   * https://dexie.org/docs/Table/Table.toArray()
   *
   **/
  toArray(thenShortcut?: any) {
    return this.toCollection().toArray(thenShortcut);
  }

  /** Table.toCollection()
   *
   * https://dexie.org/docs/Table/Table.toCollection()
   *
   **/
  toCollection() {
    return new this.db.Collection(new this.db.WhereClause(this));
  }

  /** Table.orderBy()
   *
   * https://dexie.org/docs/Table/Table.orderBy()
   *
   **/
  orderBy(index: string | string[]) {
    return new this.db.Collection(
      new this.db.WhereClause(
        this,
        isArray(index) ? `[${index.join('+')}]` : index
      )
    );
  }

  /** Table.reverse()
   *
   * https://dexie.org/docs/Table/Table.reverse()
   *
   **/
  reverse(): Collection {
    return this.toCollection().reverse();
  }

  /** Table.mapToClass()
   *
   * https://dexie.org/docs/Table/Table.mapToClass()
   *
   **/
  mapToClass(constructor: Function) {
    const { db, name: tableName } = this;
    this.schema.mappedClass = constructor;
    if (constructor.prototype instanceof Entity) {
      constructor = class extends (constructor as any) {
        get db() {
          return db;
        }
        table() {
          return tableName;
        }
      };
    }
    // Collect all inherited property names (including method names) by
    // walking the prototype chain. This is to avoid overwriting them from
    // database data - so application code can rely on inherited props never
    // becoming shadowed by database object props.
    const inheritedProps = new Set<string>();
    for (let proto = constructor.prototype; proto; proto = getProto(proto)) {
      Object.getOwnPropertyNames(proto).forEach((propName) =>
        inheritedProps.add(propName)
      );
    }

    // Now, subscribe to the when("reading") event to make all objects that come out from this table inherit from given class
    // no matter which method to use for reading (Table.get() or Table.where(...)... )
    const readHook = (obj: Object) => {
      if (!obj) return obj; // No valid object. (Value is null or undefined). Return as is.
      // Create a new object that derives from constructor:
      const res = Object.create(constructor.prototype);
      // Clone members (but never those that collide with a property in the prototype
      // hierchary (MUST BE ABLE TO RELY ON Entity methods and props!)):
      for (let m in obj)
        if (!inheritedProps.has(m))
          try {
            res[m] = obj[m];
          } catch (_) {}
      return res;
    };

    if (this.schema.readHook) {
      this.hook.reading.unsubscribe(this.schema.readHook);
    }
    this.schema.readHook = readHook;
    this.hook('reading', readHook);
    return constructor;
  }

  /** @deprecated */
  defineClass() {
    function Class(content) {
      extend(this, content);
    }
    return this.mapToClass(Class);
  }

  /** Table.add()
   *
   * https://dexie.org/docs/Table/Table.add()
   *
   **/
  add(obj, key?: IndexableType): PromiseExtended<IndexableType> {
    const { auto, keyPath } = this.schema.primKey;
    let objToAdd = obj;
    if (keyPath && auto) {
      objToAdd = workaroundForUndefinedPrimKey(keyPath)(obj);
    }
    return this._trans('readwrite', (trans) => {
      return this.core.mutate({
        trans,
        type: 'add',
        keys: key != null ? [key] : null,
        values: [objToAdd],
      });
    })
      .then((res) =>
        res.numFailures ? Promise.reject(res.failures[0]) : res.lastResult
      )
      .then((lastResult) => {
        if (keyPath) {
          // This part should be here for backward compatibility.
          // If ever feeling too bad about this, please wait to a new major before removing it,
          // and document the change thoroughly.
          try {
            setByKeyPath(obj, keyPath, lastResult);
          } catch (_) {}
        }
        return lastResult;
      });
  }

  /** Table.upsert()
   *
   * https://dexie.org/docs/Table/Table.upsert()
   *
   **/
  upsert(
    key: IndexableType,
    modifications: { [keyPath: string]: any }
  ): PromiseExtended<boolean> {
    const { keyPath } = this.schema.primKey;
    return this._trans('readwrite', (trans) => {
      return this.core.get({ trans, key }).then((existing) => {
        const obj = existing ?? {};
        applyUpdateSpec(obj, modifications);
        if (keyPath) setByKeyPath(obj, keyPath, key);
        return this.core
          .mutate({
            trans,
            type: 'put',
            values: [obj],
            keys: [key],
            upsert: true,
            updates: { keys: [key], changeSpecs: [modifications] },
          })
          .then((res) =>
            res.numFailures ? Promise.reject(res.failures[0]) : !!existing
          );
      });
    });
  }

  /** Table.update()
   *
   * https://dexie.org/docs/Table/Table.update()
   *
   **/
  update(
    keyOrObject,
    modifications:
      | { [keyPath: string]: any }
      | ((
          obj: any,
          ctx: { value: any; primKey: IndexableType }
        ) => void | boolean)
  ): PromiseExtended<number> {
    if (typeof keyOrObject === 'object' && !isArray(keyOrObject)) {
      const key = getByKeyPath(keyOrObject, this.schema.primKey.keyPath);
      if (key === undefined)
        return rejection(
          new exceptions.InvalidArgument(
            'Given object does not contain its primary key'
          )
        );
      /*// object to modify. Also modify given object with the modifications:
      // This part should be here for backward compatibility.
      // If ever feeling too bad about mutating given object, please wait to a new major before removing it,
      // and document the change thoroughly. TODO: Document this change!
      if (!Object.isFrozen(keyOrObject)) try {
        if (typeof modifications !== "function") {
          keys(modifications).forEach(keyPath => {
            setByKeyPath(keyOrObject, keyPath, modifications[keyPath]);
          });
        } else {
          // Now since we support function argument, we should have a similar behavior here as well
          // (as long as we do this mutability stuff on the given object)
          modifications(keyOrObject, {value: keyOrObject, primKey: key});
        }
      } catch {
        // Maybe given object was frozen.
        // This part is not essential. Just move on as nothing happened...
      }*/
      return this.where(':id').equals(key).modify(modifications);
    } else {
      // key to modify
      return this.where(':id').equals(keyOrObject).modify(modifications);
    }
  }

  /** Table.put()
   *
   * https://dexie.org/docs/Table/Table.put()
   *
   **/
  put(obj, key?: IndexableType): PromiseExtended<IndexableType> {
    const { auto, keyPath } = this.schema.primKey;
    let objToAdd = obj;
    if (keyPath && auto) {
      objToAdd = workaroundForUndefinedPrimKey(keyPath)(obj);
    }
    return this._trans('readwrite', (trans) =>
      this.core.mutate({
        trans,
        type: 'put',
        values: [objToAdd],
        keys: key != null ? [key] : null,
      })
    )
      .then((res) =>
        res.numFailures ? Promise.reject(res.failures[0]) : res.lastResult
      )
      .then((lastResult) => {
        if (keyPath) {
          // This part should be here for backward compatibility.
          // If ever feeling too bad about this, please wait to a new major before removing it,
          // and document the change thoroughly.
          try {
            setByKeyPath(obj, keyPath, lastResult);
          } catch (_) {}
        }
        return lastResult;
      });
  }

  /** Table.delete()
   *
   * https://dexie.org/docs/Table/Table.delete()
   *
   **/
  delete(key: IndexableType): PromiseExtended<void> {
    return this._trans('readwrite', (trans) =>
      this.core
        .mutate({ trans, type: 'delete', keys: [key] })
        .then((res) => builtInDeletionTrigger(this, [key], res))
        .then((res) =>
          res.numFailures ? Promise.reject(res.failures[0]) : undefined
        )
    );
  }

  /** Table.clear()
   *
   * https://dexie.org/docs/Table/Table.clear()
   *
   **/
  clear() {
    return this._trans('readwrite', (trans) =>
      this.core
        .mutate({ trans, type: 'deleteRange', range: AnyRange })
        .then((res) => builtInDeletionTrigger(this, null, res))
    ).then((res) =>
      res.numFailures ? Promise.reject(res.failures[0]) : undefined
    );
  }

  /** Table.bulkGet()
   *
   * https://dexie.org/docs/Table/Table.bulkGet()
   *
   * @param keys
   */
  bulkGet(keys: IndexableType[]) {
    return this._trans('readonly', (trans) => {
      return this.core
        .getMany({
          keys,
          trans,
        })
        .then((result) => result.map((res) => this.hook.reading.fire(res)));
    });
  }

  /** Table.bulkAdd()
   *
   * https://dexie.org/docs/Table/Table.bulkAdd()
   *
   **/
  bulkAdd(
    objects: readonly any[],
    keysOrOptions?: ReadonlyArray<IndexableType> | { allKeys?: boolean },
    options?: { allKeys?: boolean }
  ) {
    const keys = Array.isArray(keysOrOptions) ? keysOrOptions : undefined;
    options =
      options || (keys ? undefined : (keysOrOptions as { allKeys?: boolean }));
    const wantResults = options ? options.allKeys : undefined;

    return this._trans('readwrite', (trans) => {
      const { auto, keyPath } = this.schema.primKey;
      if (keyPath && keys)
        throw new exceptions.InvalidArgument(
          'bulkAdd(): keys argument invalid on tables with inbound keys'
        );
      if (keys && keys.length !== objects.length)
        throw new exceptions.InvalidArgument(
          'Arguments objects and keys must have the same length'
        );

      const numObjects = objects.length; // Pick length here to allow garbage collection of objects later
      let objectsToAdd =
        keyPath && auto
          ? objects.map(workaroundForUndefinedPrimKey(keyPath))
          : objects;
      return this.core
        .mutate({
          trans,
          type: 'add',
          keys: keys as IndexableType[],
          values: objectsToAdd,
          wantResults,
        })
        .then(({ numFailures, results, lastResult, failures }) => {
          const result = wantResults ? results : lastResult;
          if (numFailures === 0) return result;
          throw new BulkError(
            `${this.name}.bulkAdd(): ${numFailures} of ${numObjects} operations failed`,
            failures
          );
        });
    });
  }

  /** Table.bulkPut()
   *
   * https://dexie.org/docs/Table/Table.bulkPut()
   *
   **/
  bulkPut(
    objects: readonly any[],
    keysOrOptions?: ReadonlyArray<IndexableType> | { allKeys?: boolean },
    options?: { allKeys?: boolean }
  ) {
    const keys = Array.isArray(keysOrOptions) ? keysOrOptions : undefined;
    options =
      options || (keys ? undefined : (keysOrOptions as { allKeys?: boolean }));
    const wantResults = options ? options.allKeys : undefined;

    return this._trans('readwrite', (trans) => {
      const { auto, keyPath } = this.schema.primKey;
      if (keyPath && keys)
        throw new exceptions.InvalidArgument(
          'bulkPut(): keys argument invalid on tables with inbound keys'
        );
      if (keys && keys.length !== objects.length)
        throw new exceptions.InvalidArgument(
          'Arguments objects and keys must have the same length'
        );

      const numObjects = objects.length; // Pick length here to allow garbage collection of objects later
      let objectsToPut =
        keyPath && auto
          ? objects.map(workaroundForUndefinedPrimKey(keyPath))
          : objects;

      return this.core
        .mutate({
          trans,
          type: 'put',
          keys: keys as IndexableType[],
          values: objectsToPut,
          wantResults,
        })
        .then(({ numFailures, results, lastResult, failures }) => {
          const result = wantResults ? results : lastResult;
          if (numFailures === 0) return result;
          throw new BulkError(
            `${this.name}.bulkPut(): ${numFailures} of ${numObjects} operations failed`,
            failures
          );
        });
    });
  }

  /** Table.bulkUpdate()
   *
   * https://dexie.org/docs/Table.Table.bulkUpdate()
   */
  bulkUpdate(
    keysAndChanges: readonly { key: any; changes: UpdateSpec<any> }[]
  ): PromiseExtended<number> {
    const keys = keysAndChanges.map((entry) => entry.key);
    const changeSpecs = keysAndChanges.map((entry) => entry.changes);
    return this._trans('readwrite', (trans) => {
      const coreTable = this.core;
      const { outbound, extractKey } = coreTable.schema.primaryKey;
      const batchEnds: number[] = [];
      const failures: { [pos: number]: Error } = {};
      let numEntries = 0;
      let numFailures = 0;

      const read = (batchKeys: any[]) =>
        coreTable.getMany({ trans: trans, keys: batchKeys, cache: 'clone' });
      const updateBatch = (objs: any[], batch: number) => {
        const start = batch ? batchEnds[batch - 1] : 0;
        // On the initial read, split the input just before each repeated key.
        const seen = batch === 0 ? new Set<string>() : null;
        const offsetMap: number[] = [];
        const resultKeys: any[] = [];
        const resultObjs: any[] = [];
        objs.forEach((obj, i) => {
          if (obj) {
            const idx = start + i;
            const key = keys[idx];
            if (seen) {
              const id = stringifyKey(key);
              if (seen.has(id)) {
                batchEnds.push(idx);
                seen.clear();
              }
              seen.add(id);
            }
            // Validate all primary keys before submitting the first write.
            // Don't modify nested values in later batches during validation.
            const validateOnly = batch === 0 && batchEnds.length > 0;
            if (validateOnly && outbound) return;
            const changes = validateOnly
              ? deepClone(changeSpecs[idx])
              : changeSpecs[idx];
            for (const keyPath of Object.keys(changes)) {
              setByKeyPath(obj, keyPath, changes[keyPath]);
            }
            // Applying the changes must not move the record to a different
            // primary key. Comparing the change keyPath against primKey.keyPath
            // (the previous approach) silently missed compound keys, whose
            // keyPath is an array, and nested keys changed via a parent object.
            // Extract the resulting key the same way Collection.modify() does
            // and reject any change to an inbound primary key.
            if (!outbound && cmp(extractKey(obj), key) !== 0) {
              throw new exceptions.Constraint(
                `Cannot update primary key in bulkUpdate()`
              );
            }
            if (validateOnly) return;
            offsetMap.push(idx);
            resultKeys.push(key);
            resultObjs.push(obj);
          }
        });
        numEntries += resultKeys.length;
        const end = batchEnds[batch];
        return coreTable
          .mutate({
            trans: trans,
            type: 'put',
            keys: resultKeys,
            values: resultObjs,
            updates: {
              keys: batchEnds.length ? keys.slice(start, end) : keys,
              changeSpecs: batchEnds.length
                ? changeSpecs.slice(start, end)
                : changeSpecs,
            },
          })
          .then((res) => {
            numFailures += res.numFailures;
            for (const offset of Object.keys(res.failures)) {
              failures[offsetMap[offset]] = res.failures[offset];
            }
            if (end != null) {
              // Re-read after the preceding writes so that hooks and partial
              // failures are reflected in the next update of the same key.
              return read(keys.slice(end, batchEnds[batch + 1])).then((next) =>
                updateBatch(next, batch + 1)
              );
            }
            if (!numFailures) return numEntries;
            throw new BulkError(
              `${this.name}.bulkUpdate(): ${numFailures} of ${numEntries} operations failed`,
              failures
            );
          });
      };
      return read(keys).then((objs) => updateBatch(objs, 0));
    });
  }

  /** Table.bulkDelete()
   *
   * https://dexie.org/docs/Table/Table.bulkDelete()
   *
   **/
  bulkDelete(keys: ReadonlyArray<IndexableType>): PromiseExtended<void> {
    const numKeys = keys.length;
    return this._trans('readwrite', (trans) => {
      return this.core
        .mutate({ trans, type: 'delete', keys: keys as IndexableType[] })
        .then((res) => builtInDeletionTrigger(this, keys, res));
    }).then(({ numFailures, lastResult, failures }) => {
      if (numFailures === 0) return lastResult;
      throw new BulkError(
        `${this.name}.bulkDelete(): ${numFailures} of ${numKeys} operations failed`,
        failures
      );
    });
  }
}
