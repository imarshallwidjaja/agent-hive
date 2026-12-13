import { TrieRouter } from './src/router/trie-router/router.ts';
import { Hono } from './src/hono.ts';

const trie = new TrieRouter();
trie.add('GET', '/icons*/sheet', 'long');
trie.add('GET', '/icons*', 'icon');
const handlers = path => trie.match('GET', path)[0].map(([name]) => name);
for (const path of ['/icons', '/icons-v2', '/icons/small/menu']) check(handlers(path), ['icon']);
check(handlers('/icon'), []);
trie.add('GET', '/set.+*', 'set');
check(handlers('/set.+light'), ['set']);
check(handlers('/setXlight'), []);

const child = new Hono();
child.post('/cards', c => c.text('cards'));
child.post('/:card', c => c.text('card'));
const app = new Hono();
app.route('/catalog', child);
app.get('/icons*', c => c.text('icon'));
check([await (await app.request('/icons/menu')).text(), app.router.name], ['icon', 'SmartRouter + TrieRouter']);
