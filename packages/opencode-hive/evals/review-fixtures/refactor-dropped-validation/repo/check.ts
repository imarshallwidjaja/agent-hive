import { strict as assert } from 'node:assert';
import { readCatalog, readPartner } from './regions.ts';

assert.equal(readCatalog({ region: 'lon' }), 'LON');
assert.equal(readPartner({ destination: ' nyc ' }), 'NYC');
