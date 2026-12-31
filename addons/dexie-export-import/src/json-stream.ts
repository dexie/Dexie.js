import clarinet from 'clarinet';
import { readBlobAsync, readBlobSync } from './helpers';

export interface JsonStream<T> {
  pullAsync(numBytes: number): Promise<Partial<T>>;
  pullSync(numBytes: number): Partial<T>;
  done(): boolean;
  eof(): boolean;
  result: Partial<T>;
}

// Objects and arrays that the parser has opened but not closed yet. Kept outside
// of the parsed objects, as these may have an own property of any name.
const incompleteObjects = new WeakSet<object>();

/** Returns true if there is still more to parse of given object or array */
export function isIncomplete(parsedObject: object): boolean {
  return incompleteObjects.has(parsedObject);
}

export function JsonStream<T>(blob: Blob): JsonStream<T> {
  let pos = 0;
  const parser = JsonParser(true);
  // Use TextDecoder in streaming mode so that multi-byte UTF-8 sequences
  // split across chunk boundaries are handled correctly (fixes #2105).
  const decoder = new TextDecoder('utf-8', { fatal: true });

  const rv = {
    async pullAsync(numBytes: number): Promise<Partial<T>> {
      const slize = blob.slice(pos, pos + numBytes);
      pos += numBytes;
      const buf = await readBlobAsync(slize, 'binary');
      // stream: true tells the decoder to keep incomplete multi-byte sequences
      // buffered until the next chunk rather than emitting a replacement char.
      const jsonPart = decoder.decode(buf, { stream: pos < blob.size });
      const result = parser.write(jsonPart);
      rv.result = result || {};
      return result;
    },
    pullSync(numBytes: number): Partial<T> {
      const slize = blob.slice(pos, pos + numBytes);
      pos += numBytes;
      const buf = readBlobSync(slize, 'binary');
      const jsonPart = decoder.decode(buf, { stream: pos < blob.size });
      const result = parser.write(jsonPart);
      rv.result = result || {};
      return result;
    },
    done() {
      return parser.done();
    },
    eof() {
      return pos >= blob.size;
    },
    result: {},
  };

  return rv;
}

export function JsonParser(allowPartial: boolean) {
  const parser = (clarinet as any).parser();
  let level = 0;
  let result: any;
  const stack: any[][] = [];
  let obj: any;
  let key: string | null;
  let done = false;
  let array = false;

  parser.onopenobject = (newKey) => {
    const newObj = {};
    incompleteObjects.add(newObj);
    if (!result) result = newObj;
    if (obj) {
      stack.push([key, obj, array]);
      if (allowPartial) {
        if (array) {
          obj.push(newObj);
        } else {
          obj[key!] = newObj;
        }
      }
    }
    obj = newObj;
    key = newKey;
    array = false;
    ++level;
  };
  parser.onkey = (newKey) => (key = newKey);
  parser.onvalue = (value) => (array ? obj.push(value) : (obj[key!] = value));
  parser.oncloseobject = () => {
    incompleteObjects.delete(obj);
    key = null;
    if (--level === 0) {
      done = true;
    } else {
      const completedObj = obj;
      [key, obj, array] = stack.pop()!;
      if (!allowPartial) {
        if (array) {
          obj.push(completedObj);
        } else {
          obj[key!] = completedObj;
        }
      }
    }
  };
  parser.onopenarray = () => {
    const newObj = [];
    incompleteObjects.add(newObj);
    if (!result) result = newObj;
    if (obj) {
      stack.push([key, obj, array]);
      if (allowPartial) {
        if (array) {
          obj.push(newObj);
        } else {
          obj[key!] = newObj;
        }
      }
    }
    obj = newObj;
    array = true;
    key = null;
    ++level;
  };
  parser.onclosearray = () => {
    incompleteObjects.delete(obj);
    key = null;
    if (--level === 0) {
      done = true;
    } else {
      const completedObj = obj;
      [key, obj, array] = stack.pop()!;
      if (!allowPartial) {
        if (array) {
          obj.push(completedObj);
        } else {
          obj[key!] = completedObj;
        }
      }
    }
  };

  return {
    write(jsonPart: string) {
      parser.write(jsonPart);
      return result;
    },
    done() {
      return done;
    },
  };
}
