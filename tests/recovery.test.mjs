import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
const CLAIM = 'magic-thinking.claim.v1', OUTBOX = 'magic-thinking.outbox.v1';
const endpoint = 'https://script.google.com/macros/s/test/exec', worker = 'box_test';
async function workerHarness(handle, initial = {}, generate = async () => { throw Error('unexpected generation'); }) {
  const storage = new Map(Object.entries(initial)), elements = new Map(), calls = [];
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '',
      get valueAsNumber() { return Number(this.value); },
      reportValidity() { return this.value === '' || (this.valueAsNumber >= 0 && this.valueAsNumber <= 2); },
      addEventListener(event, fn) { this[event] = fn; },
    });
    return elements.get(id);
  };
  const context = vm.createContext({ console, crypto, URL, location: { protocol: 'https:' },
    document: { cookie: '', baseURI: 'https://example.test/' },
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k) },
    navigator: { onLine: true, locks: { request: async (name, options, fn) => fn({}) } },
    window: { setTimeout: fn => { queueMicrotask(fn); return 1; }, setInterval: () => 1 }, clearInterval() {},
    element,
    QueueClient: class { close() {} async request(action, fields = {}) {
      calls.push({ action, ...fields });
      if (action === 'ping') return { box: 'magic-thinking-box', recoveryVersion: 1, ready: 1 };
      return handle(action, fields, { storage, elements });
    } }
  });
  let source = readFileSync(new URL('../src/laborer.ts', import.meta.url), 'utf8').replace(/^import .*;\n/gm, '').replace('export function', 'function');
  vm.runInContext(stripTypeScriptTypes(source), context);
  context.installLaborer({ available: () => true, lock() {}, generate });
  element('queue-url').value = endpoint; element('queue-worker').value = worker; element('queue-key').value = 'key';
  await element('queue-connect').click();
  await element('queue-start').click();
  return { storage, calls, status: element('queue-status').textContent };
}
test('three lost claim replies release the same ID before any fresh claim', async () => {
  const h = await workerHarness((action, fields, { elements }) => {
    if (action === 'claim') throw Error('Google request timed out');
    if (action === 'releaseClaim') { elements.get('queue-pause').click(); return { ok: true }; }
    throw Error(action);
  });
  const claims = h.calls.filter(c => c.action === 'claim');
  assert.equal(claims.length, 3); assert.equal(new Set(claims.map(c => c.claimId)).size, 1);
  assert.equal(h.calls.at(-1).claimId, claims[0].claimId); assert.equal(h.storage.has(CLAIM), false);
});
test('failed release retains intent and reload retries release without claiming', async () => {
  const saved = JSON.stringify({ endpoint, worker, claimId: crypto.randomUUID(), releasing: true });
  const failed = await workerHarness(() => { throw Error('Lock timeout'); }, { [CLAIM]: saved });
  assert.equal(failed.calls.filter(c => c.action === 'claim').length, 0);
  assert.equal(failed.calls.filter(c => c.action === 'releaseClaim').length, 3);
  assert.equal(JSON.parse(failed.storage.get(CLAIM)).releasing, true);
  const resumed = await workerHarness((action, fields, { elements }) => {
    assert.equal(action, 'releaseClaim'); elements.get('queue-pause').click(); return { ok: true };
  }, { [CLAIM]: failed.storage.get(CLAIM) });
  assert.equal(resumed.storage.has(CLAIM), false);
});
test('exhausted result uploads retain a backup and release before further work', async () => {
  const result = { endpoint, worker, jobId: 'job-1', lease: crypto.randomUUID(), result: 'important output', status: 'Done' };
  const h = await workerHarness((action, fields, { elements, storage }) => {
    if (action === 'complete') throw Error('Google request timed out');
    assert.equal(action, 'releaseClaim');
    assert.equal(JSON.parse(storage.get(`magic-thinking.retained.${result.lease}`)).result, result.result);
    elements.get('queue-pause').click(); return { ok: true };
  }, { [OUTBOX]: JSON.stringify(result) });
  assert.equal(h.calls.filter(c => c.action === 'complete').length, 8);
  assert.equal(h.storage.has(OUTBOX), false);
  assert.equal(h.calls.filter(c => c.action === 'claim').length, 0);
});

test('the queue worker passes zero as an override and leaves blank temperatures to the job', async () => {
  for (const [saved, expected] of [['0', 0], ['', undefined]]) {
    let observed;
    const h = await workerHarness((action, fields, { elements }) => {
      if (action === 'claim') return { job: { id: 'job-1', instructions: '[temperature=1.6] Answer once.', input: '', format: 'text', maxTokens: 32, lease: fields.claimId } };
      assert.equal(action, 'complete');
      elements.get('queue-pause').click();
      return { ok: true };
    }, { 'magic-thinking.temperature.v1': saved }, async (job, write, override) => {
      observed = override;
      write('Answer');
      return { model: 'test', finishReason: 'stop' };
    });
    assert.equal(h.calls.at(-1).status, 'Done');
    assert.equal(observed, expected);
  }
});

test('the queue enables fixed choices per job and requires an exact, complete answer', async () => {
  const cases = [
    { format: 'text', output: 'Any text', status: 'Done' },
    { format: 'choice: YES | NO', choices: ['YES', 'NO'], output: 'YES', status: 'Done' },
    { format: 'choice:A|B|C', choices: ['A', 'B', 'C'], output: 'B', status: 'Done' },
    { format: 'choice:YES|NO', choices: ['YES', 'NO'], output: 'YES because', status: 'Needs review', error: /allowed choices/ },
    { format: 'choice:YES|NO', choices: ['YES', 'NO'], output: 'YE', finishReason: 'length', status: 'Needs review', error: /truncated/ },
    { format: 'choice:YES||NO', status: 'Needs review', error: /distinct, nonempty/ },
    { format: 'choice:YES|YES', status: 'Needs review', error: /distinct, nonempty/ },
  ];
  for (const example of cases) {
    let generationCalls = 0;
    const h = await workerHarness((action, fields, { elements }) => {
      if (action === 'claim') {
        return { job: { id: 'job-1', instructions: 'Choose an answer.', input: '', format: example.format, maxTokens: 32, lease: fields.claimId } };
      }
      assert.equal(action, 'complete');
      elements.get('queue-pause').click();
      return { ok: true };
    }, {}, async (job, write, override, choices) => {
      generationCalls++;
      assert.deepEqual(choices && [...choices], example.choices);
      assert.equal(override, undefined);
      write(example.output);
      return { model: 'test', finishReason: example.finishReason ?? 'stop' };
    });
    assert.equal(generationCalls, Number(example.output !== undefined));
    const complete = h.calls.at(-1);
    assert.equal(complete.status, example.status);
    assert.equal(complete.result, example.output ?? '');
    if (example.error) assert.match(complete.error, example.error);
  }
});
