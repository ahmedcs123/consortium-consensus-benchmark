// Compiles contracts/Anchor.sol with solc-js 0.8.28 (London EVM, optimizer 200 runs) into build/Anchor.json.
// The compiled artifact is committed, so the laptop does not need the compiler.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import solc from 'solc';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const source = readFileSync(join(root, 'contracts', 'Anchor.sol'), 'utf8');
const input = {
  language: 'Solidity',
  sources: { 'Anchor.sol': { content: source } },
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: 'london',
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
  },
};
const out = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (out.errors || []).filter((e) => e.severity === 'error');
if (errors.length) { console.error(errors.map((e) => e.formattedMessage).join('\n')); process.exit(1); }
const c = out.contracts['Anchor.sol'].Anchor;
mkdirSync(join(root, 'build'), { recursive: true });
const artifact = {
  contractName: 'Anchor',
  compiler: `solc-js ${solc.version()}`,
  settings: { optimizer: input.settings.optimizer, evmVersion: 'london' },
  sourceSha256: createHash('sha256').update(source).digest('hex'),
  abi: c.abi,
  bytecode: '0x' + c.evm.bytecode.object,
};
writeFileSync(join(root, 'build', 'Anchor.json'), JSON.stringify(artifact, null, 2) + '\n');
console.log(`compiled Anchor (${(c.evm.bytecode.object.length / 2)} bytes) with ${artifact.compiler}`);
