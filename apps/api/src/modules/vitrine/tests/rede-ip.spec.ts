import { describe, expect, it } from 'vitest';
import { ipDesconhecido, redeDoIp } from '../rede-ip.js';

describe('IP que não identifica o cliente', () => {
  it.each([null, '', '0.0.0.0', '::', '::1', '::ffff:0.0.0.0', '::192.0.2.1'])('%s', (ip) => {
    expect(ipDesconhecido(ip)).toBe(true);
  });

  it.each(['203.0.113.7', '::ffff:203.0.113.7', '2001:db8::1'])('%s é conhecido', (ip) => {
    expect(ipDesconhecido(ip)).toBe(false);
  });
});

describe('rede do IP para limites', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:0DB8:0001:0002::9', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['::ffff:c000:201', '192.0.2.1'],
    ['::FFFF:C000:0201', '192.0.2.1'],
    ['0:0:0:0:0:ffff:192.0.2.1', '192.0.2.1'],
    ['0:0:0:0:0:ffff:c000:201', '192.0.2.1'],
    ['64:ff9b::192.0.2.1', '64:ff9b:0:0::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
  ])('%s → %s', (ip, rede) => {
    expect(redeDoIp(ip)).toBe(rede);
  });
});
