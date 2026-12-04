const os = require('node:os');

/**
 * Convert a local OS directory path into the forward-slash API path expected
 * by /filebrowser when running in --local_fs mode.
 *
 * Returns { path } on success or { error } for unsupported paths (e.g. Windows UNC).
 */
function osPathToApiPath(osPath, platform = process.platform) {
  const raw = String(osPath || '').trim();
  if (!raw) {
    return { path: '' };
  }

  if (platform === 'win32') {
    if (raw.startsWith('\\\\') || raw.startsWith('//')) {
      return {
        error: 'Network UNC paths are not supported directly. Map the share to a drive letter (such as Z:\\) first.',
      };
    }
    const m = /^([A-Za-z]):(?:[\\/](.*))?$/.exec(raw);
    if (!m) {
      return { error: `Unsupported Windows folder path: ${raw}` };
    }
    const drive = m[1].toUpperCase();
    const rest = (m[2] || '')
      .replace(/\\/g, '/')
      .replace(/^\/+|\/+$/g, '');
    return { path: rest ? `${drive}:/${rest}` : `${drive}:` };
  }

  const trimmed = raw.replace(/^\/+|\/+$/g, '');
  return { path: trimmed };
}

/**
 * Convert a /filebrowser API path back into a local OS path suitable as the
 * default directory for native OS dialogs.
 */
function apiPathToOsPath(apiPath, platform = process.platform, fallbackDir = os.homedir()) {
  const raw = String(apiPath || '').trim();
  if (platform === 'win32') {
    if (!raw || raw === '.') {
      return fallbackDir;
    }
    const m = /^([A-Za-z]):(?:[\\/](.*))?$/.exec(raw);
    if (!m) {
      return fallbackDir;
    }
    const drive = m[1].toUpperCase();
    const rest = (m[2] || '')
      .replace(/\//g, '\\')
      .replace(/^\\+|\\+$/g, '');
    return rest ? `${drive}:\\${rest}` : `${drive}:\\`;
  }

  if (!raw || raw === '.') {
    return '/';
  }
  return '/' + raw.replace(/^\/+/, '');
}

module.exports = {
  osPathToApiPath,
  apiPathToOsPath,
};
