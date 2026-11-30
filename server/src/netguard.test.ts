import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hostBlocked, isPrivateAddress } from './netguard.ts';

test('private, loopback, link-local and metadata addresses are blocked; public ones are not', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.29.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd12::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', 'not-an-ip']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '3.142.41.151', '2606:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('hostnames: internal names and IP literals are blocked without a lookup', async () => {
  for (const host of ['localhost', 'api.localhost', 'journey-agentserver.railway.internal', 'printer.local', '127.0.0.1', '[::1]', '169.254.169.254']) {
    assert.equal(await hostBlocked(host), true, host);
  }
  assert.equal(await hostBlocked('8.8.8.8'), false);
});
