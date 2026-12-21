import { IsStrictlyAny } from './is-strictly-any';
import { IndexableType } from './indexable-type';
import { KeyPaths, KeyPathValue } from './keypaths';

/** Key paths of each member of a union type (KeyPaths alone only sees the
 * properties that all members share).
 */
type UnionKeyPaths<T> = T extends any ? KeyPaths<Required<T>> : never;

/** Key paths of T that can be used as an index in Table.where().
 * ':id' always refers to the primary key.
 * Tables typed with any accept any string.
 *
 * `keyof T & string` keeps properties usable while T is still a generic type
 * parameter (KeyPaths<T> cannot be resolved before T is known).
 */
export type WhereKeyPath<T> =
  IsStrictlyAny<T> extends true
    ? string
    :
        | KeyPaths<Required<T>>
        | UnionKeyPaths<T>
        | (keyof T & string)
        | `${keyof T & number}`
        | ':id';

/** Each '+'-separated part of S, kept only if it is a key path of T. */
type WhereCompoundParts<
  T,
  S extends string,
> = S extends `${infer Head}+${infer Rest}`
  ? `${Head & WhereKeyPath<T>}+${WhereCompoundParts<T, Rest>}`
  : S & WhereKeyPath<T>;

/** Resolves to I if I is a compound index like '[a+b]' where every part
 * is a key path of T. Resolves to never otherwise.
 */
export type WhereCompoundIndex<T, I extends string> =
  IsStrictlyAny<T> extends true
    ? I
    : I extends `[${infer Inner}]`
      ? Inner extends `${string}+${string}`
        ? `[${WhereCompoundParts<T, Inner>}]`
        : never
      : never;

/** Value accepted for a key path in Table.where({keyPath: value}).
 * For array properties, a single element is also accepted (multiEntry indexes).
 */
type WhereValue<V> = V | (V extends readonly (infer E)[] ? E : never);

/** Value accepted for key path KP of T in Table.where({...}).
 * The direct property lookups resolve properties while T is still generic,
 * and properties with numeric names, which KeyPathValue does not resolve.
 */
type WhereCriteriaValue<T, KP> = KP extends ':id'
  ? IndexableType
  :
      | WhereValue<KeyPathValue<Required<T>, KP>>
      | WhereValue<T[KP & keyof T]>
      | (KP extends `${infer N extends number}`
          ? WhereValue<T[N & keyof T]>
          : never);

/** Equality criteria accepted by Table.where({...}).
 * K is the set of key paths used, inferred from the criteria object.
 */
export type WhereCriteria<T, K extends WhereKeyPath<T> = WhereKeyPath<T>> =
  IsStrictlyAny<T> extends true
    ? { [key: string]: any }
    : { [KP in K]?: WhereCriteriaValue<T, KP> };
