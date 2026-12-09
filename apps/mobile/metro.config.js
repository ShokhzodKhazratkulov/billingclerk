const fs = require('fs');
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');
const config = getDefaultConfig(projectRoot);

config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];
config.resolver.disableHierarchicalLookup = true;
// Expo export otherwise narrows watchFolders to the app root, which breaks the
// shared portable TMA core used by both the Next.js app and the native client.
config.resolver.unstable_onDemandFilesystem = false;
const portableCoreRoot = path.resolve(workspaceRoot, 'src/lib');
const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];

function portableSourcePath(moduleName, originModulePath) {
  let candidate;
  if (moduleName.startsWith('@billingclerk/core/')) {
    candidate = path.resolve(
      portableCoreRoot,
      'tma/core',
      moduleName.slice('@billingclerk/core/'.length)
    );
  } else if (moduleName.startsWith('@billingclerk/shared/')) {
    candidate = path.resolve(
      portableCoreRoot,
      moduleName.slice('@billingclerk/shared/'.length)
    );
  } else if (
    moduleName.startsWith('.') &&
    originModulePath.startsWith(portableCoreRoot)
  ) {
    candidate = path.resolve(path.dirname(originModulePath), moduleName);
  } else {
    return null;
  }

  for (const extension of sourceExtensions) {
    const filePath = `${candidate}${extension}`;
    if (fs.existsSync(filePath)) return filePath;
  }
  return null;
}

const symbolViewPath = path.resolve(projectRoot, 'src/components/symbol-view.tsx');

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (
    moduleName === 'expo-symbols' &&
    context.originModulePath !== symbolViewPath &&
    !context.originModulePath.endsWith('symbol-view.tsx')
  ) {
    return { filePath: symbolViewPath, type: 'sourceFile' };
  }
  const filePath = portableSourcePath(moduleName, context.originModulePath);
  if (filePath) return { filePath, type: 'sourceFile' };
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
