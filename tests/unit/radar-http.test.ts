import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { afterEach, expect, test, vi } from 'vitest';
import { fetchPublicPage } from '../../src/lib/radar-http';

const mocks = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: mocks.lookup }));
vi.mock('node:https', () => ({ request: mocks.request }));
afterEach(() => vi.resetAllMocks());
function serve(status: number, headers: Record<string, string>, body = '') {
  mocks.request.mockImplementationOnce((_url, _options, callback) => {
    const req = new EventEmitter() as EventEmitter & { end: () => void };
    req.end = () => {
      const response = Object.assign(Readable.from([Buffer.from(body)]), { statusCode: status, headers });
      callback(response);
    };
    return req;
  });
}

test('pins a verified public address without a second DNS lookup', async () => {
  mocks.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  serve(200, { 'content-type': 'text/html' }, '<p>みずほまる</p>');
  const page = await fetchPublicPage('https://example.com/');
  expect(page.text).toContain('みずほまる');
  expect(mocks.lookup).toHaveBeenCalledTimes(1);
  const options = mocks.request.mock.calls[0][1];
  const callback = vi.fn();
  options.lookup('example.com', { all: false }, callback);
  expect(callback).toHaveBeenCalledWith(null, '93.184.216.34', 4);
  options.lookup('example.com', { all: true }, callback);
  expect(callback).toHaveBeenLastCalledWith(null, [{ address: '93.184.216.34', family: 4 }]);
  expect(options.agent).toBe(false);
});

test('mixed public and private DNS responses fail closed', async () => {
  mocks.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }]);
  await expect(fetchPublicPage('https://example.com/')).rejects.toThrow('unsafe_url');
  expect(mocks.request).not.toHaveBeenCalled();
});

test.each(['https://127.0.0.1/', 'https://www.instagram.com/p/Abc/'])('redirects cannot reach disallowed destinations: %s', async location => {
  mocks.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  serve(302, { location });
  await expect(fetchPublicPage('https://example.com/')).rejects.toThrow();
  expect(mocks.request).toHaveBeenCalledTimes(1);
});

test('redirect host DNS is checked before connecting', async () => {
  mocks.lookup.mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }]).mockResolvedValueOnce([{ address: '192.168.1.1', family: 4 }]);
  serve(302, { location: 'https://other.example/' });
  await expect(fetchPublicPage('https://example.com/')).rejects.toThrow('unsafe_url');
  expect(mocks.request).toHaveBeenCalledTimes(1);
});

test('large pages cannot be fed into the model', async () => {
  mocks.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  serve(200, { 'content-type': 'text/html' }, 'a'.repeat(256001));
  await expect(fetchPublicPage('https://example.com/')).rejects.toThrow('source_unavailable');
});
