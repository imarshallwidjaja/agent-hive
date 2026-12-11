import assert from 'node:assert/strict';
import { parseQuery } from './src/index.js';
const q = parseQuery('?a+b=x+y&a%20b=%2B&odd=%GG&empty&eq=x=y');
assert.deepEqual({ ...q }, { 'a b': ['x y', '+'], odd: '%GG', empty: '', eq: 'x=y' });
assert.equal(parseQuery('a=%FF').a, '\uFFFD');
