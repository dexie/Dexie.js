import { keys, hasOwn, toStringTag } from './utils';

export function getObjectDiff(a: any, b: any, rv?: any, prfx?: string) {
  // Compares objects a and b and produces a diff object.
  const aIsNullish = a == null;
  const bIsNullish = b == null;
  a = aIsNullish ? {} : a;
  b = bIsNullish ? {} : b;
  rv = rv || {};
  prfx = prfx || '';
  keys(a).forEach((prop) => {
    if (!hasOwn(b, prop)) {
      // Property removed
      rv[prfx + prop] = undefined;
    } else {
      var ap = a[prop],
        bp = b[prop];
      if (typeof ap === 'object' && typeof bp === 'object' && ap && bp) {
        const apTypeName = toStringTag(ap);
        const bpTypeName = toStringTag(bp);

        if (apTypeName !== bpTypeName) {
          rv[prfx + prop] = b[prop]; // Property changed to other type
        } else if (apTypeName === 'Object') {
          // Pojo objects (not Date, ArrayBuffer, Array etc). Go deep.
          getObjectDiff(ap, bp, rv, prfx + prop + '.');
        } else if (ap !== bp) {
          // Values differ.
          // Could have checked if Date, arrays or binary types have same
          // content here but I think that would be a suboptimation.
          // Prefer simplicity.
          rv[prfx + prop] = b[prop];
        }
      } else if (ap !== bp) rv[prfx + prop] = b[prop]; // Primitive value changed
    }
  });
  keys(b).forEach((prop) => {
    if (!hasOwn(a, prop)) {
      rv[prfx + prop] = b[prop]; // Property added
    }
  });
  if (!prfx && aIsNullish !== bIsNullish) {
    // Whole-value replacement where exactly one side is nullish (e.g.
    // null -> {} or {x: 1} -> null). Report it under the root key path
    // ('') so updating hooks can tell it apart from a redundant
    // null -> null update, which produces no root entry. Property-level
    // changes may also be present when the non-null side has properties.
    rv[''] = bIsNullish ? null : b;
  }
  return rv;
}
