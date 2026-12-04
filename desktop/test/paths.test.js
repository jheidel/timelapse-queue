const assert = require('node:assert/strict');
const { osPathToApiPath, apiPathToOsPath } = require('../paths');

// Unix path round-trips
assert.deepEqual(osPathToApiPath('/', 'linux'), { path: '' });
assert.deepEqual(osPathToApiPath('/home/jeff/Pictures/', 'linux'), { path: 'home/jeff/Pictures' });
assert.deepEqual(osPathToApiPath('/Users/jeff/Movies', 'darwin'), { path: 'Users/jeff/Movies' });
assert.equal(apiPathToOsPath('', 'linux'), '/');
assert.equal(apiPathToOsPath('home/jeff/Pictures', 'linux'), '/home/jeff/Pictures');

// Windows drive path round-trips
assert.deepEqual(osPathToApiPath('C:\\', 'win32'), { path: 'C:' });
assert.deepEqual(osPathToApiPath('c:\\Users\\jeff\\01\\', 'win32'), { path: 'C:/Users/jeff/01' });
assert.deepEqual(osPathToApiPath('Z:\\timelapses\\2026', 'win32'), { path: 'Z:/timelapses/2026' });
assert.equal(apiPathToOsPath('C:', 'win32', 'C:\\Users\\jeff'), 'C:\\');
assert.equal(apiPathToOsPath('C:/Users/jeff/01', 'win32', 'C:\\Users\\jeff'), 'C:\\Users\\jeff\\01');
assert.equal(apiPathToOsPath('', 'win32', 'C:\\Users\\jeff'), 'C:\\Users\\jeff');

// Windows UNC rejection with friendly error
const unc = osPathToApiPath('\\\\nas\\timelapses', 'win32');
assert.ok(unc.error && unc.error.includes('drive letter'), `Expected friendly UNC error, got ${JSON.stringify(unc)}`);

console.log('desktop/test/paths.test.js: ALL PASSED');
