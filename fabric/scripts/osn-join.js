#!/usr/bin/env node
// Joins every orderer to the channel through the channel participation API (same call as
// `osnadmin channel join`), using mutual TLS with the orderer org admin's TLS client certificate.
// Runs in the "joiner" container (plain Node, no extra packages) from the network folder.
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');

const NET = process.env.NETWORK_DIR || '/network';
const meta = JSON.parse(fs.readFileSync(path.join(NET, 'network.json'), 'utf8'));
const ADMIN_PORT = Number(process.env.ADMIN_PORT || 9443);
const dom = meta.ordererDomain;
const base = path.join(NET, 'crypto', 'ordererOrganizations', dom);
const ca = fs.readFileSync(path.join(base, 'tlsca', `tlsca.${dom}-cert.pem`));
const cert = fs.readFileSync(path.join(base, 'users', `Admin@${dom}`, 'tls', 'client.crt'));
const key = fs.readFileSync(path.join(base, 'users', `Admin@${dom}`, 'tls', 'client.key'));
// JOIN_BLOCK / JOIN_HOSTS (scenario S4): join only the given orderer(s) with a later config block.
// Without them: all orderers of network.json join with the genesis block (unchanged behaviour).
const block = fs.readFileSync(process.env.JOIN_BLOCK ? path.resolve(NET, process.env.JOIN_BLOCK) : path.join(NET, 'genesis.block'));
const joinHosts = process.env.JOIN_HOSTS ? process.env.JOIN_HOSTS.split(',').filter(Boolean) : meta.orderers;

function request(host, method, urlPath, body, headers) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host, port: ADMIN_PORT, method, path: urlPath, ca, cert, key, headers, servername: host, timeout: 10000 },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function multipart(fileBuf) {
  const boundary = '----ccb' + Date.now().toString(16);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="config-block"; filename="genesis.block"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const body = Buffer.concat([head, fileBuf, tail]);
  return { body, headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': body.length } };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function joinOne(host) {
  for (let i = 1; i <= 60; i++) {
    try {
      const list = await request(host, 'GET', '/participation/v1/channels');
      if (list.status === 200) break;
    } catch (e) {
      if (i === 60) throw new Error(`${host}: admin API not reachable (${e.message})`);
    }
    await sleep(2000);
  }
  const already = await request(host, 'GET', `/participation/v1/channels/${meta.channel}`);
  if (already.status === 200) {
    const j = JSON.parse(already.body);
    return `${host}: already joined (${j.consensusRelation}, ${j.status})`;
  }
  const { body, headers } = multipart(block);
  const res = await request(host, 'POST', '/participation/v1/channels', body, headers);
  if (res.status !== 201) throw new Error(`${host}: join failed HTTP ${res.status} ${res.body}`);
  const j = JSON.parse(res.body);
  return `${host}: joined (${j.consensusRelation}, ${j.status})`;
}

(async () => {
  console.log(`== join ${joinHosts.length} orderers to channel ${meta.channel} (${meta.consensus}, N=${meta.n})`);
  for (const host of joinHosts) console.log('  ' + (await joinOne(host)));
  console.log('ORDERERS JOINED');
})().catch((e) => {
  console.error('FAILED: ' + e.message);
  process.exit(1);
});
