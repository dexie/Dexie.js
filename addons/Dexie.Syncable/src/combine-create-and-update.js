import Dexie from 'dexie';

export default function combineCreateAndUpdate(prevChange, nextChange) {
  var clonedChange = Dexie.deepClone(prevChange); // Clone object before modifying since the earlier change in db.changes[] would otherwise be altered.
  // A CREATE may carry a null obj (e.g. put(null, key) on an outbound-key
  // table). setByKeyPath() would no-op on a null base, leaving obj null
  // although a later UPDATE changed the record. Start from an empty object
  // instead, preserving any existing non-null base.
  if (clonedChange.obj == null) clonedChange.obj = {};
  Object.keys(nextChange.mods).forEach(function (keyPath) {
    Dexie.setByKeyPath(clonedChange.obj, keyPath, nextChange.mods[keyPath]);
  });
  return clonedChange;
}
