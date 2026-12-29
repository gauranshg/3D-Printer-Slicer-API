const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Stand in for PrusaSlicer before model-stats picks up runCommand.
const command = require('../app/services/slice/command');
const calls = [];
command.runCommand = async (executable, args) => {
    calls.push([executable, ...args]);
    return { stdout: 'size_x = 1.500000\nsize_y = 2.500000\nsize_z = 3.500000\n', stderr: '' };
};
const { getModelInfo } = require('../app/services/slice/model-stats');

const FROM_SLICER = { x: 1.5, y: 2.5, z: 3.5, height_mm: 3.5 };
const FACES = [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
    [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]
];

/** Triangles of a closed box. */
function box(size, origin = [0, 0, 0]) {
    const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]
        .map((corner) => corner.map((unit, axis) => unit * size[axis] + origin[axis]));
    return FACES.map((face) => face.map((index) => corners[index]));
}

function binaryStl(triangles, header = 'binary') {
    const data = Buffer.alloc(84 + triangles.length * 50);
    data.write(header, 0, 'latin1');
    data.writeUInt32LE(triangles.length, 80);
    triangles.forEach((triangle, index) => {
        const offset = 84 + index * 50;
        data.writeFloatLE(-1, offset);
        triangle.flat().forEach((value, i) => data.writeFloatLE(value, offset + 12 + i * 4));
    });
    return data;
}

/** Write `content`, measure it, and report whether PrusaSlicer was started. */
async function measure(content, name = 'part.stl') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-info-'));
    try {
        const file = path.join(dir, name);
        if (content !== null) fs.writeFileSync(file, content);
        calls.length = 0;
        const info = await getModelInfo(file);
        if (calls.length > 0) assert.deepEqual(calls, [['prusa-slicer', '--info', file]]);
        return { info, startedSlicer: calls.length > 0 };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const BOX = box([20, 30, 40.5], [-10, 5, -2]);
const BOX_SIZE = { x: 20, y: 30, z: 40.5, height_mm: 40.5 };

test('a binary STL is measured without starting PrusaSlicer', async () => {
    assert.deepEqual(await measure(binaryStl(BOX)), { info: BOX_SIZE, startedSlicer: false });
    assert.deepEqual(await measure(binaryStl(BOX), 'PART.STL'), { info: BOX_SIZE, startedSlicer: false });
});

test('a binary STL whose header starts with "solid" is still binary', async () => {
    assert.deepEqual(await measure(binaryStl(BOX, 'solid part')), { info: BOX_SIZE, startedSlicer: false });
});

test('sizes carry the same 32-bit rounding as --info', async () => {
    // PrusaSlicer 2.9.6 prints 256.000000 x 256.000000 x 255.999977 for this box;
    // plain max - min gives y = 256.000008, over the 256 mm limit.
    const { info, startedSlicer } = await measure(binaryStl(box([256, 256, 256], [1000.1, -127.9, 33.3])));
    assert.equal(startedSlicer, false);
    assert.deepEqual(info, { x: 256, y: 256, z: 255.999977, height_mm: 255.999977 });
});

test('files that are not a complete binary STL go to PrusaSlicer', async () => {
    const good = binaryStl(BOX);
    const ascii = `solid part\n${BOX.map((triangle) => `facet normal 0 0 1\nouter loop\n${triangle.map((v) => `vertex ${v.join(' ')}`).join('\n')}\nendloop\nendfacet`).join('\n')}\nendsolid part\n`;
    const cases = {
        ascii,
        truncated: good.subarray(0, good.length - 50),
        'odd length': Buffer.concat([good, Buffer.alloc(7)]),
        'zero triangles': binaryStl([]),
        'shorter than a header': Buffer.from('solid'),
        empty: Buffer.alloc(0),
        missing: null
    };
    for (const [name, content] of Object.entries(cases)) {
        assert.deepEqual(await measure(content), { info: FROM_SLICER, startedSlicer: true }, name);
    }
    assert.deepEqual(await measure(good, 'part.obj'), { info: FROM_SLICER, startedSlicer: true });
});

test('non-finite coordinates go to PrusaSlicer', async () => {
    for (const value of [Number.NaN, Infinity, -Infinity]) {
        const data = binaryStl(BOX);
        data.writeFloatLE(value, 84 + 5 * 50 + 12);
        assert.deepEqual(await measure(data), { info: FROM_SLICER, startedSlicer: true }, String(value));
    }
});

test('a binary STL PrusaSlicer would misread as ASCII goes to PrusaSlicer', async () => {
    const data = binaryStl(box([10, 10, 10], [2, 2, 2]));
    for (let offset = 84; offset < data.length; offset += 50) data.fill(0, offset, offset + 12);
    assert.deepEqual(await measure(data), { info: FROM_SLICER, startedSlicer: true });
});

test('loose or cracked outermost triangles go to PrusaSlicer, which drops them', async () => {
    const cracked = box([20, 20, 20]).map((triangle) => triangle.map((vertex) => [...vertex]));
    cracked[2][1][2] = 25;
    const cases = {
        'stray triangle': [...BOX, [[100, 0, 0], [120, 0, 0], [100, 20, 0]]],
        'stray point': [...BOX, [[100, 0, 0], [100, 0, 0], [100, 0, 0]]],
        'spike on an edge': [...BOX, [BOX[0][0], BOX[0][2], [0, -60, 0]]],
        cracked
    };
    for (const [name, triangles] of Object.entries(cases)) {
        assert.deepEqual(await measure(binaryStl(triangles)), { info: FROM_SLICER, startedSlicer: true }, name);
    }
});

test('loose triangles inside the model do not matter', async () => {
    const triangles = [...BOX, [[0, 10, 5], [0, 10, 5], [0, 10, 5]], [[0, 10, 5], [1, 10, 5], [0, 11, 5]]];
    assert.deepEqual(await measure(binaryStl(triangles)), { info: BOX_SIZE, startedSlicer: false });
});
