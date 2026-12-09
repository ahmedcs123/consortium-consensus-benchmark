#!/usr/bin/env python3
"""Membership artifacts for scenarios S4 (a university joins: one orderer added) and S5 (a university
leaves: one orderer removed) for a ready-made network folder fabric/network/prebuilt/<consensus>-<N>.

Run where the Fabric 3.1.4 binaries (cryptogen, configtxgen, configtxlator) are on PATH:
    python3 fabric/scripts/prebuild-membership.py fabric/network/prebuilt/bft-4 [...more folders]

Adds (never removes or rewrites existing files):
  crypto/.../orderers/orderer<N+1>.orderer.edu   crypto for the spare orderer (`cryptogen extend`, same CAs)
  membership/add-orderer<N+1>.tx                 channel config update that adds it as consenter + endpoint
  membership/remove-orderer<K>.tx (K = 1..N)     channel config update that removes orderer K
  membership/info.json                           what each update changes
The updates are computed against the channel genesis config. A run applies at most one update to a fresh
network, so the read set (version 0) matches. The Orderer group values (ConsenterMapping / etcdraft
consenters, BFT BlockValidation policy, endpoints) are taken from a block that configtxgen builds for the
new consenter set, so they are exactly what Fabric itself generates for that membership. The envelopes are
unsigned; `peer channel update` signs them with the orderer org admin (policy /Channel/Orderer/Admins).
"""
import json, os, re, shutil, subprocess, sys, tempfile

def run(*a, **kw):
    r = subprocess.run(a, capture_output=True, text=True, **kw)
    if r.returncode != 0:
        raise SystemExit(f"FAILED: {' '.join(a)}\n{r.stderr[-1500:]}")
    return r.stdout

def decode(path, typ, tmp):
    out = os.path.join(tmp, 'dec.json')
    run('configtxlator', 'proto_decode', '--input', path, '--type', typ, '--output', out)
    return json.load(open(out))

def encode(obj, typ, tmp, out):
    src = os.path.join(tmp, 'enc.json')
    json.dump(obj, open(src, 'w'))
    run('configtxlator', 'proto_encode', '--input', src, '--type', typ, '--output', out)

def config_of_block(block_path, tmp):
    return decode(block_path, 'common.Block', tmp)['data']['data'][0]['payload']['data']['config']

def build(net):
    net = os.path.abspath(net)
    meta = json.load(open(os.path.join(net, 'network.json')))
    n, cons, dom, ch = meta['n'], meta['consensus'], meta['ordererDomain'], meta['channel']
    spare = f"orderer{n + 1}.{dom}"
    mdir = os.path.join(net, 'membership')
    os.makedirs(mdir, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix='ccbm-')
    try:
        # 1. spare orderer crypto (cryptogen extend only adds what is missing; CAs are reused)
        cc = open(os.path.join(net, 'crypto-config.yaml')).read()
        last = f"      - Hostname: orderer{n}\n"
        if last not in cc:
            raise SystemExit(f"unexpected crypto-config.yaml in {net}")
        cc_ext = cc.replace(last, last + f"      - Hostname: orderer{n + 1}\n")
        ccx = os.path.join(tmp, 'crypto-config.yaml'); open(ccx, 'w').write(cc_ext)
        ca_key = os.path.join(net, 'crypto', 'ordererOrganizations', dom, 'ca')
        before = sorted(os.listdir(ca_key))
        run('cryptogen', 'extend', '--input', os.path.join(net, 'crypto'), '--config', ccx)
        if sorted(os.listdir(ca_key)) != before:
            raise SystemExit('CA folder changed - aborting')
        if not os.path.isdir(os.path.join(net, 'crypto', 'ordererOrganizations', dom, 'orderers', spare)):
            raise SystemExit('spare orderer crypto not created')

        base_cfg = config_of_block(os.path.join(net, 'genesis.block'), tmp)
        ctx = open(os.path.join(net, 'configtx.yaml')).read()

        def entry_bft(i):
            p = f"crypto/ordererOrganizations/{dom}/orderers/orderer{i}.{dom}"
            return (f"    - ID: {i}\n      Host: orderer{i}.{dom}\n      Port: 7050\n      MSPID: OrdererMSP\n"
                    f"      Identity: {p}/msp/signcerts/orderer{i}.{dom}-cert.pem\n"
                    f"      ClientTLSCert: {p}/tls/server.crt\n      ServerTLSCert: {p}/tls/server.crt\n")

        def entry_raft(i):
            p = f"crypto/ordererOrganizations/{dom}/orderers/orderer{i}.{dom}"
            return (f"      - Host: orderer{i}.{dom}\n        Port: 7050\n"
                    f"        ClientTLSCert: {p}/tls/server.crt\n        ServerTLSCert: {p}/tls/server.crt\n")

        def configtx_for(members):
            t = ctx
            # endpoints
            old_ep = ''.join(f"        - orderer{i}.{dom}:7050\n" for i in range(1, n + 1))
            if old_ep not in t: raise SystemExit('OrdererEndpoints block not found')
            t = t.replace(old_ep, ''.join(f"        - orderer{i}.{dom}:7050\n" for i in members))
            entry = entry_bft if cons == 'bft' else entry_raft
            old = ''.join(entry(i) for i in range(1, n + 1))
            if old not in t: raise SystemExit('consenter block not found in configtx.yaml')
            return t.replace(old, ''.join(entry(i) for i in members))

        def variant_config(members):
            d = os.path.join(tmp, 'v'); shutil.rmtree(d, ignore_errors=True); os.makedirs(d)
            open(os.path.join(d, 'configtx.yaml'), 'w').write(configtx_for(members))
            os.symlink(os.path.join(net, 'crypto'), os.path.join(d, 'crypto'))
            blk = os.path.join(d, 'v.block')
            run('configtxgen', '-profile', 'AnchorChannel', '-channelID', ch, '-outputBlock', blk,
                env={**os.environ, 'FABRIC_CFG_PATH': d})
            vcfg = config_of_block(blk, tmp)
            new = json.loads(json.dumps(base_cfg))
            vo, no = vcfg['channel_group']['groups']['Orderer'], new['channel_group']['groups']['Orderer']
            changed = []
            for k in ('Orderers', 'ConsensusType'):
                if k in vo['values'] and vo['values'][k]['value'] != no['values'].get(k, {}).get('value'):
                    no['values'][k]['value'] = vo['values'][k]['value']; changed.append(f'Orderer/values/{k}')
            if 'BlockValidation' in vo['policies'] and vo['policies']['BlockValidation']['policy'] != no['policies']['BlockValidation']['policy']:
                no['policies']['BlockValidation']['policy'] = vo['policies']['BlockValidation']['policy']; changed.append('Orderer/policies/BlockValidation')
            ve = vo['groups']['OrdererOrg']['values']['Endpoints']['value']
            if ve != no['groups']['OrdererOrg']['values']['Endpoints']['value']:
                no['groups']['OrdererOrg']['values']['Endpoints']['value'] = ve; changed.append('Orderer/OrdererOrg/values/Endpoints')
            return new, changed

        def write_update(new_cfg, out):
            a, b = os.path.join(tmp, 'a.pb'), os.path.join(tmp, 'b.pb'),
            encode(base_cfg, 'common.Config', tmp, a)
            encode(new_cfg, 'common.Config', tmp, b)
            upd = os.path.join(tmp, 'u.pb')
            run('configtxlator', 'compute_update', '--channel_id', ch, '--original', a, '--updated', b, '--output', upd)
            u = decode(upd, 'common.ConfigUpdate', tmp)
            env = {'payload': {'header': {'channel_header': {'channel_id': ch, 'type': 2}},
                               'data': {'config_update': u}}}
            encode(env, 'common.Envelope', tmp, out)

        info = {'network': os.path.basename(net), 'consensus': cons, 'n': n, 'spare': spare,
                'computedAgainst': 'genesis config (version 0)', 'updates': {}}
        cur = list(range(1, n + 1))
        cfg, ch_ = variant_config(cur + [n + 1])
        f = f'add-orderer{n + 1}.tx'; write_update(cfg, os.path.join(mdir, f))
        info['updates'][f] = {'members': cur + [n + 1], 'changes': ch_}
        for k in cur:
            mem = [i for i in cur if i != k]
            cfg, ch_ = variant_config(mem)
            f = f'remove-orderer{k}.tx'; write_update(cfg, os.path.join(mdir, f))
            info['updates'][f] = {'members': mem, 'changes': ch_}
        json.dump(info, open(os.path.join(mdir, 'info.json'), 'w'), indent=2)
        print(f"{os.path.basename(net)}: spare {spare}; " + ', '.join(f"{k} [{len(v['changes'])} changes]" for k, v in info['updates'].items()))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

if __name__ == '__main__':
    if len(sys.argv) < 2: raise SystemExit(__doc__)
    for d in sys.argv[1:]: build(d)
