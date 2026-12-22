import { IsStrictlyAny } from './is-strictly-any';
import { IndexableType } from './indexable-type';
import { KeyPaths, KeyPathValue } from './keypaths';

/** Key paths of each member of a union type (KeyPaths alone only sees the
 * properties that all members share), plus numeric property names.
 */
type UnionKeyPaths<T> = T extends any
  ? KeyPaths<Required<T>> | `${keyof T & number}`
  : never;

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
    : KeyPaths<Required<T>> | UnionKeyPaths<T> | (keyof T & string) | ':id';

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

/** Value of key path KP in each union member of T that has it.
 * Property names are looked up directly first (this covers names like '01'
 * or '1e2'). A numeric name like '0' is also looked up as the number key 0.
 * Other paths (like '1.0' into an array) go through KeyPathValue.
 */
type WhereMemberValue<T, KP> = T extends any
  ? KP extends keyof T
    ? WhereValue<T[KP]>
    : KP extends `${infer N extends number}`
      ? `${N}` extends KP
        ? WhereValue<T[N & keyof T]>
        : WhereValue<KeyPathValue<Required<T>, KP & KeyPaths<Required<T>>>>
      : KP extends KeyPaths<Required<T>>
        ? WhereValue<KeyPathValue<Required<T>, KP>>
        : never
  : never;

/** Value accepted for key path KP of T in Table.where({...}).
 * The direct property lookup resolves properties while T is still generic.
 */
type WhereCriteriaValue<T, KP> = KP extends ':id'
  ? IndexableType
  : WhereMemberValue<T, KP> | WhereValue<T[KP & keyof T]>;

/** Equality criteria accepted by Table.where({...}).
 * K is the set of key paths used, inferred from the criteria object.
 */
export type WhereCriteria<T, K extends WhereKeyPath<T> = WhereKeyPath<T>> =
  IsStrictlyAny<T> extends true
    ? { [key: string]: any }
    : { [KP in K]?: WhereCriteriaValue<T, KP> };
