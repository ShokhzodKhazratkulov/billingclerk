import ts from 'typescript';
import { releaseError } from './release-guard-errors.mjs';

export const MOBILE_AUTH_DATAFLOW_CONTRACT =
  'app-provider-google-root-callback-v1';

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

function isIdentifierNamed(node, name) {
  return ts.isIdentifier(node) && node.text === name;
}

function propertyPath(node) {
  if (ts.isIdentifier(node)) return [node.text];
  if (ts.isPropertyAccessExpression(node)) {
    const prefix = propertyPath(node.expression);
    return prefix ? [...prefix, node.name.text] : null;
  }
  return null;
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

function exactNamedImports(sourceFile, moduleName, importedNames) {
  const imports = sourceFile.statements.filter(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === moduleName
  );
  const clause = imports[0]?.importClause;
  const bindings = clause?.namedBindings;
  if (
    imports.length !== 1 ||
    !clause ||
    clause.name ||
    !bindings ||
    !ts.isNamedImports(bindings) ||
    bindings.elements.length !== importedNames.length
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `The ${moduleName} import must contain only the reviewed named bindings.`
    );
  }
  const result = new Map();
  for (const importedName of importedNames) {
    const matches = bindings.elements.filter(
      (element) =>
        (element.propertyName ?? element.name).text === importedName
    );
    if (matches.length !== 1) {
      throw releaseError(
        'IOS_RELEASE_SOURCE_CONTRACT',
        `Expected exactly one ${importedName} import from ${moduleName}.`
      );
    }
    result.set(importedName, matches[0].name.text);
  }
  return result;
}

function exactExportedStringConst(statement, expectedName, expectedValue) {
  const declarations = ts.isVariableStatement(statement)
    ? statement.declarationList.declarations
    : [];
  const declaration = declarations[0];
  return (
    ts.isVariableStatement(statement) &&
    hasModifier(statement, ts.SyntaxKind.ExportKeyword) &&
    statement.modifiers?.length === 1 &&
    Boolean(statement.declarationList.flags & ts.NodeFlags.Const) &&
    declarations.length === 1 &&
    declaration &&
    isIdentifierNamed(declaration.name, expectedName) &&
    !declaration.type &&
    ts.isStringLiteral(declaration.initializer) &&
    declaration.initializer.text === expectedValue
  );
}

export function validateMobileAuthContractSource(source, filePath) {
  const sourceFile = parseTypescript(source, filePath);
  if (
    sourceFile.statements.length !== 2 ||
    !exactExportedStringConst(
      sourceFile.statements[0],
      'MOBILE_AUTH_PROVIDER',
      'google'
    ) ||
    !exactExportedStringConst(
      sourceFile.statements[1],
      'MOBILE_AUTH_CALLBACK_PATH',
      '/'
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'The mobile auth contract must contain only the reviewed Google provider and root callback constants.'
    );
  }
  return { mobileAuthDataflowContract: MOBILE_AUTH_DATAFLOW_CONTRACT };
}

function reviewedMobileAuthValues(source, filePath) {
  validateMobileAuthContractSource(source, filePath);
  return { provider: 'google', callbackPath: '/' };
}

function hasBindingName(name, expectedNames) {
  if (ts.isIdentifier(name)) return expectedNames.has(name.text);
  return name.elements.some(
    (element) =>
      !ts.isOmittedExpression(element) &&
      hasBindingName(element.name, expectedNames)
  );
}

function assertNoShadowedBindings(sourceFile, localNames) {
  const expectedNames = new Set(localNames);
  let shadowed = false;
  const visit = (node) => {
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
      hasBindingName(node.name, expectedNames)
    ) {
      shadowed = true;
    }
    if (
      (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
      node.name &&
      expectedNames.has(node.name.text)
    ) {
      shadowed = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (shadowed) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'The reviewed mobile auth imports must not be shadowed by local bindings.'
    );
  }
}

function topLevelVariable(body, name) {
  const matches = [];
  for (const statement of body.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (isIdentifierNamed(declaration.name, name)) {
        matches.push({ declaration, statement });
      }
    }
  }
  if (
    matches.length !== 1 ||
    !(matches[0].statement.declarationList.flags & ts.NodeFlags.Const)
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `Expected exactly one AppProvider const ${name} declaration.`
    );
  }
  return matches[0].declaration;
}

function unwrapParentheses(node) {
  let current = node;
  while (ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current;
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

function isSocialCall(node, authClientLocal) {
  return (
    ts.isCallExpression(node) &&
    JSON.stringify(propertyPath(node.expression)) ===
      JSON.stringify([authClientLocal, 'signIn', 'social'])
  );
}

function countSocialCalls(sourceFile, authClientLocal) {
  let count = 0;
  const visit = (node) => {
    if (isSocialCall(node, authClientLocal)) count += 1;
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return count;
}

function exactProviderReturnBinding(appProvider, valueLocalName) {
  const returns = appProvider.body.statements.filter((statement) =>
    ts.isReturnStatement(statement)
  );
  const returnExpression = returns[0]?.expression;
  const expression = returnExpression
    ? unwrapParentheses(returnExpression)
    : null;
  const opening = ts.isJsxElement(expression)
    ? expression.openingElement
    : ts.isJsxSelfClosingElement(expression)
      ? expression
      : null;
  const attributes = opening?.attributes.properties ?? [];
  const valueAttributes = attributes.filter(
    (attribute) =>
      ts.isJsxAttribute(attribute) &&
      attribute.name.getText(attribute.getSourceFile()) === 'value'
  );
  const valueExpression = valueAttributes[0]?.initializer;
  return (
    returns.length === 1 &&
    opening &&
    JSON.stringify(propertyPath(opening.tagName)) ===
      JSON.stringify(['AppContext', 'Provider']) &&
    valueAttributes.length === 1 &&
    valueExpression &&
    ts.isJsxExpression(valueExpression) &&
    isIdentifierNamed(valueExpression.expression, valueLocalName)
  );
}

function namedVariableDeclarations(node, expectedName) {
  const matches = [];
  const visit = (child) => {
    if (
      ts.isVariableDeclaration(child) &&
      isIdentifierNamed(child.name, expectedName)
    ) {
      matches.push(child);
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return matches;
}

function exactExportedConst(sourceFile, expectedName) {
  const matches = sourceFile.statements.filter((statement) => {
    if (
      !ts.isVariableStatement(statement) ||
      !hasModifier(statement, ts.SyntaxKind.ExportKeyword) ||
      !(statement.declarationList.flags & ts.NodeFlags.Const) ||
      statement.declarationList.declarations.length !== 1
    ) {
      return false;
    }
    return isIdentifierNamed(
      statement.declarationList.declarations[0].name,
      expectedName
    );
  });
  return matches.length === 1
    ? matches[0].declarationList.declarations[0]
    : null;
}

export function validateIosAuthVerifierDataflow(
  verifierSource,
  verifierPath,
  authContractSource,
  authContractPath
) {
  const { callbackPath, provider } = reviewedMobileAuthValues(
    authContractSource,
    authContractPath
  );
  const sourceFile = parseTypescript(
    verifierSource,
    verifierPath,
    ts.ScriptKind.JS
  );
  const nativeCallback = exactExportedConst(
    sourceFile,
    'NATIVE_CALLBACK_URL'
  );
  const expectedCallback = `billingclerk://${callbackPath}`;
  if (
    !nativeCallback ||
    !ts.isStringLiteral(nativeCallback.initializer) ||
    nativeCallback.initializer.text !== expectedCallback
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'The iOS auth verifier callback must match the reviewed mobile callback contract.'
    );
  }
  const verifiers = sourceFile.statements.filter(
    (statement) =>
      ts.isFunctionDeclaration(statement) &&
      statement.name?.text === 'verifyLiveNativeAuth' &&
      hasModifier(statement, ts.SyntaxKind.ExportKeyword) &&
      hasModifier(statement, ts.SyntaxKind.AsyncKeyword)
  );
  const verifier = verifiers[0];
  const responses = verifier?.body
    ? namedVariableDeclarations(verifier.body, 'signInResponse')
    : [];
  const awaited = responses[0]?.initializer;
  const authFetchCall =
    awaited && ts.isAwaitExpression(awaited) ? awaited.expression : null;
  const init =
    authFetchCall &&
    ts.isCallExpression(authFetchCall) &&
    isIdentifierNamed(authFetchCall.expression, 'authFetch') &&
    authFetchCall.arguments.length === 5
      ? authFetchCall.arguments[2]
      : null;
  const body =
    init && ts.isObjectLiteralExpression(init)
      ? objectPropertyInitializer(init, 'body')
      : null;
  const stringify =
    body &&
    ts.isCallExpression(body) &&
    JSON.stringify(propertyPath(body.expression)) ===
      JSON.stringify(['JSON', 'stringify']) &&
    body.arguments.length === 1
      ? body.arguments[0]
      : null;
  if (
    verifiers.length !== 1 ||
    responses.length !== 1 ||
    !init ||
    !ts.isObjectLiteralExpression(init) ||
    init.properties.some((property) => ts.isSpreadAssignment(property)) ||
    !stringify ||
    !ts.isObjectLiteralExpression(stringify)
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'The live iOS auth verifier must send one reviewed social sign-in request.'
    );
  }
  validateExactObjectProperties(
    stringify,
    ['provider', 'callbackURL'],
    'live iOS auth verifier payload'
  );
  if (
    !ts.isStringLiteral(
      objectPropertyInitializer(stringify, 'provider')
    ) ||
    objectPropertyInitializer(stringify, 'provider').text !== provider ||
    !isIdentifierNamed(
      objectPropertyInitializer(stringify, 'callbackURL'),
      'NATIVE_CALLBACK_URL'
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'The live iOS auth verifier payload must match the reviewed mobile auth contract.'
    );
  }
  return { mobileAuthDataflowContract: MOBILE_AUTH_DATAFLOW_CONTRACT };
}

export function validateAppProviderAuthDataflow(source, filePath) {
  const sourceFile = parseTypescript(source, filePath, ts.ScriptKind.TSX);
  const authClientImports = exactNamedImports(
    sourceFile,
    '@/lib/auth-client',
    ['authClient']
  );
  const contractImports = exactNamedImports(
    sourceFile,
    '@/lib/auth-contract',
    ['MOBILE_AUTH_CALLBACK_PATH', 'MOBILE_AUTH_PROVIDER']
  );
  const authClientLocal = authClientImports.get('authClient');
  const callbackLocal = contractImports.get('MOBILE_AUTH_CALLBACK_PATH');
  const providerLocal = contractImports.get('MOBILE_AUTH_PROVIDER');
  assertNoShadowedBindings(sourceFile, [
    authClientLocal,
    callbackLocal,
    providerLocal,
  ]);

  const providers = sourceFile.statements.filter(
    (statement) =>
      ts.isFunctionDeclaration(statement) &&
      statement.name?.text === 'AppProvider' &&
      hasModifier(statement, ts.SyntaxKind.ExportKeyword)
  );
  const appProvider = providers[0];
  if (providers.length !== 1 || !appProvider.body) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'Expected exactly one exported AppProvider implementation.'
    );
  }
  const value = topLevelVariable(appProvider.body, 'value');
  const useMemoCall = value.initializer;
  const factory =
    ts.isCallExpression(useMemoCall) &&
    isIdentifierNamed(useMemoCall.expression, 'useMemo') &&
    useMemoCall.arguments.length === 2
      ? useMemoCall.arguments[0]
      : null;
  const contextValue =
    factory && ts.isArrowFunction(factory)
      ? unwrapParentheses(factory.body)
      : null;
  if (!contextValue || !ts.isObjectLiteralExpression(contextValue)) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'AppProvider value must come from the reviewed useMemo context object.'
    );
  }
  if (
    contextValue.properties.some((property) => ts.isSpreadAssignment(property))
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'The reviewed AppProvider value must not contain spread overrides.'
    );
  }
  const signInProperties = contextValue.properties.filter(
    (property) => propertyName(property) === 'signIn'
  );
  const signIn = signInProperties[0];
  const implementation = ts.isPropertyAssignment(signIn)
    ? signIn.initializer
    : null;
  if (
    signInProperties.length !== 1 ||
    !implementation ||
    !ts.isArrowFunction(implementation) ||
    !hasModifier(implementation, ts.SyntaxKind.AsyncKeyword) ||
    implementation.parameters.length !== 0 ||
    !ts.isBlock(implementation.body)
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'AppProvider must expose exactly one reviewed async signIn action.'
    );
  }
  const firstStatement = implementation.body.statements[0];
  const declarations = ts.isVariableStatement(firstStatement)
    ? firstStatement.declarationList.declarations
    : [];
  const resultDeclaration = declarations[0];
  const awaited = resultDeclaration?.initializer;
  const socialCall =
    awaited && ts.isAwaitExpression(awaited) ? awaited.expression : null;
  if (
    implementation.body.statements.length < 2 ||
    !ts.isVariableStatement(firstStatement) ||
    !(firstStatement.declarationList.flags & ts.NodeFlags.Const) ||
    declarations.length !== 1 ||
    !resultDeclaration ||
    !isIdentifierNamed(resultDeclaration.name, 'result') ||
    !socialCall ||
    !isSocialCall(socialCall, authClientLocal) ||
    socialCall.arguments.length !== 1 ||
    !ts.isObjectLiteralExpression(socialCall.arguments[0])
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'AppProvider signIn must directly await one reviewed authClient.signIn.social call.'
    );
  }
  if (countSocialCalls(sourceFile, authClientLocal) !== 1) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'Expected exactly one active authClient.signIn.social call.'
    );
  }
  const options = socialCall.arguments[0];
  validateExactObjectProperties(
    options,
    ['provider', 'callbackURL'],
    'mobile social sign-in options'
  );
  if (
    !isIdentifierNamed(
      objectPropertyInitializer(options, 'provider'),
      providerLocal
    ) ||
    !isIdentifierNamed(
      objectPropertyInitializer(options, 'callbackURL'),
      callbackLocal
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'Mobile social sign-in must use the reviewed provider and callback imports.'
    );
  }
  if (!exactProviderReturnBinding(appProvider, 'value')) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'AppProvider must publish the reviewed signIn action through its context value.'
    );
  }
  return { mobileAuthDataflowContract: MOBILE_AUTH_DATAFLOW_CONTRACT };
}
