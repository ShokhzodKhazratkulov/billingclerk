import ts from 'typescript';
import { releaseError } from './release-guard-errors.mjs';

export const ORIGIN_SOURCE_DATAFLOW_CONTRACT =
  'constants-extra-to-auth-client-base-url-v1';

function parseTypescript(source, filePath, scriptKind = ts.ScriptKind.TS) {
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

function hasModifier(node, kind) {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some(
      (modifier) => modifier.kind === kind
    )
  );
}

function importedLocalName(sourceFile, moduleName, importedName) {
  const imports = sourceFile.statements.filter(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === moduleName
  );
  if (imports.length !== 1) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `Expected exactly one import from ${moduleName}.`
    );
  }
  const importClause = imports[0].importClause;
  if (!importClause) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `The ${moduleName} import has no bindings.`
    );
  }
  if (importedName === 'default') {
    if (!importClause.name) {
      throw releaseError(
        'IOS_RELEASE_SOURCE_CONTRACT',
        `The ${moduleName} default import is missing.`
      );
    }
    return importClause.name.text;
  }
  const bindings = importClause.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings)) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `The ${moduleName} named import ${importedName} is missing.`
    );
  }
  const matches = bindings.elements.filter(
    (element) => (element.propertyName ?? element.name).text === importedName
  );
  if (matches.length !== 1) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `Expected exactly one ${importedName} import from ${moduleName}.`
    );
  }
  return matches[0].name.text;
}

function variableDeclarations(sourceFile, name) {
  const matches = [];
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name) {
        matches.push({ declaration, statement });
      }
    }
  }
  return matches;
}

function exactlyOneVariable(sourceFile, name, { exported = false } = {}) {
  const matches = variableDeclarations(sourceFile, name);
  if (
    matches.length !== 1 ||
    (exported &&
      !hasModifier(matches[0].statement, ts.SyntaxKind.ExportKeyword)) ||
    !(matches[0].statement.declarationList.flags & ts.NodeFlags.Const)
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `Expected exactly one${exported ? ' exported' : ''} const ${name} declaration.`
    );
  }
  return matches[0].declaration;
}

function propertyPath(node) {
  if (ts.isIdentifier(node)) return [node.text];
  if (ts.isPropertyAccessExpression(node)) {
    const prefix = propertyPath(node.expression);
    return prefix ? [...prefix, node.name.text] : null;
  }
  return null;
}

function isIdentifierNamed(node, name) {
  return ts.isIdentifier(node) && node.text === name;
}

function callOf(node, localName) {
  return (
    node &&
    ts.isCallExpression(node) &&
    isIdentifierNamed(node.expression, localName)
  );
}

function propertyName(property) {
  if (
    (ts.isPropertyAssignment(property) ||
      ts.isShorthandPropertyAssignment(property)) &&
    (ts.isIdentifier(property.name) ||
      ts.isStringLiteral(property.name))
  ) {
    return property.name.text;
  }
  return null;
}

function validateExactObjectProperties(object, expectedNames, context) {
  if (object.properties.some((property) => ts.isSpreadAssignment(property))) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `The reviewed ${context} object must not contain spread overrides.`
    );
  }
  const names = object.properties.map(propertyName);
  if (
    names.some((name) => name === null) ||
    names.length !== expectedNames.length ||
    expectedNames.some(
      (expected) => names.filter((name) => name === expected).length !== 1
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `The reviewed ${context} object has missing, duplicate, or unexpected properties.`
    );
  }
}

function objectPropertyInitializer(object, expectedName) {
  if (object.properties.some((property) => ts.isSpreadAssignment(property))) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `The reviewed ${expectedName} object must not contain spread overrides.`
    );
  }
  const matches = object.properties.filter(
    (property) => propertyName(property) === expectedName
  );
  if (matches.length !== 1) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `Expected exactly one ${expectedName} object property.`
    );
  }
  const property = matches[0];
  return ts.isShorthandPropertyAssignment(property)
    ? property.name
    : property.initializer;
}

function validateResolverCall(
  declaration,
  resolverLocalName,
  releaseOriginVariable
) {
  const initializer = declaration.initializer;
  if (
    !callOf(initializer, resolverLocalName) ||
    initializer.arguments.length !== 1 ||
    !ts.isObjectLiteralExpression(initializer.arguments[0])
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'apiOrigin must be initialized by one resolveApiOrigin object call.'
    );
  }
  const options = initializer.arguments[0];
  validateExactObjectProperties(
    options,
    ['isDevelopment', 'developmentOverride', 'releaseApiOrigin'],
    'resolveApiOrigin options'
  );
  if (
    !isIdentifierNamed(
      objectPropertyInitializer(options, 'isDevelopment'),
      '__DEV__'
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'resolveApiOrigin isDevelopment must be the React Native __DEV__ flag.'
    );
  }
  if (
    JSON.stringify(
      propertyPath(
        objectPropertyInitializer(options, 'developmentOverride')
      )
    ) !==
    JSON.stringify(['process', 'env', 'EXPO_PUBLIC_API_ORIGIN'])
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'resolveApiOrigin developmentOverride must come from EXPO_PUBLIC_API_ORIGIN.'
    );
  }
  const releaseValue = objectPropertyInitializer(
    options,
    'releaseApiOrigin'
  );
  if (!isIdentifierNamed(releaseValue, releaseOriginVariable)) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'resolveApiOrigin must receive the signed-config releaseApiOrigin value.'
    );
  }
}

function countCalls(sourceFile, predicate) {
  let count = 0;
  const visit = (node) => {
    if (ts.isCallExpression(node) && predicate(node)) count += 1;
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return count;
}

export function validateAuthClientOriginDataflow(source, filePath) {
  const sourceFile = parseTypescript(source, filePath);
  const constantsLocal = importedLocalName(
    sourceFile,
    'expo-constants',
    'default'
  );
  const resolverLocal = importedLocalName(
    sourceFile,
    './api-origin',
    'resolveApiOrigin'
  );
  const createAuthClientLocal = importedLocalName(
    sourceFile,
    'better-auth/react',
    'createAuthClient'
  );

  const releaseOrigin = exactlyOneVariable(sourceFile, 'releaseApiOrigin');
  if (
    !releaseOrigin.initializer ||
    JSON.stringify(propertyPath(releaseOrigin.initializer)) !==
      JSON.stringify([
        constantsLocal,
        'expoConfig',
        'extra',
        'releaseApiOrigin',
      ])
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'releaseApiOrigin must come directly from Constants.expoConfig.extra.releaseApiOrigin.'
    );
  }

  const apiOrigin = exactlyOneVariable(sourceFile, 'apiOrigin', {
    exported: true,
  });
  validateResolverCall(apiOrigin, resolverLocal, 'releaseApiOrigin');

  const authClient = exactlyOneVariable(sourceFile, 'authClient', {
    exported: true,
  });
  if (
    !callOf(authClient.initializer, createAuthClientLocal) ||
    authClient.initializer.arguments.length !== 1 ||
    !ts.isObjectLiteralExpression(authClient.initializer.arguments[0])
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'The exported auth client must have one reviewed createAuthClient options object.'
    );
  }
  const authOptions = authClient.initializer.arguments[0];
  validateExactObjectProperties(
    authOptions,
    ['baseURL', 'plugins'],
    'createAuthClient options'
  );
  if (
    !isIdentifierNamed(
      objectPropertyInitializer(authOptions, 'baseURL'),
      'apiOrigin'
    ) ||
    countCalls(
      sourceFile,
      (node) => callOf(node, createAuthClientLocal)
    ) !== 1
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'The exported auth client must use exported apiOrigin as its only createAuthClient baseURL.'
    );
  }
  return { sourceDataflowContract: ORIGIN_SOURCE_DATAFLOW_CONTRACT };
}
