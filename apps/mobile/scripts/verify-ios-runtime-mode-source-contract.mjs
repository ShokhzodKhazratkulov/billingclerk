import ts from 'typescript';
import { releaseError } from './release-guard-errors.mjs';

export const RUNTIME_MODE_DATAFLOW_CONTRACT =
  'signed-expo-runtime-modes-v1';

function compactText(value) {
  return value.replace(/\s+/g, '');
}

function compactNode(node) {
  return compactText(node.getText(node.getSourceFile()));
}

function parseSource(source, filePath, scriptKind = ts.ScriptKind.TS) {
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind
  );
  if (sourceFile.parseDiagnostics.length > 0) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `${filePath} has TypeScript parse errors.`
    );
  }
  return sourceFile;
}

function hasExportModifier(node) {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword
    )
  );
}

function topLevelConst(sourceFile, name, { exported = false } = {}) {
  const matches = [];
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name) {
        matches.push({ declaration, statement });
      }
    }
  }
  if (
    matches.length !== 1 ||
    !(matches[0].statement.declarationList.flags & ts.NodeFlags.Const) ||
    (exported && !hasExportModifier(matches[0].statement))
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `Expected exactly one${exported ? ' exported' : ''} const ${name}.`
    );
  }
  return matches[0].declaration;
}

function exactNamedImport(sourceFile, moduleName, importedName) {
  const matches = [];
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== moduleName
    ) {
      continue;
    }
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (
        element.name.text === importedName &&
        (element.propertyName?.text ?? importedName) === importedName
      ) {
        matches.push(element);
      }
    }
  }
  if (matches.length !== 1) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `Expected one unaliased ${importedName} import from ${moduleName}.`
    );
  }
}

function exactDefaultImport(sourceFile, moduleName, localName) {
  const matches = sourceFile.statements.filter(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === moduleName &&
      statement.importClause?.name?.text === localName
  );
  if (matches.length !== 1) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `Expected one ${localName} default import from ${moduleName}.`
    );
  }
}

function requireInitializer(declaration, expected, label) {
  if (
    !declaration.initializer ||
    compactNode(declaration.initializer) !== compactText(expected)
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `${label} does not match the reviewed Release runtime dataflow.`
    );
  }
}

export function validateRuntimeModeContractSource(source, filePath) {
  const sourceFile = parseSource(source, filePath);
  const version = topLevelConst(
    sourceFile,
    'MOBILE_RELEASE_RUNTIME_VERSION',
    { exported: true }
  );
  requireInitializer(
    version,
    "'billingclerk-release-runtime-v1'",
    'MOBILE_RELEASE_RUNTIME_VERSION'
  );
  const resolvers = sourceFile.statements.filter(
    (statement) =>
      ts.isFunctionDeclaration(statement) &&
      statement.name?.text === 'resolveMobileRuntimeModes' &&
      hasExportModifier(statement)
  );
  const resolver = resolvers[0];
  if (resolvers.length !== 1 || !resolver?.body) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'Expected one exported resolveMobileRuntimeModes implementation.'
    );
  }
  const expectedBody = `{
    if (isDevelopment) {
      return {
        cameraPreview: cameraPreviewOverride === 'true',
        demoMode: demoModeOverride === 'true',
        phase5Qa: phase5QaOverride === 'true',
      };
    }
    if (
      !isRecord(signedContract) ||
      signedContract.version !== MOBILE_RELEASE_RUNTIME_VERSION
    ) {
      return {
        cameraPreview: false,
        demoMode: false,
        phase5Qa: false,
      };
    }
    return {
      cameraPreview: signedContract.cameraPreview === true,
      demoMode: signedContract.demoMode === true,
      phase5Qa: signedContract.phase5Qa === true,
    };
  }`;
  if (compactNode(resolver.body) !== compactText(expectedBody)) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'resolveMobileRuntimeModes does not preserve the reviewed dev/signed-Release branches.'
    );
  }
}

export function validateRuntimeModesSource(source, filePath) {
  const sourceFile = parseSource(source, filePath);
  exactDefaultImport(sourceFile, 'expo-constants', 'Constants');
  exactNamedImport(
    sourceFile,
    './runtime-mode-contract',
    'resolveMobileRuntimeModes'
  );
  requireInitializer(
    topLevelConst(sourceFile, 'signedContract'),
    'Constants.expoConfig?.extra?.releaseRuntimeContract',
    'signedContract'
  );
  requireInitializer(
    topLevelConst(sourceFile, 'mobileRuntimeModes', { exported: true }),
    `resolveMobileRuntimeModes({
      cameraPreviewOverride: process.env.EXPO_PUBLIC_CAMERA_PREVIEW,
      demoModeOverride: process.env.EXPO_PUBLIC_DEMO_MODE,
      isDevelopment: __DEV__,
      phase5QaOverride: process.env.EXPO_PUBLIC_PHASE5_QA,
      signedContract,
    })`,
    'mobileRuntimeModes'
  );
}

export function validateRuntimeModeConsumers({
  appProviderSource,
  appProviderPath,
  cameraSource,
  cameraPath,
  qaSource,
  qaPath,
}) {
  const appProvider = parseSource(
    appProviderSource,
    appProviderPath,
    ts.ScriptKind.TSX
  );
  exactNamedImport(appProvider, '@/lib/runtime-modes', 'mobileRuntimeModes');
  requireInitializer(
    topLevelConst(appProvider, 'demoEnabled'),
    'mobileRuntimeModes.demoMode',
    'demoEnabled'
  );

  const camera = parseSource(cameraSource, cameraPath, ts.ScriptKind.TSX);
  exactNamedImport(camera, '@/lib/runtime-modes', 'mobileRuntimeModes');
  requireInitializer(
    topLevelConst(camera, 'cameraPreviewEnabled'),
    'mobileRuntimeModes.cameraPreview',
    'cameraPreviewEnabled'
  );

  const qa = parseSource(qaSource, qaPath);
  exactNamedImport(qa, '@/lib/runtime-modes', 'mobileRuntimeModes');
  const enabledFunctions = qa.statements.filter(
    (statement) =>
      ts.isFunctionDeclaration(statement) &&
      statement.name?.text === 'enabled'
  );
  if (
    enabledFunctions.length !== 1 ||
    !enabledFunctions[0].body ||
    compactNode(enabledFunctions[0].body) !==
      compactText('{return mobileRuntimeModes.phase5Qa;}')
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'Inspection QA must use the reviewed signed runtime mode.'
    );
  }
}
