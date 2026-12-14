'use strict';
// run_number is stable across retries and advances for each new workflow run.
function buildVersion(base, run) {
    if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.0$/.test(base)) {
        throw Error('Use a major.minor.0 release line in package.json');
    }
    if (!/^[1-9]\d*$/.test(run) || !Number.isSafeInteger(Number(run))) {
        throw Error('Expected a positive workflow run number');
    }
    return base.slice(0, -1) + run;
}
if (require.main === module) {
    console.log(buildVersion(require('../package.json').version, process.env.GITHUB_RUN_NUMBER));
}
module.exports = buildVersion;
