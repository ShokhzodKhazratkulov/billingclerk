/**
 * Shape validators for a single reviewed network request.
 *
 * Split out of verify-ios-network-source-contract.mjs, which crossed the
 * 600-line ceiling when the contract learned its first non-POST request shape.
 * This half answers 'is THIS call written the way it was reviewed' — URL, method,
 * options, headers. The other half walks the source tree and proves no
 * unreviewed call exists anywhere. Neither needs the other's internals.
 */
import ts from 'typescript';
import { releaseError } from './release-guard-errors.mjs';

export function fail(message) {
  throw releaseError('IOS_RELEASE_NETWORK_SOURCE_CONTRACT', message);
}


export function compact(node) {
  return node.getText(node.getSourceFile()).replace(/\s+/g, '');
}

export function propertyName(property) {
  if (!property.name || property.name.computed) return null;
  if (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) {
    return property.name.text;
  }
  return null;
}

export function strictProperties(object, expectedNames, context) {
  if (!ts.isObjectLiteralExpression(object)) {
    fail(`${context} must be an inline object literal.`);
  }
  const properties = new Map();
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property)) {
      fail(`${context} must not contain spreads, methods, or shorthand options.`);
    }
    const name = propertyName(property);
    if (!name || properties.has(name)) {
      fail(`${context} has a computed, duplicate, or unsupported option.`);
    }
    properties.set(name, property.initializer);
  }
  if (
    properties.size !== expectedNames.length ||
    expectedNames.some((name) => !properties.has(name))
  ) {
    fail(`${context} must contain only the reviewed request options.`);
  }
  return properties;
}

export function exactString(node, expected) {
  return ts.isStringLiteral(node) && node.text === expected;
}


export function exactZeroArgumentCall(node, receiver, method) {
  return (
    !!node &&
    ts.isCallExpression(node) &&
    node.arguments.length === 0 &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === receiver &&
    node.expression.name.text === method
  );
}

export function exactCookieCall(node) {
  return exactZeroArgumentCall(node, 'authClient', 'getCookie');
}

export function validateHeaders(node, { json, api }, context) {
  if (!ts.isObjectLiteralExpression(node)) {
    fail(`${context} headers must be an inline object literal.`);
  }
  if (api) {
    if (
      node.properties.length !== 3 ||
      !ts.isSpreadAssignment(node.properties[0]) ||
      compact(node.properties[0].expression) !== 'init?.headers'
    ) {
      fail(`${context} headers must apply caller headers before reviewed headers.`);
    }
    const reviewed = strictProperties(
      ts.factory.createObjectLiteralExpression(node.properties.slice(1)),
      ['Accept', 'Cookie'],
      `${context} reviewed headers`
    );
    if (
      !exactString(reviewed.get('Accept'), 'application/json') ||
      !exactCookieCall(reviewed.get('Cookie'))
    ) {
      fail(`${context} must restore the reviewed JSON and authentication headers.`);
    }
    return;
  }
  // `true` sends a JSON body and must declare both content headers. `'accept'`
  // sends no body but still reads one back, so it declares Accept and no
  // Content-Type — typing a request that has no entity is a lie the next
  // reader would copy. `false` is the multipart/raw case: Cookie only.
  const expected =
    json === true
      ? ['Accept', 'Content-Type', 'Cookie']
      : json === 'accept'
        ? ['Accept', 'Cookie']
        : ['Cookie'];
  const headers = strictProperties(node, expected, `${context} headers`);
  if (
    !exactCookieCall(headers.get('Cookie')) ||
    (json !== false && !exactString(headers.get('Accept'), 'application/json')) ||
    (json === true && !exactString(headers.get('Content-Type'), 'application/json'))
  ) {
    fail(`${context} has unreviewed authentication or content headers.`);
  }
}

export function validateApiOptions(node) {
  if (
    !ts.isObjectLiteralExpression(node) ||
    node.properties.length !== 4 ||
    !ts.isSpreadAssignment(node.properties[0]) ||
    !ts.isIdentifier(node.properties[0].expression) ||
    node.properties[0].expression.text !== 'init'
  ) {
    fail('apiRequest options must apply init before all reviewed safeguards.');
  }
  const safeguards = strictProperties(
    ts.factory.createObjectLiteralExpression(node.properties.slice(1)),
    ['credentials', 'redirect', 'headers'],
    'apiRequest safeguards'
  );
  if (
    !exactString(safeguards.get('credentials'), 'omit') ||
    !exactString(safeguards.get('redirect'), 'error')
  ) {
    fail('apiRequest must fail closed on credentials and redirects.');
  }
  validateHeaders(safeguards.get('headers'), { api: true }, 'apiRequest');
}

export function enclosingFunction(node) {
  let current = node.parent;
  while (current) {
    if (
      ts.isFunctionDeclaration(current) ||
      ts.isFunctionExpression(current) ||
      ts.isArrowFunction(current) ||
      ts.isMethodDeclaration(current)
    ) {
      return current;
    }
    current = current.parent;
  }
  return null;
}

export function validateApiPathGuard(call) {
  const implementation = enclosingFunction(call);
  const firstParameter = implementation?.parameters[0];
  if (
    !implementation ||
    !ts.isFunctionDeclaration(implementation) ||
    implementation.name?.text !== 'apiRequest' ||
    !implementation.body ||
    !firstParameter ||
    !ts.isIdentifier(firstParameter.name) ||
    firstParameter.name.text !== 'path' ||
    firstParameter.initializer ||
    firstParameter.dotDotDotToken
  ) {
    fail('apiRequest must receive its reviewed path parameter directly.');
  }
  const [guard, response] = implementation.body.statements;
  const throwStatement =
    ts.isIfStatement(guard) &&
    ts.isBlock(guard.thenStatement) &&
    guard.thenStatement.statements.length === 1
      ? guard.thenStatement.statements[0]
      : null;
  if (
    !ts.isIfStatement(guard) ||
    guard.elseStatement ||
    compact(guard.expression) !==
      "typeofpath!=='string'||!path.startsWith('/api/')" ||
    !throwStatement ||
    !ts.isThrowStatement(throwStatement) ||
    !ts.isNewExpression(throwStatement.expression) ||
    !ts.isIdentifier(throwStatement.expression.expression) ||
    throwStatement.expression.expression.text !== 'Error' ||
    throwStatement.expression.arguments?.length !== 1 ||
    !exactString(
      throwStatement.expression.arguments[0],
      'API path must be a root-relative /api/ path.'
    ) ||
    !ts.isVariableStatement(response) ||
    call.parent.parent.parent.parent !== response
  ) {
    fail('apiRequest must reject every non-/api/ path before its fetch.');
  }
}

export function validateTransportOptions(node, request) {
  const method = request.method ?? 'POST';
  const options = strictProperties(
    node,
    request.body === false
      ? ['method', 'credentials', 'redirect', 'headers']
      : ['method', 'credentials', 'redirect', 'headers', 'body'],
    `${request.functionName} request options`
  );
  if (
    !exactString(options.get('method'), method) ||
    !exactString(options.get('credentials'), 'omit') ||
    !exactString(options.get('redirect'), 'error')
  ) {
    fail(`${request.functionName} must use reviewed ${method} and redirect safeguards.`);
  }
  validateHeaders(
    options.get('headers'),
    { json: request.json, api: false },
    request.functionName
  );
}

export function validateUrl(node, request) {
  if (!ts.isTemplateExpression(node) || node.head.text !== '') {
    fail(`${request.functionName} URL must be rooted directly in apiOrigin.`);
  }
  if (request.path === null) {
    if (
      node.templateSpans.length !== 2 ||
      !ts.isIdentifier(node.templateSpans[0].expression) ||
      node.templateSpans[0].expression.text !== 'apiOrigin' ||
      node.templateSpans[0].literal.text !== '' ||
      !ts.isIdentifier(node.templateSpans[1].expression) ||
      node.templateSpans[1].expression.text !== 'path' ||
      node.templateSpans[1].literal.text !== ''
    ) {
      fail('apiRequest URL must be exactly `${apiOrigin}${path}`.');
    }
    return;
  }
  if (request.query) {
    // `${apiOrigin}<path>?${query.toString()}` — exactly two spans. The literal
    // between them pins the reviewed path AND the `?`, so a second segment can
    // never be smuggled in after it, and the trailing span must close the
    // template so nothing follows the parameters. The second span's EXPRESSION
    // is pinned too: without that line the branch accepted any expression at
    // all — `authClient.getCookie()`, `JSON.stringify(session)`, a bare `token`
    // — which is the session credential in a URL, where it reaches access logs.
    // The byte digest was the only layer objecting, and a digest objects at
    // re-pin time to a human, which is exactly when this assertion is what the
    // reviewer leans on.
    if (
      node.templateSpans.length !== 2 ||
      !ts.isIdentifier(node.templateSpans[0].expression) ||
      node.templateSpans[0].expression.text !== 'apiOrigin' ||
      node.templateSpans[0].literal.text !== `${request.path}?` ||
      !exactZeroArgumentCall(node.templateSpans[1].expression, 'query', 'toString') ||
      node.templateSpans[1].literal.text !== ''
    ) {
      fail(`${request.functionName} URL must use its reviewed apiOrigin path and query.`);
    }
    return;
  }
  if (
    node.templateSpans.length !== 1 ||
    !ts.isIdentifier(node.templateSpans[0].expression) ||
    node.templateSpans[0].expression.text !== 'apiOrigin' ||
    node.templateSpans[0].literal.text !== request.path
  ) {
    fail(`${request.functionName} URL must use its reviewed apiOrigin path.`);
  }
}

