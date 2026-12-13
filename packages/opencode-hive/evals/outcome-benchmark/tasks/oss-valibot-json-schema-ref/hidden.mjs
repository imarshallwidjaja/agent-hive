import * as v from '../../library/src/index.ts';
import { toJsonSchema } from './src/index.ts';

const item = v.string();
const convert = key => toJsonSchema(v.object({ item }), { definitions: { [key]: item } });
const special = convert('one/~1/two~');
check(special.properties.item.$ref, '#/$defs/one~1~01~1two~0');
check(Object.keys(special.$defs), ['one/~1/two~']);
check(convert('Item').properties.item.$ref, '#/$defs/Item');
// A lazy schema resolves to its definition through a separate reference path.
const deferred = toJsonSchema(v.object({ item: v.lazy(() => item) }), { definitions: { 'lazy/~item': item } });
check(deferred.properties.item.$ref, '#/$defs/lazy~1~0item');
