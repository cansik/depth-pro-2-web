import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getWebGpuAdapter } from '../src/photo-backend.ts';

const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X)';

test('Safari on macOS and iOS selects WASM without requesting a GPU adapter', async () => {
  const gpu = { requestAdapter: () => assert.fail('Safari should skip WebGPU') };
  assert.equal(await getWebGpuAdapter({
    userAgent: `${mac} AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15`, gpu,
  }), null);
  assert.equal(await getWebGpuAdapter({
    userAgent: `${iphone} AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1`, gpu,
  }), null);
});

test('other browsers use an available adapter and select WASM when it is missing', async () => {
  const userAgent = `${mac} AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36`;
  const adapter = {} as GPUAdapter;
  assert.equal(await getWebGpuAdapter({ userAgent, gpu: { requestAdapter: async () => adapter } }), adapter);
  assert.equal(await getWebGpuAdapter({ userAgent, gpu: { requestAdapter: async () => null } }), null);
  assert.equal(await getWebGpuAdapter({ userAgent }), null);
});
