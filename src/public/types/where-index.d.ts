import { IsStrictlyAny } from './is-strictly-any';
import { IndexableType } from './indexable-type';
import { KeyPaths, KeyPathValue } from './keypaths';

/** Key paths of T that can be used as an index in Table.where().
 * ':id' always refers to the primary key.
 * Tables typed with any accept any string.
 */
export type WhereKeyPath<T> =
  IsStrictlyAny<T> extends true ? string : KeyPaths<Required<T>> | ':id';

type ValidCompoundParts<
  T,
  S extends string,
> = S extends `${infer Head}+${infer Rest}`
  ? Head extends WhereKeyPath<T>
    ? ValidCompoundParts<T, Rest>
    : false
  : S extends WhereKeyPath<T>
    ? true
    : false;

/** Resolves to I if I is a compound index like '[a+b]' where every part
 * is a key path of T. Resolves to never otherwise.
 */
export type WhereCompoundIndex<T, I extends string> =
  IsStrictlyAny<T> extends true
    ? I
    : I extends `[${infer Inner}]`
      ? Inner extends `${string}+${string}`
        ? ValidCompoundParts<T, Inner> extends true
          ? I
          : never
        : never
      : never;

/** Value accepted for a key path in Table.where({keyPath: value}).
 * For array properties, a single element is also accepted (multiEntry indexes).
 */
type WhereValue<V> = V | (V extends readonly (infer E)[] ? E : never);

/** Equality criteria accepted by Table.where({...}) */
export type WhereCriteria<T> =
  IsStrictlyAny<T> extends true
    ? { [key: string]: any }
    : {
        [KP in WhereKeyPath<T>]?: KP extends ':id'
          ? IndexableType
          : WhereValue<KeyPathValue<Required<T>, KP>>;
      };
