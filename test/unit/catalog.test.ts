import { expect, it } from 'vitest';
import { customId, isCustom, isProvider, publicBase } from '../../src/core/catalog.ts';
import { parseModel } from '../../src/core/pricing.ts';

it('takes a public https address, in one spelling', () => {
  for (const [given, kept] of [['https://API.Example.org/v1/', 'https://api.example.org/v1'], [' https://api.example.org/v1/chat/completions ', 'https://api.example.org/v1'], ['https://api.example.org', 'https://api.example.org'], ['https://api.example.org:443/v1/models', 'https://api.example.org/v1'], ['https://api.example.org/a/%2e%2e/v1', 'https://api.example.org/v1'], ['https://a.b-c.co.uk/openai/v1', 'https://a.b-c.co.uk/openai/v1']]) expect(publicBase(given!), given).toBe(kept);
});
it('refuses everything that could lead inside, or hide something', () => {
  for (const bad of ['http://api.example.org/v1', 'https://localhost/v1', 'https://127.0.0.1/v1', 'https://0x7f.1/v1', 'https://2130706433/v1', 'https://[::1]/v1', 'https://169.254.169.254/latest', 'https://api.example.org:8443/v1', 'https://user:pass@api.example.org/v1', 'https://api.example.org/v1?key=x', 'https://api.example.org/v1#x',
    'https://printer.local/v1', 'https://db.internal/v1', 'https://metadata.google.internal/', 'https://api.codebilli.com/v1', 'https://codebilli.com', 'https://nodots/v1', 'https://api.example.org/a//b', 'ftp://api.example.org', 'javascript:alert(1)', '', `https://api.example.org/${'a'.repeat(200)}`]) expect(publicBase(bad), bad).toBeNull();
});
it('makes the id from the address, so another address is another provider', async () => {
  const id = await customId('https://api.example.org/v1');
  expect(isCustom(id) && isProvider(id)).toBe(true); expect(await customId('https://api.example.org/v2')).not.toBe(id);
  expect(parseModel(`${id}/my/model:7b`)).toEqual({ provider: id, model: 'my/model:7b' });
  for (const bad of ['custom', 'custom-xyz', 'custom-0123456789abcdeg', `${id}0`]) expect(isProvider(bad), bad).toBe(false);
});
