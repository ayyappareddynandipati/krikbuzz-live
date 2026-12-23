// Checks the rate limits on a deployed link, without using up anyone's allowance.
//   node scripts/limits-check.js --url https://your-app.onrender.com
// The RateLimit-Policy header carries a hash of the key we are counted under (pk), so we can see
// from outside whether the server counts us as ourselves, as a shared proxy, or as a faked address.
import { createHash } from 'node:crypto';
import { ipKeyGenerator } from 'express-rate-limit';

const argv = process.argv;
const url = (argv.includes('--url') ? argv[argv.indexOf('--url') + 1] : 'http://localhost:3000').replace(/\/$/, '');
const results = [];
const check = (name, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  (${detail})`);
};
const pk = (r) => r.headers.get('ratelimit-policy')?.match(/pk=:(.*?):/)?.[1] || `none, HTTP ${r.status}`;
const hash = (key) => Buffer.from(createHash('sha256').update(key).digest('hex').slice(0, 12)).toString('base64');
const post = (path, body, headers = {}) => fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const authKey = async (headers) => pk(await fetch(`${url}/api/auth/me`, { headers })); // 401, but it is counted

// 1. who does the server think we are? (Cloudflare tells us our own address)
const trace = await fetch(`${url}/cdn-cgi/trace`).then((r) => r.text()).catch(() => '');
const me = trace.match(/^ip=(.+)$/m)?.[1];
const keys = new Set();
for (let i = 0; i < 12; i++) keys.add(await authKey());
check('one visitor is counted under one key', keys.size === 1, `${keys.size} key(s) in 12 requests`);
if (me) check('that key is our own address, not a proxy', keys.has(hash(ipKeyGenerator(me))), 'compared by hash');

// 2. faked headers must not give a new allowance
const fakes = await Promise.all(['1.2.3.4', '5.6.7.8'].map((ip) => authKey({ 'x-forwarded-for': ip, 'x-real-ip': ip, 'true-client-ip': ip })));
check('faked X-Forwarded-For changes nothing', fakes.every((k) => keys.has(k)) && keys.size === 1, `${new Set([...keys, ...fakes]).size} key(s) in total`);
const cf = await fetch(`${url}/api/auth/me`, { headers: { 'cf-connecting-ip': '1.2.3.4' } });
check('faked CF-Connecting-IP is refused or ignored', cf.status === 403 || keys.has(pk(cf)), `HTTP ${cf.status}`);
const ask = async (headers) => pk(await post('/api/matches/demo/ask', { question: 'who is the top scorer?' }, headers)); // answered by rules, no AI call
const askKeys = new Set([await ask({ authorization: 'Bearer fake-1' }), await ask({ authorization: 'Bearer fake-2' }), await ask({ authorization: 'Bearer fake-3' })]);
check('made-up login tokens do not give new Ask allowances', askKeys.size === 1, `${askKeys.size} key(s) for 3 fake tokens`);

// 3. chat: 5 messages per 10 s per user, then it opens again. The text is abuse that the local
// filter blocks (422), so no AI call is spent and nothing is posted; it still counts for the limit.
const email = `limits${Date.now()}@test.io`;
const { token } = await post('/api/auth/signup', { email, password: 'password-123', name: 'Limits Check' }).then((r) => r.json());
const say = (text) => post('/api/matches/demo/chat', { text }, { authorization: `Bearer ${token}` }).then((r) => r.status);
const codes = [];
for (let i = 0; i < 6; i++) codes.push(await say('you f u c k i n g idiot'));
check('chat blocks message 6 within 10 s', codes.slice(0, 5).every((c) => c === 422) && codes[5] === 429, codes.join(' '));
await new Promise((r) => setTimeout(r, 10500));
const after = await say('you f u c k i n g idiot');
check('chat opens again after 10 s', after === 422, `HTTP ${after}`);

console.log(`\n${results.filter(Boolean).length}/${results.length} passed on ${url}`);
process.exit(results.every(Boolean) ? 0 : 1);
