/**
 * Input conversion and orientation pipeline helpers.
 */

const fs = require('node:fs');
const path = require('node:path');
const { EXTENSIONS } = require('../../config/constants');
const { PYTHON_EXECUTABLE } = require('../../config/python');
const { runCommand } = require('./command');

/**
 * Convert supported non-STL inputs to STL for downstream slicing.
 * @param {string} processableFile Source file path.
 * @param {string[]} filesCleanupList Temporary file collector.
 * @returns {Promise<string>} Final STL-compatible file path.
 */
async function convertInputToStl(processableFile, filesCleanupList) {
    const currentExt = path.extname(processableFile).toLowerCase();
    let finalStlPath = processableFile;

    if (['.obj', '.3mf', '.ply'].includes(currentExt)) {
        console.log('[INFO] Converting Mesh to STL...');
        finalStlPath = processableFile + '.stl';
        filesCleanupList.push(finalStlPath);
        await runCommand(PYTHON_EXECUTABLE, ['mesh2stl.py', processableFile, finalStlPath]);
        return finalStlPath;
    }

    if (EXTENSIONS.cad.includes(currentExt)) {
        console.log('[INFO] Converting CAD to STL...');
        finalStlPath = processableFile + '.stl';
        filesCleanupList.push(finalStlPath);
        await runCommand(PYTHON_EXECUTABLE, ['cad2stl.py', processableFile, finalStlPath]);
        return finalStlPath;
    }

    return finalStlPath;
}

/**
 * Whether uploads of this technology are re-oriented before slicing.
 *
 * FDM quotes keep the uploaded pose (2026-11-05). The "stable pose" search
 * laid upright models on their side (an 18 cm bust sliced at 10 cm tall),
 * adding supports and ~20% print time versus how the owner prints the same
 * file in Bambu Studio, which keeps the imported orientation.
 * Resin keeps it too (2026-12-28), except when the model only fits the plate
 * turned - see resolveSlaFitRotation. This stays the one switch for the search.
 * @param {'FDM'|'SLA'} technology Active technology mode.
 * @returns {boolean} True when orientation optimization should run.
 */
function shouldOptimizeOrientation(_technology) {
    return false;
}

/**
 * Attempt orientation optimization and fall back to original file on failure.
 * FDM uploads are returned untouched (see shouldOptimizeOrientation).
 * @param {string} processableFile STL input path.
 * @param {'FDM'|'SLA'} technology Active technology mode.
 * @param {string[]} filesCleanupList Temporary file collector.
 * @returns {Promise<string>} Optimized or original STL path.
 */
async function tryOptimizeOrientation(processableFile, technology, filesCleanupList) {
    if (!shouldOptimizeOrientation(technology)) {
        console.log(`[INFO] Keeping uploaded orientation for ${technology}.`);
        return processableFile;
    }
    console.log(`[INFO] Optimizing orientation for ${technology}...`);
    const orientedStlPath = processableFile.replace('.stl', '_oriented.stl');

    try {
        await runCommand(PYTHON_EXECUTABLE, ['orient.py', processableFile, orientedStlPath, technology]);
        if (fs.existsSync(orientedStlPath)) {
            filesCleanupList.push(orientedStlPath);
            return orientedStlPath;
        }
    } catch (error_) {
        console.warn(`[WARN] Orientation optimization failed, proceeding with original. Error: ${error_.message}`);
    }

    return processableFile;
}

/**
 * Decide whether a failed slice deserves one more try on the unrotated model.
 * Re-exported (rotated) STLs have crashed PrusaSlicer where the upload sliced
 * fine (2026-10-19, std::bad_alloc), so a failure on an oriented file is not
 * proof the model is bad. Timeouts are not retried: a second run would double
 * an already maximal wait.
 * @param {Error & {killed?: boolean}} err Slicer failure.
 * @param {string} slicedFile File the failed slice ran on.
 * @param {string} unorientedFile Model before orientation optimization.
 * @returns {boolean} True when slicing unorientedFile is worth trying.
 */
function shouldRetryWithoutOrientation(err, slicedFile, unorientedFile) {
    if (!unorientedFile || slicedFile === unorientedFile) return false;
    if (err?.killed) return false;
    return true;
}

/** Every axis-aligned pose, as scale_model.py angles and the size it gives. */
const AXIS_POSES = [
    { rotationDeg: { x: 0, y: 0, z: 0 }, size: (d) => ({ x: d.x, y: d.y, z: d.z }) },
    { rotationDeg: { x: 0, y: 0, z: 90 }, size: (d) => ({ x: d.y, y: d.x, z: d.z }) },
    { rotationDeg: { x: 90, y: 0, z: 0 }, size: (d) => ({ x: d.x, y: d.z, z: d.y }) },
    { rotationDeg: { x: 0, y: 90, z: 0 }, size: (d) => ({ x: d.z, y: d.y, z: d.x }) },
    { rotationDeg: { x: 90, y: 0, z: 90 }, size: (d) => ({ x: d.z, y: d.x, z: d.y }) },
    { rotationDeg: { x: 0, y: 90, z: 90 }, size: (d) => ({ x: d.y, y: d.z, z: d.x }) }
];

/**
 * Rotation that makes a resin model fit the long, narrow plate: none when the
 * uploaded pose fits, else the first axis-aligned turn that does. Returns null
 * when nothing fits (the caller's size check then reports the uploaded size).
 * @param {{x: number, y: number, z: number}} dimensions Uploaded size in mm.
 * @param {{x: number, y: number, z: number}} max Largest printable size in mm.
 * @returns {{x: number, y: number, z: number} | null} Angles in degrees.
 */
function resolveSlaFitRotation(dimensions, max) {
    const pose = AXIS_POSES.find((candidate) => {
        const size = candidate.size(dimensions);
        return size.x <= max.x && size.y <= max.y && size.z <= max.z;
    });
    return pose ? { ...pose.rotationDeg } : null;
}

module.exports = {
    resolveSlaFitRotation,
    convertInputToStl,
    shouldOptimizeOrientation,
    tryOptimizeOrientation,
    shouldRetryWithoutOrientation
};
