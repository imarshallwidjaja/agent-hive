import { strict as assert } from 'node:assert';
import { warehouseFor } from './cli.ts';
import { postDispatch, type DispatchLog } from './endpoint.ts';

const orders: string[] = [];
const log: DispatchLog = {
  async insertIfNew(id) {
    if (orders.includes(id)) return false;
    orders.push(id);
    return true;
  },
  async has(id) { return orders.includes(id); },
  async append(id) { orders.push(id); },
};
assert.equal(await postDispatch(log, 'A'), 201);
assert.equal(await postDispatch(log, 'A'), 409);
assert.deepEqual(orders, ['A']);
assert.equal(warehouseFor([{ name: 'local', warehouse: 'LON' }], 'local'), 'LON');
