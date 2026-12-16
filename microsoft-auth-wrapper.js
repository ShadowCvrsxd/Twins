'use strict';

const path = require('path');
const { Authflow: PrismarineAuth, Titles } = require('prismarine-auth');
const minecraftFolderPath = require('minecraft-folder-path');
const debug = require('debug')('minecraft-protocol:microsoft-auth');

function validateOptions(options) {
  if (!options.profilesFolder) {
    options.profilesFolder = path.join(minecraftFolderPath, 'nmp-cache');
  }
  if (options.authTitle === undefined) {
    options.authTitle = Titles.MinecraftNintendoSwitch;
    options.deviceType = 'Nintendo';
    options.flow = 'live';
  }
}

async function microsoftAuthWrapper(client, options) {
  validateOptions(options);

  if (!client.authflow) {
    client.authflow = new PrismarineAuth(
      options.username,
      options.profilesFolder,
      options,
      options.onMsaCode
    );
  }

  try {
    const { token, entitlements, profile, certificates } = await client.authflow.getMinecraftJavaToken({
      fetchProfile: true,
      fetchCertificates: !options.disableChatSigning
    });

    debug('[mc] entitlements', entitlements);
    debug('[mc] profile', profile);

    if (!profile || profile.error) {
      throw new Error(`Failed to obtain profile data for ${options.username}, does the account own minecraft?`);
    }

    options.haveCredentials = token !== null;

    const session = {
      accessToken: token,
      selectedProfile: profile,
      availableProfile: [profile]
    };

    Object.assign(client, certificates);
    client.session = session;
    client.username = profile.name;

    options.accessToken = token;
    client.emit('session', session);

    options.connect(client);
  } catch (err) {
    if (options.password) {
      console.warn('Sign in failed, try removing the password field\n');
    }
    if (err.toString().includes('Not Found')) {
      console.warn(`Please verify that the account ${options.username} owns Minecraft\n`);
    }
    client.emit('error', err);
  }
}

module.exports = { microsoftAuthWrapper };