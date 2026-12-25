// T: minecraft-data SlotComponent.bees varint entity-type patch (protocol >= 773).
const assert = require('assert');

require('../bot-base.js');
const { ProtoDefCompiler } = require('protodef').Compiler;
const nbt = require('prismarine-nbt');
const mcData = require('minecraft-data')('26.1');

let failed = 0;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); }
}

const compiler = new ProtoDefCompiler();
compiler.addTypes(require('minecraft-protocol/src/datatypes/compiler-minecraft'));
compiler.addProtocol(mcData.protocol, ['play', 'toClient']);
nbt.addTypesToCompiler('big', compiler);
const types = compiler.compileProtoDefSync();

// varint beeCount=1, entityType=11 (0x0B), anonymousNbt starting 0x0A0B0009 "WorldUUID" (was 168493065 unpatched)
const beeNbt = Buffer.from([0x0a, 0x0b, 0x00, 0x09, ...Buffer.from('WorldUUID'), 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0]);
const slot = Buffer.concat([Buffer.from([1, 0, 1, 0, 77, 1, 11]), beeNbt]);

check('bee Slot decodes entity type + NBT without protodef array-size error', () => {
  const decoded = types.readCtx.Slot(slot, 0, {});
  const bee = decoded.value.components[0].data.bees[0];
  assert.strictEqual(decoded.value.components[0].type, 'bees');
  assert.strictEqual(bee.type, 11);
  assert.deepStrictEqual(bee.nbtData.value.WorldUUID.value, [2]);
  assert.strictEqual(bee.ticksInHive, 0);
});

console.log(failed === 0 ? '--- ALL PASS ---' : `--- ${failed} test(s) failed ---`);
process.exit(failed === 0 ? 0 : 1);
