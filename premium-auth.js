'use strict';

const path = require('path');

function isPremiumEnabled(value) {
  return /^(yes|true|1)$/i.test(String(value == null ? '' : value).trim());
}

function profilesFolderFor(baseDir, username) {
  const safe = String(username || 'account').replace(/[^a-z0-9._-]/gi, '_').slice(0, 64);
  return path.join(baseDir, 'auth-cache', safe);
}

function msaCodeMessage(data, username) {
  const uri = (data && (data.verification_uri || data.verificationUri)) || 'https://microsoft.com/link';
  const code = (data && (data.user_code || data.userCode)) || '';
  const account = username ? ` (${username})` : '';
  return `🔐 PREMIUM${account}: открой ${uri} и введи код ${code}`;
}

module.exports = { isPremiumEnabled, profilesFolderFor, msaCodeMessage };
