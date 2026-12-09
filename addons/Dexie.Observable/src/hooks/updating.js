import Dexie from 'dexie';

import { UPDATE } from '../change_types';

export default function initUpdatingHook(db, tableName) {
  return function updatingHook(mods, primKey, oldObj, trans) {
    /// <param name="trans" type="db.Transaction"></param>
    // mods may contain property paths with undefined as value if the property
    // is being deleted. Since we cannot persist undefined we need to act
    // like those changes is setting the value to null instead.
    var modsWithoutUndefined = {};
    // As of current Dexie version (1.0.3) hook may be called even if it wouldn't really change.
    // Therefore we may do that kind of optimization here - to not add change entries if
    // there's nothing to change.
    var anythingChanged = false;
    // A stored record value may legally be null. Reading key paths or
    // cloning null would throw, so treat it as an empty object here. The
    // original oldObj is still reported on the change entry below.
    var oldObjOrEmpty = oldObj == null ? {} : oldObj;
    var newObj = Dexie.deepClone(oldObjOrEmpty);
    for (var propPath in mods) {
      var mod = mods[propPath];
      if (
        propPath === '' &&
        mod !== undefined &&
        (oldObj == null) !== (mod == null)
      ) {
        // Whole-value replacement reported by getObjectDiff() under the
        // root key path when exactly one side is nullish (e.g. null -> {}
        // or {x: 1} -> null). Exactly one of oldObj and mod is nullish
        // here, which distinguishes the root entry from a literal ''
        // property change between two non-null values. getObjectDiff
        // places the root entry after the property entries, so applying
        // it here replaces the cloned old object as the base without
        // losing property mods recorded earlier in the loop (including
        // mods contributed by earlier updating hooks and appended after
        // the diff entries). When the replacement value is null, later
        // setByKeyPath/delByKeyPath calls on newObj no-op safely. The new
        // value is carried by this change's obj below, not by mods. A
        // redundant null -> null update produces no root entry.
        newObj = mod == null ? null : Dexie.deepClone(mod);
        anythingChanged = true;
      } else if (typeof mod === 'undefined') {
        Dexie.delByKeyPath(newObj, propPath);
        modsWithoutUndefined[propPath] = null; // Null is as close we could come to deleting a property when not allowing undefined.
        anythingChanged = true;
      } else {
        var currentValue = Dexie.getByKeyPath(oldObjOrEmpty, propPath);
        if (
          mod !== currentValue &&
          JSON.stringify(mod) !== JSON.stringify(currentValue)
        ) {
          Dexie.setByKeyPath(newObj, propPath, mod);
          modsWithoutUndefined[propPath] = mod;
          anythingChanged = true;
        }
      }
    }
    if (anythingChanged) {
      var change = {
        source: trans.source || null, // If a "source" is marked on the transaction, store it. Useful for observers that want to ignore their own changes.
        table: tableName,
        key: primKey,
        type: UPDATE,
        mods: modsWithoutUndefined,
        oldObj: oldObj,
        obj: newObj,
      };
      var promise = db._changes.add(change); // Just so we get the correct revision order of the update...
      this.onsuccess = function () {
        promise._then(function (rev) {
          trans._lastWrittenRevision = Math.max(
            trans._lastWrittenRevision,
            rev
          );
        });
      };
      this.onerror = function () {
        // If the main operation fails, make sure to regret the change.
        promise._then(function (rev) {
          // Will only happen if app code catches the main operation error to prohibit transaction from aborting.
          db._changes.delete(rev);
        });
      };
    }
  };
}
