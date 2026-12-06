import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { parse as parseYaml } from "yaml";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(scriptDirectory, "../../..");

const defaultPaths = {
  openApi: path.join(workspaceRoot, "lib/api-spec/openapi.yaml"),
  generatedTypes: path.join(
    workspaceRoot,
    "lib/api-client-react/src/generated/api.schemas.ts",
  ),
};

function isObjectSchema(schema) {
  return (
    schema !== null &&
    typeof schema === "object" &&
    !Array.isArray(schema) &&
    !("$ref" in schema) &&
    (schema.type === "object" ||
      (schema.properties !== null &&
        typeof schema.properties === "object" &&
        !Array.isArray(schema.properties)))
  );
}

function capitalize(value) {
  return value.length === 0 ? value : value[0].toUpperCase() + value.slice(1);
}

function addOpenApiObjectType(objectTypes, typeName, schema) {
  if (objectTypes.has(typeName)) {
    throw new Error(`Mehrdeutiger OpenAPI-Typ: ${typeName}`);
  }

  const properties = schema.properties ?? {};
  const required = new Set(schema.required ?? []);
  objectTypes.set(typeName, { properties, required });

  for (const [propertyName, propertySchema] of Object.entries(properties)) {
    if (isObjectSchema(propertySchema)) {
      addOpenApiObjectType(
        objectTypes,
        `${typeName}${capitalize(propertyName)}`,
        propertySchema,
      );
    }

    if (
      propertySchema?.type === "array" &&
      isObjectSchema(propertySchema.items)
    ) {
      addOpenApiObjectType(
        objectTypes,
        `${typeName}${capitalize(propertyName)}Item`,
        propertySchema.items,
      );
    }
  }
}

function collectOpenApiObjectTypes(openApiText) {
  const document = parseYaml(openApiText);
  const schemas = document?.components?.schemas;
  if (!schemas || typeof schemas !== "object") {
    throw new Error("OpenAPI-Vertrag enthält keine components.schemas.");
  }

  const objectTypes = new Map();
  for (const [schemaName, schema] of Object.entries(schemas)) {
    if (schemaName.startsWith("SearchConsole") && isObjectSchema(schema)) {
      addOpenApiObjectType(objectTypes, schemaName, schema);
    }
  }
  if (objectTypes.size === 0) {
    throw new Error("Im OpenAPI-Vertrag wurden keine Search-Console-Objekte gefunden.");
  }
  return objectTypes;
}

function getPropertyName(name, sourceFile) {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  throw new Error(
    `Nicht unterstützter Feldname im generierten Typ: ${name.getText(sourceFile)}`,
  );
}

function getObjectMembers(typeNode) {
  if (ts.isInterfaceDeclaration(typeNode)) {
    return typeNode.members;
  }
  if (
    ts.isTypeAliasDeclaration(typeNode) &&
    ts.isTypeLiteralNode(typeNode.type)
  ) {
    return typeNode.type.members;
  }
  return null;
}

function literalFromTypeScriptNode(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return `literal:${JSON.stringify(node.text)}`;
  }
  if (ts.isNumericLiteral(node)) {
    return `literal:${Number(node.text)}`;
  }
  if (node.kind === ts.SyntaxKind.NullKeyword) {
    return "null";
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) {
    return "literal:true";
  }
  if (node.kind === ts.SyntaxKind.FalseKeyword) {
    return "literal:false";
  }
  return null;
}

function collectEnumAliases(sourceFile) {
  const constantValues = new Map();
  const aliases = new Map();

  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer) {
        continue;
      }
      let initializer = declaration.initializer;
      while (
        ts.isAsExpression(initializer) ||
        ts.isTypeAssertionExpression(initializer) ||
        ts.isParenthesizedExpression(initializer) ||
        ts.isSatisfiesExpression(initializer)
      ) {
        initializer = initializer.expression;
      }
      if (!ts.isObjectLiteralExpression(initializer)) continue;

      const values = initializer.properties
        .filter(ts.isPropertyAssignment)
        .map((property) =>
          literalFromTypeScriptNode(property.initializer),
        )
        .filter(Boolean);
      if (values.length > 0) {
        constantValues.set(declaration.name.text, values);
      }
    }
  }

  for (const statement of sourceFile.statements) {
    if (!ts.isTypeAliasDeclaration(statement)) continue;
    const match = statement.type
      .getText(sourceFile)
      .match(/^typeof\s+([A-Za-z_$][\w$]*)\[keyof typeof \1\]$/);
    if (!match) continue;

    const values = constantValues.get(match[1]);
    if (values) aliases.set(statement.name.text, values);
  }

  return aliases;
}

function normalizeUnion(values) {
  return [...new Set(values)].sort().join("|");
}

function canonicalOpenApiType(schema, ownerType, propertyName) {
  if (!schema || typeof schema !== "object") {
    throw new Error(`Ungültiges OpenAPI-Feld ${ownerType}.${propertyName}.`);
  }

  if (typeof schema.$ref === "string") {
    const referenceName = schema.$ref.split("/").at(-1);
    if (!referenceName) {
      throw new Error(`Ungültige OpenAPI-Referenz bei ${ownerType}.${propertyName}.`);
    }
    return `ref:${referenceName}`;
  }

  if (schema.type === "array") {
    return `array<${canonicalOpenApiType(
      schema.items,
      `${ownerType}${capitalize(propertyName)}Item`,
      "item",
    )}>`;
  }

  if (isObjectSchema(schema)) {
    return `ref:${ownerType}${capitalize(propertyName)}`;
  }

  if (Object.hasOwn(schema, "const")) {
    return `literal:${JSON.stringify(schema.const)}`;
  }
  if (Array.isArray(schema.enum)) {
    return normalizeUnion(
      schema.enum.map((value) => `literal:${JSON.stringify(value)}`),
    );
  }

  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const canonicalTypes = types.map((type) => {
    if (type === "null") return "null";
    if (type === "string") return "string";
    if (type === "number" || type === "integer") return "number";
    if (type === "boolean") return "boolean";
    throw new Error(
      `Nicht unterstützter OpenAPI-Typ "${type}" bei ${ownerType}.${propertyName}.`,
    );
  });
  return normalizeUnion(canonicalTypes);
}

function canonicalTypeScriptType(typeNode, enumAliases, sourceFile) {
  if (ts.isParenthesizedTypeNode(typeNode)) {
    return canonicalTypeScriptType(typeNode.type, enumAliases, sourceFile);
  }
  if (ts.isUnionTypeNode(typeNode)) {
    return normalizeUnion(
      typeNode.types.map((child) =>
        canonicalTypeScriptType(child, enumAliases, sourceFile),
      ),
    );
  }
  if (ts.isArrayTypeNode(typeNode)) {
    return `array<${canonicalTypeScriptType(
      typeNode.elementType,
      enumAliases,
      sourceFile,
    )}>`;
  }
  if (ts.isLiteralTypeNode(typeNode)) {
    return literalFromTypeScriptNode(typeNode.literal) ?? "unknown";
  }
  if (typeNode.kind === ts.SyntaxKind.StringKeyword) return "string";
  if (typeNode.kind === ts.SyntaxKind.NumberKeyword) return "number";
  if (typeNode.kind === ts.SyntaxKind.BooleanKeyword) return "boolean";
  if (typeNode.kind === ts.SyntaxKind.NullKeyword) return "null";
  if (ts.isTypeReferenceNode(typeNode)) {
    const referenceName = typeNode.typeName.getText(sourceFile);
    if (referenceName === "Array" || referenceName === "ReadonlyArray") {
      const elementType = typeNode.typeArguments?.[0];
      return elementType
        ? `array<${canonicalTypeScriptType(elementType, enumAliases, sourceFile)}>`
        : "array<unknown>";
    }
    const enumValues = enumAliases.get(referenceName);
    if (enumValues) return normalizeUnion(enumValues);
    return `ref:${referenceName}`;
  }
  return `unsupported:${typeNode.getText(sourceFile)}`;
}

function collectGeneratedObjectTypes(generatedTypesText) {
  const sourceFile = ts.createSourceFile(
    "api.schemas.ts",
    generatedTypesText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  if (sourceFile.parseDiagnostics.length > 0) {
    throw new Error("Die generierten TypeScript-Typen lassen sich nicht parsen.");
  }

  const enumAliases = collectEnumAliases(sourceFile);
  const objectTypes = new Map();

  for (const statement of sourceFile.statements) {
    if (
      !ts.isInterfaceDeclaration(statement) &&
      !ts.isTypeAliasDeclaration(statement)
    ) {
      continue;
    }

    const typeName = statement.name.text;
    if (!typeName.startsWith("SearchConsole")) continue;

    const members = getObjectMembers(statement);
    if (!members) continue;

    const properties = new Map();
    for (const member of members) {
      if (!ts.isPropertySignature(member) || !member.type || !member.name) {
        continue;
      }
      const propertyName = getPropertyName(member.name, sourceFile);
      properties.set(propertyName, {
        optional: Boolean(member.questionToken),
        type: canonicalTypeScriptType(member.type, enumAliases, sourceFile),
      });
    }
    objectTypes.set(typeName, properties);
  }

  return objectTypes;
}

export function compareSearchConsoleTypeDrift(openApiText, generatedTypesText) {
  const expectedTypes = collectOpenApiObjectTypes(openApiText);
  const generatedTypes = collectGeneratedObjectTypes(generatedTypesText);
  const errors = [];

  for (const typeName of expectedTypes.keys()) {
    if (!generatedTypes.has(typeName)) {
      errors.push(`Generierter Typ fehlt: ${typeName}`);
    }
  }
  for (const typeName of generatedTypes.keys()) {
    if (!expectedTypes.has(typeName)) {
      errors.push(`Unerwarteter generierter Search-Console-Objekttyp: ${typeName}`);
    }
  }

  for (const [typeName, expected] of expectedTypes) {
    const actual = generatedTypes.get(typeName);
    if (!actual) continue;

    for (const propertyName of Object.keys(expected.properties)) {
      if (!actual.has(propertyName)) {
        errors.push(`Feld fehlt in ${typeName}: ${propertyName}`);
        continue;
      }

      const propertySchema = expected.properties[propertyName];
      const generatedProperty = actual.get(propertyName);
      const expectedRequired = expected.required.has(propertyName);
      if (expectedRequired === generatedProperty.optional) {
        errors.push(
          `Pflichtstatus abweichend bei ${typeName}.${propertyName}: OpenAPI ${expectedRequired ? "pflichtig" : "optional"}, TypeScript ${generatedProperty.optional ? "optional" : "pflichtig"}.`,
        );
      }

      const expectedType = canonicalOpenApiType(
        propertySchema,
        typeName,
        propertyName,
      );
      if (expectedType !== generatedProperty.type) {
        errors.push(
          `Typ abweichend bei ${typeName}.${propertyName}: OpenAPI ${expectedType}, TypeScript ${generatedProperty.type}.`,
        );
      }
    }

    for (const propertyName of actual.keys()) {
      if (!Object.hasOwn(expected.properties, propertyName)) {
        errors.push(`Unerwartetes Feld in ${typeName}: ${propertyName}`);
      }
    }
  }

  return errors;
}

export function checkSearchConsoleTypeDrift({
  openApiPath = defaultPaths.openApi,
  generatedTypesPath = defaultPaths.generatedTypes,
} = {}) {
  const openApiText = readFileSync(openApiPath, "utf8");
  const generatedTypesText = readFileSync(generatedTypesPath, "utf8");
  const errors = compareSearchConsoleTypeDrift(openApiText, generatedTypesText);

  if (errors.length > 0) {
    return {
      ok: false,
      errors,
    };
  }

  return {
    ok: true,
    errors: [],
  };
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;
if (invokedPath === import.meta.url) {
  const result = checkSearchConsoleTypeDrift();
  if (!result.ok) {
    console.error("Search-Console-OpenAPI und generierte Typen weichen ab:");
    for (const error of result.errors) console.error(`- ${error}`);
    process.exitCode = 1;
  } else {
    console.log("Search-Console-OpenAPI und generierte Typen stimmen überein.");
  }
}
