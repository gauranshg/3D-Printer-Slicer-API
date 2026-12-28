/**
 * Slicer engine command composition helpers.
 */

const path = require('node:path');

/** Plate centres (mm): the Bambu A1 bed and the Saturn 4 Ultra 16K screen. */
const PLATE_CENTER = { FDM: '128,128', SLA: '105.84,59.185' };

/**
 * Resolve slicer executable name from engine identifier.
 * @param {'prusa'|'orca'} engine Slicer engine key.
 * @returns {'prusa-slicer'|'orca-slicer'} CLI executable name.
 */
function resolveSlicerExecutable(engine) {
    return engine === 'orca' ? 'orca-slicer' : 'prusa-slicer';
}

/**
 * Build command-line arguments array for selected slicer engine and technology.
 * @param {'FDM'|'SLA'} technology Active print technology.
 * @param {string} configFile Runtime profile/config path.
 * @param {string} outputPath Desired output artifact path.
 * @param {string} infillPercentage Infill override (e.g. `20%`).
 * @param {'prusa'|'orca'} [engine='prusa'] Selected slicer engine.
 * @param {string | null} [orcaMachineConfigPath=null] Orca machine profile path.
 * @returns {string[]} CLI argument array.
 */
function buildSlicerCommandArgs(technology, configFile, outputPath, infillPercentage, engine = 'prusa', orcaMachineConfigPath = null) {
    if (engine === 'orca') {
        const outputDir = path.dirname(outputPath);
        const settingsFiles = [orcaMachineConfigPath, configFile].filter(Boolean).join(';');
        return ['--load-settings', settingsFiles, '--arrange', '1', '--orient', '1', '--slice', '0', '--outputdir', outputDir];
    }

    const args = ['--load', configFile, '--center', PLATE_CENTER[technology] || PLATE_CENTER.FDM];

    if (technology === 'SLA') {
        args.push('--export-sla', '--output', outputPath);
    } else {
        // Auto supports stay on so overhanging models remain printable, but in
        // PrusaSlicer's light "organic" (tree) style rather than its default
        // grid, which billed 31-63% extra plastic on small/organic parts.
        // Solid infill only below 15 mm² (Bambu Studio's threshold) instead of
        // PrusaSlicer's 70 mm² default, which printed thin features solid.
        // Together these match Bambu A1 slices within ~0.3 g on test models.
        args.push('--support-material', '--support-material-auto',
            '--support-material-style', 'organic',
            '--solid-infill-below-area', '15');
        args.push('--gcode-flavor', 'marlin', '--export-gcode', '--output', outputPath, '--fill-density', infillPercentage);
        // PrusaSlicer validates CLI settings before it loads the runtime INI.
        // At 100% density, its default grid pattern fails that early check.
        if (Number.parseFloat(infillPercentage) === 100) {
            args.push('--fill-pattern', 'rectilinear');
        }
    }

    return args;
}

module.exports = {
    resolveSlicerExecutable,
    buildSlicerCommandArgs
};
