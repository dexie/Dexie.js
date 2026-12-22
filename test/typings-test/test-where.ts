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
      people:
        '++id, name, age, *tags, address.city, [name+age], [name+age+address.city]',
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

// Generic helpers: properties declared by the constraint can be queried
// while T is still generic.
function queryGeneric<T extends { id: number; name: string }>(
  table: Table<T, number>,
  value: T['name']
) {
  table.where('name').equals('x');
  table.where(':id').equals(1);
  table.where({ name: value });
  table.where({ id: 1, name: value });
  table.where({ ':id': 1 });
  table.where('[id+name]').equals([1, 'x']);
  table.where(['id', 'name']).equals([1, 'x']);
  // @ts-expect-error: not declared by the constraint
  table.where('nam');
  // @ts-expect-error: not declared by the constraint
  table.where('[id+nam]');
}

// Criteria passed as a variable
const partialPerson: Partial<Person> = { name: 'x' };
db.people.where(partialPerson);

// Properties with numeric names
interface NumericKeys {
  id: number;
  0: number;
  '1': string;
}
declare const numericTable: Table<NumericKeys, number>;
numericTable.where('0').equals(1);
numericTable.where('1').equals('x');
numericTable.where('[id+0]').equals([1, 2]);
numericTable.where({ '0': 1 });
numericTable.where({ '1': 'x' });
// @ts-expect-error: wrong value type for a numeric property name
numericTable.where({ '1': 2 });
// @ts-expect-error: unknown numeric property name
numericTable.where('2');

// Union entity types: properties of every member are accepted
type Shape =
  | { id: number; kind: 'a'; a: string }
  | { id: number; kind: 'b'; b: number };
declare const shapes: Table<Shape, number>;
shapes.where('kind').equals('a');
shapes.where('a').equals('x');
shapes.where('b').equals(1);
shapes.where('[kind+a]').equals(['a', 'x']);
shapes.where({ a: 'x' });
// @ts-expect-error: not a property of any member
shapes.where('c');
// @ts-expect-error: not a property of any member
shapes.where({ c: 1 });
// @ts-expect-error: wrong value type for a numeric property name
numericTable.where({ '0': 'x' });

// Union members: numeric keys and member-only values
type Row =
  | { id: number; 0: number; a: string; details: { city: string } }
  | { id: number; b: string };
declare const rows: Table<Row, number>;
rows.where('0').equals(1);
rows.where({ '0': 1 });
rows.where({ a: 'x' });
rows.where({ 'details.city': 'x' });
rows.where({ b: 'x' });
// @ts-expect-error: wrong value type for a member-only property
rows.where({ a: 123 });
// @ts-expect-error: wrong value type for a member-only nested property
rows.where({ 'details.city': 1 });
// @ts-expect-error: wrong value type for a member-only numeric property
rows.where({ '0': 'x' });

// Dotted path that starts with a numeric property name
const dottedNumeric = db.table<{ id: number; '1': string[] }, number>('dottedNumeric');
dottedNumeric.where('1.0').equals('x');
dottedNumeric.where({ '1.0': 'x' });
// @ts-expect-error: wrong value type for the array element
dottedNumeric.where({ '1.0': 1 });

// Property names that parse as numbers but are not written like one
const oddNumeric = db.table<
  { id: number; '01': string } | { id: number; '1e2': number },
  number
>('oddNumeric');
oddNumeric.where({ '01': 'x' });
oddNumeric.where({ '1e2': 1 });
// @ts-expect-error: wrong value type
oddNumeric.where({ '01': 1 });
// @ts-expect-error: wrong value type
oddNumeric.where({ '1e2': 'x' });

// Dotted path that is also a valid number ('1.5')
dottedNumeric.where('1.5').equals('x');
dottedNumeric.where({ '1.5': 'x' });
// @ts-expect-error: wrong value type for the array element
dottedNumeric.where({ '1.5': 1 });
