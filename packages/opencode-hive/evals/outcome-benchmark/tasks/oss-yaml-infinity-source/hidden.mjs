import { parseDocument, Scalar } from './src/index.ts';
import { stringifyNumber } from './src/util.ts';

const roundTrip = (text, options) => String(parseDocument(text, options));
const huge = '9'.repeat(400);
check(roundTrip('sha: 61e9540\n'), 'sha: 61e9540\n');
check(roundTrip(`n: -${huge}\n`), `n: -${huge}\n`);
check(roundTrip('n: 6_1e9540\n', { version: '1.1' }), 'n: 6_1e9540\n');
check(roundTrip(`n: +${huge.slice(0, 200)}_${huge.slice(200)}\n`, { version: '1.1' }), `n: +${huge.slice(0, 200)}_${huge.slice(200)}\n`);
check(roundTrip('a: .inf\nb: -.Inf\nc: .NaN\n'), 'a: .inf\nb: -.inf\nc: .nan\n');

const edited = parseDocument('n: 61e9540\n');
edited.get('n', true).value = -Infinity;
check(String(edited), 'n: -.inf\n');

const node = new Scalar(Infinity);
node.source = '61e9540';
check(stringifyNumber(node), '61e9540');
node.source = '5';
check(stringifyNumber(node), '.inf');
