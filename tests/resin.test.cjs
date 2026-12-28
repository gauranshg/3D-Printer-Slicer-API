const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { buildSlicerCommandArgs } = require('../app/services/slice/engine');
const { parseOutputDetailed } = require('../app/services/slice/model-stats');
const { resolveSlaFitRotation } = require('../app/services/slice/input-processing');
const { resolveProfileSelection, resolveBuildVolumeLimits } = require('../app/services/slice/profiles');

const PROFILE = 'RESIN_S4U_0.05mm.ini';

/** Minimal ZIP with one uncompressed config.ini, which is all the parser reads. */
function writeSl1(file, config) {
    const zlib = require('node:zlib');
    const name = Buffer.from('config.ini');
    const data = Buffer.from(config);
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0);
    fields.writeUInt32LE(zlib.crc32(data), 10);
    fields.writeUInt32LE(data.length, 14);
    fields.writeUInt32LE(data.length, 18);
    fields.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), fields, name, data]);
    const central = Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), fields, Buffer.alloc(14), name]);
    const end = Buffer.alloc(22);
    end.write('PK\x05\x06', 0, 'latin1');
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length, 12);
    end.writeUInt32LE(local.length, 16);
    fs.writeFileSync(file, Buffer.concat([local, central, end]));
}

async function statsFor(config) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resin-'));
    try {
        const file = path.join(dir, 'part.sl1');
        writeSl1(file, config);
        return await parseOutputDetailed(file, 'SLA', 0.05, 20);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test('resin stats come from the sliced archive', async () => {
    const stats = await statsFor('action = print\nnumFade = 10\nnumFast = 490\nnumSlow = 10\nusedMaterial = 8.265849\n');
    assert.equal(stats.resin_ml, 8.265849);
    assert.equal(stats.layer_count, 500);
    assert.equal(stats.printed_height_mm, 25);
});

test('a resin slice without material or layers fails instead of pricing at zero', async () => {
    await assert.rejects(statsFor('numFast = 500\nusedMaterial = 0.000\n'), /no material/);
    await assert.rejects(statsFor('usedMaterial = 8.2\n'), /no layers/);
});

test('resin models keep their pose, or turn only when that makes them fit', () => {
    const max = { x: 210, y: 117, z: 210 };
    const fit = (x, y, z) => resolveSlaFitRotation({ x, y, z }, max);
    assert.deepEqual(fit(60, 40, 90), { x: 0, y: 0, z: 0 });
    assert.deepEqual(fit(40, 180, 90), { x: 0, y: 0, z: 90 });
    assert.deepEqual(fit(180, 170, 90), { x: 90, y: 0, z: 0 });
    assert.ok(fit(100, 200, 200));
    assert.equal(fit(227, 44, 100), null);
    assert.equal(fit(150, 150, 150), null);
});

test('each technology is centred on its own plate', () => {
    const center = (args) => args[args.indexOf('--center') + 1];
    assert.equal(center(buildSlicerCommandArgs('FDM', 'p.ini', 'o.gcode', '20%')), '128,128');
    assert.equal(center(buildSlicerCommandArgs('SLA', 'p.ini', 'o.sl1', '20%')), '105.84,59.185');
});

test('the Saturn profile exists and carries our size limits', () => {
    const selection = resolveProfileSelection('prusa', 'SLA', 0.05, { prusaProfile: PROFILE });
    assert.equal(selection.isValid, true);
    const limits = resolveBuildVolumeLimits('prusa', 'SLA', selection.baseConfigFile, null);
    assert.deepEqual(limits.max, { x: 210, y: 117, z: 210 });
});
