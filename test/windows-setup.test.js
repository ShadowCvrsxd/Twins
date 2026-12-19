const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const scriptPath = path.join(root, 'setup-windows.ps1');
assert.ok(fs.existsSync(scriptPath), 'setup-windows.ps1 must exist');
const src = fs.readFileSync(scriptPath, 'utf8');
assert.match(src, /Test-CommandExists 'winget'/);
assert.match(src, /winget install --id \$Id --exact --source winget/);
assert.match(src, /Install-WingetPackage 'Git\.Git' 'git'/);
assert.match(src, /Install-WingetPackage 'OpenJS\.NodeJS\.LTS' 'node'/);
assert.match(src, /git clone --branch \$Branch \$RepoUrl \$InstallDir/);
assert.match(src, /git -C \$InstallDir fetch origin \$Branch/);
assert.match(src, /git -C \$InstallDir pull --ff-only origin \$Branch/);
assert.match(src, /npm install/);
assert.ok(!/[^\x00-\x7F]/.test(src), 'setup-windows.ps1 must stay ASCII for Windows PowerShell 5.1');

const batPath = path.join(root, 'setup-windows.bat');
assert.ok(fs.existsSync(batPath), 'setup-windows.bat must exist');
const batSrc = fs.readFileSync(batPath, 'utf8');
assert.match(batSrc, /-ExecutionPolicy Bypass/);
assert.match(batSrc, /setup-windows\.ps1/);
assert.match(batSrc, /curl\.exe/);
assert.match(batSrc, /pause/);

const workflow = fs.readFileSync(path.join(root, '.github/workflows/deploy.yml'), 'utf8');
assert.match(workflow, /'setup-windows\.ps1'/, 'release workflow must package setup-windows.ps1');
assert.match(workflow, /'setup-windows\.bat'/, 'release workflow must package setup-windows.bat');
const readme = fs.readFileSync(path.join(root, 'README-WINDOWS.md'), 'utf8');
assert.match(readme, /setup-windows\.bat/, 'README-WINDOWS must document setup-windows.bat');
console.log('--- All tests passed ---');
