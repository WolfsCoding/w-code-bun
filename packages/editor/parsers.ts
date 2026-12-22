import { parser as css } from "@lezer/css";
import { styleTags, tags as t } from "@lezer/highlight";
import { configureNesting, parser as html } from "@lezer/html";
import { parser as javascript } from "@lezer/javascript";
import { parser as json } from "@lezer/json";

const parameter = t.local(t.variableName);
const declared = t.constant(t.definition(t.variableName));
const inPatterns = (owner: string) =>
  ["", "ObjectPattern/PatternProperty/", "ArrayPattern/"]
    .flatMap((outer, i, all) => (i ? all.map((inner) => outer + inner) : all.slice(0, 1)))
    .map((path) => owner + path + "VariableDefinition")
    .join(" ");

const script = javascript.configure({
  dialect: "jsx",
  props: [
    styleTags({
      "await yield": t.controlKeyword,
      "ImportDeclaration/type ImportGroup/type ExportDeclaration/type": t.moduleKeyword,
      "ImportGroup/VariableName": t.definition(t.variableName),
      "accessor out": t.modifier,
      "Star Optional Spread ?.": t.operator,
      "< >": t.angleBracket,
      "ObjectPattern/PatternProperty/VariableDefinition ArrayPattern/VariableDefinition": declared,
      "VariableDeclaration/VariableDefinition ForOfSpec/VariableDefinition ForInSpec/VariableDefinition":
        declared,
      [inPatterns("ParamList/")]: parameter,
      "FunctionExpression/VariableDefinition AmbientFunctionDeclaration/VariableDefinition": t.function(
        t.definition(t.variableName),
      ),
      "ClassExpression/VariableDefinition": t.definition(t.className),
      "NamespaceDeclaration/VariableDefinition": t.definition(t.namespace),
      "CallExpression/InstantiationExpression/VariableName": t.function(t.variableName),
      "CallExpression/MemberExpression/PrivatePropertyName CallExpression/InstantiationExpression/MemberExpression/PropertyName TaggedTemplateExpression/MemberExpression/PropertyName":
        t.function(t.propertyName),
      "JSXAttribute/JSXNamespacedName/JSXIdentifier": t.attributeName,
    }),
  ],
});

const styles = css.configure({
  props: [
    styleTags({
      "PropertyName FeatureName": t.attributeName,
      VariableName: parameter,
      "ValueName FontName": t.name,
      "Callee CallTag": t.function(t.variableName),
      "IdName ClassSelector/.": t.className,
      "SiblingOp ::": t.operator,
    }),
  ],
});

const data = json.configure({
  props: [styleTags({ PropertyName: t.tagName, ":": t.punctuation })],
});

const typescript = script.configure({ dialect: "ts" });
const typescriptreact = script.configure({ dialect: "ts jsx" });
// What a script tag says it holds, in `type` or, as in Vue and Svelte, in `lang`.
const holds =
  (name: RegExp) =>
  ({ type, lang }: { [attribute: string]: string | undefined }) =>
    name.test(type?.replace(/^(text|application)\/(x-)?/i, "") ?? lang ?? "");

export const parsers = {
  typescript,
  typescriptreact,
  javascript: script,
  css: styles,
  json: data,
  // The JSON grammar has no comments or trailing commas. A JavaScript expression has both.
  jsonc: script.configure({ top: "SingleExpression" }),
  html: html.configure({
    wrap: configureNesting([
      { tag: "script", attrs: holds(/^(ts|typescript)$/i), parser: typescript },
      { tag: "script", attrs: holds(/^tsx$/i), parser: typescriptreact },
      {
        tag: "script",
        attrs: ({ type }) =>
          !type || /^(module|(text|application)\/(x-)?(java|ecma)script|text\/(babel|jsx))$/i.test(type),
        parser: script,
      },
      {
        tag: "script",
        attrs: ({ type }) => /^(importmap|speculationrules|application\/([\w.-]+\+)?json)$/i.test(type),
        parser: data,
      },
      { tag: "style", parser: styles },
    ]),
  }),
};
