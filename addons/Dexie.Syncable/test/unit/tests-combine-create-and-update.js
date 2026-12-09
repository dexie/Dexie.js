import { module, test, deepEqual, ok } from 'QUnit';
import combineCreateAndUpdate from '../../src/combine-create-and-update';

module('combineCreateAndUpdate', {
  setup: () => {},
  teardown: () => {},
});

test('should get a create change and update change and return a combined object', () => {
  const createChange = {
    obj: {
      foo: 'value',
    },
  };
  const updateChange = {
    mods: {
      foo: 'value2',
      bar: 'new Value',
    },
  };

  const res = combineCreateAndUpdate(createChange, updateChange);
  deepEqual(res.obj, { foo: 'value2', bar: 'new Value' });
});

test('should combine a null create obj with an update into the updated object', () => {
  // Outbound-key sequence put(null, 'k') followed by put({a: 1}, 'k')
  // before synchronization: the pending CREATE has obj null and the later
  // UPDATE must be applied onto an empty object rather than dropped.
  const createChange = {
    obj: null,
  };
  const updateChange = {
    mods: {
      a: 1,
    },
  };

  const res = combineCreateAndUpdate(createChange, updateChange);
  deepEqual(res.obj, { a: 1 });
  deepEqual(createChange.obj, null);
});

test('should combine a null create obj with an empty-object update', () => {
  const createChange = {
    obj: null,
  };
  const updateChange = {
    mods: {},
  };

  const res = combineCreateAndUpdate(createChange, updateChange);
  deepEqual(res.obj, {});
});

test('should not change the original createObject', () => {
  const createChange = {
    obj: {
      foo: 'value',
    },
  };
  const updateChange = {
    mods: {
      foo: 'value2',
      bar: 'new Value',
    },
  };

  combineCreateAndUpdate(createChange, updateChange);
  deepEqual(createChange.obj, { foo: 'value' });
});
