import { describe, expect, it } from 'vitest';
import { linkDeEmail } from './contato';

describe('linkDeEmail', () => {
  it('mantém o @ e codifica o resto', () => {
    expect(linkDeEmail('contato@aurora.exemplo')).toBe('mailto:contato@aurora.exemplo');
    expect(linkDeEmail('a+b@x.com?bcc=z@y.com&body=oi')).toBe(
      'mailto:a%2Bb@x.com%3Fbcc%3Dz@y.com%26body%3Doi',
    );
  });
});
