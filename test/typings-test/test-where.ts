import Dexie, { EntityTable, Table } from '../../dist/dexie';

// Issue 1715: Table.where() should check index names and criteria
// against the table's type.

interface Person {
  id: number;
  name: string;
  age: number;
  tags: string[];
  address: {
    city: string;
    zip?: string;
  };
}

class WhereDB extends Dexie {
  people!: EntityTable<Person, 'id'>;
  loose!: Table; // Table<any, any>
  constructor() {
    super('WhereDB');
    this.version(1).stores({
      people: '++id, name, age, *tags, address.city, [name+age], [name+age+address.city]',
      loose: '++id',
    });
  }
}

const db = new WhereDB();

// Plain key paths
db.people.where('name').equals('x');
db.people.where('age').above(3);
db.people.where('tags').equals('foo');
// Nested key path
db.people.where('address.city').equals('Stockholm');
db.people.where('address.zip').equals('12345');
// Primary key
db.people.where(':id').equals(1);
db.people.where('id').equals(1);
// Compound indexes
db.people.where('[name+age]').between(['foo', 1], ['foo', 100]);
db.people.where('[name+age+address.city]').equals(['foo', 1, 'x']);
db.people.where(['name', 'age']).equals(['foo', 1]);

// Equality criteria
db.people.where({ name: 'x' });
db.people.where({ name: 'x', age: 3 });
db.people.where({ 'address.city': 'Stockholm' });
db.people.where({ tags: 'foo' }); // multiEntry: one element
db.people.where({ tags: ['foo'] });
db.people.where({ ':id': 1 });

// @ts-expect-error: unknown property
db.people.where('nam');
// @ts-expect-error: unknown nested property
db.people.where('address.town');
// @ts-expect-error: unknown part in a compound index
db.people.where('[name+agee]');
// @ts-expect-error: a compound index needs at least two parts
db.people.where('[name]');
// @ts-expect-error: unknown property in an array of key paths
db.people.where(['name', 'agee']);
// @ts-expect-error: unknown property in criteria
db.people.where({ nam: 'x' });
// @ts-expect-error: wrong value type in criteria
db.people.where({ age: 'three' });
// @ts-expect-error: wrong value type for a nested key path
db.people.where({ 'address.city': 3 });

// Tables typed with any stay loose
db.loose.where('anything').equals(1);
db.loose.where('[a+b+c]').equals([1, 2, 3]);
db.loose.where(['a', 'b']).equals([1, 2]);
db.loose.where({ anything: 1, 'some.path': 'x' });
db.table('other').where('whatever').equals(1);
db.table('other').where({ whatever: 1 });
