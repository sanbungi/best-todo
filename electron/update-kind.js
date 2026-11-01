export function updateKind({
  platform,
  appImage,
  appImageWritable,
  packageType,
  hasGraphicalSudo,
}) {
  if (platform === 'win32') return 'nsis';
  if (platform !== 'linux') return null;
  if (appImage) return appImageWritable ? 'appimage' : null;
  if (packageType === 'deb' && hasGraphicalSudo) return 'deb';
  return null;
}
