const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const scriptPath = path.join(root, 'setup-windows.ps1');
assert.ok(fs.existsSync(scriptPath), 'setup-windows.ps1 must exist');
const src = fs.readFileSync(scriptPath, 'utf8');
assert.match(src, /winget install --id Git\.Git --exact/);
assert.match(src, /winget install --id OpenJS\.NodeJS\.LTS --exact/);
assert.match(src, /git clone --branch \$Branch \$RepoUrl \$InstallDir/);
assert.match(src, /git -C \$InstallDir fetch origin \$Branch/);
assert.match(src, /git -C \$InstallDir pull --ff-only origin \$Branch/);
assert.match(src, /npm install/);

const workflow = fs.readFileSync(path.join(root, '.github/workflows/deploy.yml'), 'utf8');
assert.match(workflow, /'setup-windows\.ps1'/, 'release workflow must package setup-windows.ps1');
const readme = fs.readFileSync(path.join(root, 'README-WINDOWS.md'), 'utf8');
assert.match(readme, /setup-windows\.ps1/, 'README-WINDOWS must document setup-windows.ps1');
console.log('--- All tests passed ---');
