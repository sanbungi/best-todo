import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOgp, publicAddress } from '../src/ogp.js';

test('only public addresses may be fetched for link cards', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254'])
    assert.equal(publicAddress(ip), false, ip);
  for (const ip of [
    '::1',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:7f00:1',
  ])
    assert.equal(publicAddress(ip), false, ip);
  for (const ip of ['93.184.216.34', '2606:2800:220:1::1', '::ffff:93.184.216.34'])
    assert.equal(publicAddress(ip), true, ip);
  assert.equal(publicAddress('example.com'), false);
});

test('OGP tags are read with fallbacks, entities decoded and image URLs resolved', () => {
  const page = new URL('https://example.com/blog/post');
  assert.deepEqual(
    parseOgp(
      `<html><head><title>Fallback</title>
      <meta property="og:title" content="Tom &amp; Jerry &#x2014; 記事">
      <meta content='説明  文' name="description">
      <meta property="og:image" content="/img/a.png">
      <meta property="og:site_name" content="Example Blog"></head></html>`,
      page,
    ),
    {
      url: page.href,
      title: 'Tom & Jerry — 記事',
      description: '説明 文',
      image: 'https://example.com/img/a.png',
      siteName: 'Example Blog',
    },
  );
  const bare = parseOgp(
    '<title>Only title</title><meta property="og:image" content="javascript:alert(1)">',
    new URL('https://www.example.org/'),
  );
  assert.equal(bare.title, 'Only title');
  assert.equal(bare.image, '');
  assert.equal(bare.siteName, 'example.org');
});
